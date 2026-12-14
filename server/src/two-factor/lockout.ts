/**
 * The persistent per-account 2FA rate limit (#772, A-01).
 *
 * WHY AN ACCOUNT LIMIT. The old counter lived per session/attempt row, so wrong codes from several
 * addresses each got their own budget. A distributed guess is still a guess: the unit that must be
 * limited is the account. This table survives restarts and is shared by every server replica.
 *
 * ATOMICITY. Concurrent wrong codes are the normal shape of the attack, so the counter is not read,
 * incremented in the process and written back. `recordFailure` opens a transaction, takes the
 * account row with `SELECT ... FOR UPDATE`, applies the backoff and writes the row in the same
 * transaction. Twenty simultaneous failures therefore count twenty, and only the failure that
 * actually starts a new lockout sends the notice and the audit row (`notified_at`).
 *
 * AUTO-UNLOCK. The lock is a timestamp: once `locked_until` is in the past, `assertNotLocked` lets
 * the person try again without any cleanup job. A valid code clears the row.
 */
import { eq } from "drizzle-orm";
import type { AuditStore } from "../audit";
import type { Database } from "../db/client";
import { twoFactorRateLimits } from "../db/schema/two-factor";

export const ATTEMPTS_BEFORE_LOCKOUT = 5;
export const BACKOFF_SECONDS_SCHEDULE = [30, 60, 120, 300, 900] as const;
export const MAX_DISTINCT_IPS = 25;

export type TwoFactorLockoutRow = {
  userId: string;
  failedAttempts: number;
  lockoutLevel: number;
  lockedUntil: Date | null;
  lastFailedAt: Date | null;
  lastIp: string | null;
  distinctIps: string[];
  notifiedAt: Date | null;
  updatedAt: Date;
};

export type TwoFactorFailureResult = {
  row: TwoFactorLockoutRow;
  /** True only for the failure that starts a new lockout (not for extra concurrent failures). */
  notify: boolean;
};

export type TwoFactorReservationResult = {
  /** Whether this attempt is allowed to proceed to code verification. */
  allowed: boolean;
  /** True when the account was already locked before this attempt arrived. */
  alreadyLocked: boolean;
  row: TwoFactorLockoutRow;
  /** True only for the attempt that transitions the account into a new lockout. */
  notify: boolean;
  retryAfterSeconds: number;
};

export interface TwoFactorLockoutStore {
  get(userId: string): Promise<TwoFactorLockoutRow | null>;
  /**
   * Atomically reserves one attempt BEFORE code verification (#772 burst fix).
   * Serializes concurrent callers via `SELECT ... FOR UPDATE`: if already locked, rejects without
   * allowing verification; otherwise increments the counter and locks once the threshold is reached.
   */
  reserveAttempt(input: {
    userId: string;
    ipAddress?: string | null;
    now: Date;
  }): Promise<TwoFactorReservationResult>;
  /**
   * Refunds one tentative reservation when a pre-check (such as reauth before a TOTP challenge)
   * succeeds, without erasing unrelated prior failures.
   *
   * `createdLock` and `expectedFailedAttempts` describe the reservation being refunded. When the
   * reservation itself created the lock, releasing it must restore the pre-reservation state even
   * if the previous lockout had expired (the counter stays, the new lock goes). When other failures
   * landed after the reservation, the lock stays.
   */
  releaseAttempt(input: {
    userId: string;
    now: Date;
    createdLock?: boolean;
    expectedFailedAttempts?: number;
  }): Promise<void>;
  /**
   * Counts one failure atomically. The implementation must serialize concurrent failures for the
   * same account (row lock or a single UPDATE ... RETURNING statement).
   */
  recordFailure(input: {
    userId: string;
    ipAddress?: string | null;
    now: Date;
  }): Promise<TwoFactorFailureResult>;
  clear(userId: string): Promise<void>;
}

export class TwoFactorAccountLockedError extends Error {
  readonly code = "account_locked" as const;
  readonly status = 429;
  readonly retryAfterSeconds: number;
  readonly lockedUntil: Date;

