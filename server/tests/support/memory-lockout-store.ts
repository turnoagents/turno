/**
 * An in-memory `TwoFactorLockoutStore` with the same serialization as the Postgres store.
 *
 * Tests that exercise concurrent 2FA attempts must not use a get-then-set fake: the race being
 * tested is exactly the one that a non-atomic fake hides. Every operation takes the per-user row
 * lock, and `reserveAttempt`/`releaseAttempt` follow the production refund semantics.
 */
import {
  ATTEMPTS_BEFORE_LOCKOUT,
  applyFailure,
  type TwoFactorLockoutRow,
  type TwoFactorLockoutStore,
} from "../../src/two-factor/lockout";

export function createMemoryLockoutStore(): TwoFactorLockoutStore & {
  rows: Map<string, TwoFactorLockoutRow>;
} {
  const rows = new Map<string, TwoFactorLockoutRow>();
  const queues = new Map<string, Promise<void>>();

  async function withRowLock<T>(
    userId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const previous = queues.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => next);
    queues.set(userId, tail);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (queues.get(userId) === tail) queues.delete(userId);
    }
  }

  return {
    rows,
    async get(userId) {
      return rows.get(userId) ?? null;
    },
    async reserveAttempt(input) {
      return withRowLock(input.userId, async () => {
        // Yield once so concurrent callers really interleave at the await point.
        await Promise.resolve();
        const current = rows.get(input.userId) ?? null;
        if (
          current?.lockedUntil &&
          current.lockedUntil.getTime() > input.now.getTime()
        ) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil(
              (current.lockedUntil.getTime() - input.now.getTime()) / 1000,
            ),
          );
          return {
            allowed: false,
            alreadyLocked: true,
            row: current,
            notify: false,
            retryAfterSeconds,
          };
        }
        const next = applyFailure(current, input);
        rows.set(input.userId, {
          ...next.row,
          distinctIps: [...next.row.distinctIps],
        });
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
      return withRowLock(input.userId, async () => {
        const current = rows.get(input.userId);
        if (!current || current.failedAttempts <= 0) return;
        const nextAttempts = current.failedAttempts - 1;
        if (nextAttempts === 0) {
          rows.delete(input.userId);
          return;
        }
        const reservationOwnsLock =
          input.createdLock === true &&
          input.expectedFailedAttempts === current.failedAttempts;
        const stillLocked =
          !reservationOwnsLock && nextAttempts >= ATTEMPTS_BEFORE_LOCKOUT;
        rows.set(input.userId, {
          ...current,
          failedAttempts: nextAttempts,
          lockoutLevel: stillLocked
            ? nextAttempts - ATTEMPTS_BEFORE_LOCKOUT + 1
            : 0,
          lockedUntil: stillLocked ? current.lockedUntil : null,
          notifiedAt: stillLocked ? current.notifiedAt : null,
          updatedAt: input.now,
        });
      });
    },
    async recordFailure(input) {
      return withRowLock(input.userId, async () => {
        const next = applyFailure(rows.get(input.userId) ?? null, input);
        rows.set(input.userId, {
          ...next.row,
          distinctIps: [...next.row.distinctIps],
        });
        return next;
      });
    },
    async clear(userId) {
      rows.delete(userId);
    },
  };
}