  constructor(input: { retryAfterSeconds: number; lockedUntil: Date }) {
    super(
      `Muitas tentativas incorretas do segundo fator nesta conta. Aguarde ${input.retryAfterSeconds}s antes de tentar novamente.`,
    );
    this.name = "TwoFactorAccountLockedError";
    this.retryAfterSeconds = input.retryAfterSeconds;
    this.lockedUntil = input.lockedUntil;
  }
}

export function backoffSecondsForLevel(level: number): number {
  if (level <= 0) return 0;
  const idx = Math.min(level - 1, BACKOFF_SECONDS_SCHEDULE.length - 1);
  return BACKOFF_SECONDS_SCHEDULE[idx] ?? 900;
}

function emptyRow(userId: string, now: Date): TwoFactorLockoutRow {
  return {
    userId,
    failedAttempts: 0,
    lockoutLevel: 0,
    lockedUntil: null,
    lastFailedAt: null,
    lastIp: null,
    distinctIps: [],
    notifiedAt: null,
    updatedAt: now,
  };
}

/**
 * The policy in one place: one failure in, the next row out. Shared by the Postgres store (inside
 * its transaction) and the in-memory store used by unit tests, so both count and escalate the same.
 */
export function applyFailure(
  current: TwoFactorLockoutRow | null,
  input: { userId: string; ipAddress?: string | null; now: Date },
): TwoFactorFailureResult {
  const now = input.now;
  const base = current ?? emptyRow(input.userId, now);
  const ip = input.ipAddress?.trim() || "unknown";
  const distinctIps = base.distinctIps.includes(ip)
    ? base.distinctIps
    : [...base.distinctIps, ip].slice(-MAX_DISTINCT_IPS);
  const failedAttempts = base.failedAttempts + 1;
  const wasLocked =
    base.lockedUntil !== null && base.lockedUntil.getTime() > now.getTime();
  const locked = failedAttempts >= ATTEMPTS_BEFORE_LOCKOUT;
  const lockoutLevel = locked
    ? failedAttempts - ATTEMPTS_BEFORE_LOCKOUT + 1
    : base.lockoutLevel;
  const retryAfterSeconds = locked ? backoffSecondsForLevel(lockoutLevel) : 0;
  const lockedUntil = locked
    ? new Date(now.getTime() + retryAfterSeconds * 1000)
    : null;
  const notify = locked && !wasLocked;
  return {
    row: {
      userId: input.userId,
      failedAttempts,
      lockoutLevel,
      lockedUntil,
      lastFailedAt: now,
      lastIp: ip,
      distinctIps,
      notifiedAt: notify ? now : base.notifiedAt,
      updatedAt: now,
    },
    notify,
  };
}

export function createPostgresTwoFactorLockoutStore(
  database: Database,
): TwoFactorLockoutStore {
  return {
    async get(userId) {
      const [row] = await database
        .select()
        .from(twoFactorRateLimits)
        .where(eq(twoFactorRateLimits.userId, userId))
        .limit(1);
      if (!row) return null;
      return {
        userId: row.userId,
        failedAttempts: row.failedAttempts,
        lockoutLevel: row.lockoutLevel,
        lockedUntil: row.lockedUntil,
        lastFailedAt: row.lastFailedAt,
        lastIp: row.lastIp,
        distinctIps: row.distinctIps,
        notifiedAt: row.notifiedAt,
        updatedAt: row.updatedAt,
      };
    },

    async reserveAttempt(input) {
      return database.transaction(async (tx) => {
        await tx
          .insert(twoFactorRateLimits)
          .values({ userId: input.userId })
          .onConflictDoNothing({ target: twoFactorRateLimits.userId });
        const [current] = await tx
          .select()
          .from(twoFactorRateLimits)
          .where(eq(twoFactorRateLimits.userId, input.userId))
          .for("update");
        if (!current)
          throw new Error(
            "The two-factor rate limit row could not be created.",
          );
        const currentRow: TwoFactorLockoutRow = {
          userId: current.userId,
          failedAttempts: current.failedAttempts,
          lockoutLevel: current.lockoutLevel,
          lockedUntil: current.lockedUntil,
          lastFailedAt: current.lastFailedAt,
          lastIp: current.lastIp,
          distinctIps: current.distinctIps,
          notifiedAt: current.notifiedAt,
          updatedAt: current.updatedAt,
        };
        if (
          currentRow.lockedUntil &&
          currentRow.lockedUntil.getTime() > input.now.getTime()
        ) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil(
              (currentRow.lockedUntil.getTime() - input.now.getTime()) / 1000,
            ),
          );
          return {
            allowed: false,
            alreadyLocked: true,
            row: currentRow,
            notify: false,
            retryAfterSeconds,
          };
        }
        const next = applyFailure(currentRow, {
          userId: input.userId,
          ipAddress: input.ipAddress,
          now: input.now,
        });
        await tx
          .update(twoFactorRateLimits)
          .set({
            failedAttempts: next.row.failedAttempts,
            lockoutLevel: next.row.lockoutLevel,
            lockedUntil: next.row.lockedUntil,
            lastFailedAt: next.row.lastFailedAt,
            lastIp: next.row.lastIp,
            distinctIps: next.row.distinctIps,
            notifiedAt: next.row.notifiedAt,
            updatedAt: next.row.updatedAt,
          })
          .where(eq(twoFactorRateLimits.userId, input.userId));
        const lockedUntil = next.row.lockedUntil;
        const retryAfterSeconds =
          lockedUntil && lockedUntil.getTime() > input.now.getTime()
            ? Math.max(
                1,
                Math.ceil((lockedUntil.getTime() - input.now.getTime()) / 1000),
              )
            : 0;
        return {
          allowed: true,
          alreadyLocked: false,
          row: next.row,
          notify: next.notify,
          retryAfterSeconds,
        };
      });
    },

    async releaseAttempt(input) {
      await database.transaction(async (tx) => {
        const [current] = await tx
          .select()
          .from(twoFactorRateLimits)
          .where(eq(twoFactorRateLimits.userId, input.userId))
          .for("update");
        if (!current || current.failedAttempts <= 0) return;
        const nextAttempts = current.failedAttempts - 1;
        if (nextAttempts === 0) {
          await tx
            .delete(twoFactorRateLimits)
            .where(eq(twoFactorRateLimits.userId, input.userId));
          return;
        }
        /*
         * The reservation created the current lock when it was the attempt that crossed the
         * threshold and no other failure landed after it. In that case the refund restores the
         * pre-reservation state: the counter stays, the new lock goes. If other failures landed
         * first, their lock must survive the refund; a valid reauth must not clear TOTP failures.
         */
        const reservationOwnsLock =
          input.createdLock === true &&
          input.expectedFailedAttempts === current.failedAttempts;
        const stillLocked =
          !reservationOwnsLock && nextAttempts >= ATTEMPTS_BEFORE_LOCKOUT;
        const nextLevel = stillLocked
          ? nextAttempts - ATTEMPTS_BEFORE_LOCKOUT + 1
          : 0;
        await tx
          .update(twoFactorRateLimits)
          .set({
            failedAttempts: nextAttempts,
            lockoutLevel: nextLevel,
            lockedUntil: stillLocked ? current.lockedUntil : null,
            notifiedAt: stillLocked ? current.notifiedAt : null,
            updatedAt: input.now,
          })
          .where(eq(twoFactorRateLimits.userId, input.userId));
      });
    },

    async recordFailure(input) {
      return database.transaction(async (tx) => {
        // Creates the row once; a concurrent insert waits and then finds the committed row.
        await tx
          .insert(twoFactorRateLimits)
          .values({ userId: input.userId })
          .onConflictDoNothing({ target: twoFactorRateLimits.userId });
        // The row lock is what serializes simultaneous failures for this account.
        const [current] = await tx
          .select()
          .from(twoFactorRateLimits)
          .where(eq(twoFactorRateLimits.userId, input.userId))
          .for("update");
        if (!current)
          throw new Error(
            "The two-factor rate limit row could not be created.",
          );
        const next = applyFailure(
          {
            userId: current.userId,
            failedAttempts: current.failedAttempts,
            lockoutLevel: current.lockoutLevel,
            lockedUntil: current.lockedUntil,
            lastFailedAt: current.lastFailedAt,
            lastIp: current.lastIp,
            distinctIps: current.distinctIps,
            notifiedAt: current.notifiedAt,
            updatedAt: current.updatedAt,
          },
          { userId: input.userId, ipAddress: input.ipAddress, now: input.now },
        );
        await tx
          .update(twoFactorRateLimits)
          .set({
            failedAttempts: next.row.failedAttempts,
            lockoutLevel: next.row.lockoutLevel,
            lockedUntil: next.row.lockedUntil,
            lastFailedAt: next.row.lastFailedAt,
            lastIp: next.row.lastIp,
            distinctIps: next.row.distinctIps,
            notifiedAt: next.row.notifiedAt,
            updatedAt: next.row.updatedAt,
          })
          .where(eq(twoFactorRateLimits.userId, input.userId));
        return next;
      });
    },

    async clear(userId) {
      await database
        .delete(twoFactorRateLimits)
        .where(eq(twoFactorRateLimits.userId, userId));
    },
  };
}

export type TwoFactorAccountRateLimiter = ReturnType<
  typeof createTwoFactorAccountRateLimiter
>;

export function createTwoFactorAccountRateLimiter(deps: {
  store: TwoFactorLockoutStore;
  auditStore?: AuditStore;
  now?: () => Date;
}) {
  const nowFn = deps.now ?? (() => new Date());

  return {
    async assertNotLocked(userId: string): Promise<void> {
      const current = await deps.store.get(userId);
      if (!current?.lockedUntil) return;
      const now = nowFn();
      const remainingMs = current.lockedUntil.getTime() - now.getTime();
      if (remainingMs > 0) {
        const retryAfterSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
        throw new TwoFactorAccountLockedError({
          retryAfterSeconds,
          lockedUntil: current.lockedUntil,
        });
      }
      // Expired: no write here. The next failure is a new lockout (and a new notice), and a valid
      // code clears the row. Writing `locked_until = NULL` from a stale read could erase a
      // concurrent increment.
    },

    /**
     * Atomically reserves one verification attempt BEFORE checking the code (#772 burst fix).
     * Throws TwoFactorAccountLockedError immediately when the account is already locked.
     */
    async reserveAttempt(input: {
      userId: string;
      ipAddress?: string | null;
      kind: "totp" | "recovery" | "reauth";
    }): Promise<{
      locked: boolean;
      notified: boolean;
      retryAfterSeconds: number;
      lockedUntil: Date | null;
      failedAttempts: number;
      lockoutLevel: number;
      distinctIps: string[];
      onFailure: () => Promise<void>;
    }> {
      const reserved = await deps.store.reserveAttempt({
        userId: input.userId,
        ipAddress: input.ipAddress,
        now: nowFn(),
      });

      if (!reserved.allowed) {
        throw new TwoFactorAccountLockedError({
          retryAfterSeconds: reserved.retryAfterSeconds,
          lockedUntil:
            reserved.row.lockedUntil ??
            new Date(nowFn().getTime() + reserved.retryAfterSeconds * 1000),
        });
      }

      const lockedUntil = reserved.row.lockedUntil;
      const locked =
        lockedUntil !== null &&
        lockedUntil.getTime() > reserved.row.updatedAt.getTime();
      return {
        locked,
        notified: locked && reserved.notify,
        retryAfterSeconds: reserved.retryAfterSeconds,
        lockedUntil,
        failedAttempts: reserved.row.failedAttempts,
        lockoutLevel: reserved.row.lockoutLevel,
        distinctIps: reserved.row.distinctIps,
        onFailure: async () => {
          if (locked && lockedUntil && reserved.notify && deps.auditStore) {
            try {
              await deps.auditStore.insert({
                eventType: "two_factor.rate_limited",
                targetType: "user",
                targetId: input.userId,
                actorUserId: input.userId,
                payload: {
                  kind: input.kind,
                  failedAttempts: reserved.row.failedAttempts,
                  lockoutLevel: reserved.row.lockoutLevel,
                  retryAfterSeconds: reserved.retryAfterSeconds,
                  lockedUntil: lockedUntil.toISOString(),
                  distinctIpCount: reserved.row.distinctIps.length,
                  distinctIps: reserved.row.distinctIps,
                },
              });
            } catch (error) {
              console.error(
                JSON.stringify({
                  type: "two-factor-audit-failed",
                  event: "two_factor.rate_limited",
                  error: error instanceof Error ? error.name : "unknown",
                }),
              );
            }
          }
        },
      };
    },

    async recordFailure(input: {
      userId: string;
      ipAddress?: string | null;
      kind: "totp" | "recovery";
    }): Promise<{
      locked: boolean;
      notified: boolean;
      retryAfterSeconds: number;
      failedAttempts: number;
      lockoutLevel: number;
      distinctIps: string[];
    }> {
      const now = nowFn();
      const { row, notify } = await deps.store.recordFailure({
        userId: input.userId,
        ipAddress: input.ipAddress,
        now,
      });
      const lockedUntil = row.lockedUntil;
      const locked =
        lockedUntil !== null && lockedUntil.getTime() > now.getTime();
      const retryAfterSeconds =
        lockedUntil && locked
          ? Math.max(
              1,
              Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000),
            )
          : 0;

      if (locked && lockedUntil && notify) {
        if (deps.auditStore) {
          // The audit row is information; a failure writing it must not cost the notice or turn the
          // lockout into a 500. The counter is already committed. No IP is logged here (#772 r2).
          try {
            await deps.auditStore.insert({
              eventType: "two_factor.rate_limited",
              targetType: "user",
              targetId: input.userId,
              actorUserId: input.userId,
              payload: {
                kind: input.kind,
                failedAttempts: row.failedAttempts,
                lockoutLevel: row.lockoutLevel,
                retryAfterSeconds,
                lockedUntil: lockedUntil.toISOString(),
                distinctIpCount: row.distinctIps.length,
                distinctIps: row.distinctIps,
              },
            });
          } catch (error) {
            console.error(
              JSON.stringify({
                type: "two-factor-audit-failed",
                event: "two_factor.rate_limited",
                error: error instanceof Error ? error.name : "unknown",
              }),
            );
          }
        }
      }

      return {
        locked,
        notified: locked && notify,
        retryAfterSeconds,
        failedAttempts: row.failedAttempts,
        lockoutLevel: row.lockoutLevel,
        distinctIps: row.distinctIps,
      };
    },

    /** The current account lock, for the status surface after a reload (#772 r2, P3). */
    async status(userId: string): Promise<{
      lockedUntil: Date | null;
      retryAfterSeconds: number;
    }> {
      const current = await deps.store.get(userId);
      const now = nowFn();
      const lockedUntil =
        current?.lockedUntil && current.lockedUntil.getTime() > now.getTime()
          ? current.lockedUntil
          : null;
      return {
        lockedUntil,
        retryAfterSeconds: lockedUntil
          ? Math.max(
              1,
              Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000),
            )
          : 0,
      };
    },

    async releaseAttempt(
      userId: string,
      reservation?: { createdLock?: boolean; expectedFailedAttempts?: number },
    ): Promise<void> {
      await deps.store.releaseAttempt({
        userId,
        now: nowFn(),
        ...(reservation?.createdLock === undefined
          ? {}
          : { createdLock: reservation.createdLock }),
        ...(reservation?.expectedFailedAttempts === undefined
          ? {}
          : { expectedFailedAttempts: reservation.expectedFailedAttempts }),
      });
    },

    async recordSuccess(userId: string): Promise<void> {
      await deps.store.clear(userId);
    },
  };
}
