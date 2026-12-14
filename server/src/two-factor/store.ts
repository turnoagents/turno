/**
 * Persistence for #476.
 *
 * The interface is small on purpose: the service owns the rules, and a test can run every one of
 * them without a database. The Postgres implementation does the three things that must be atomic
 * in SQL — accepting a TOTP step not seen before, consuming a challenge once, and spending a
 * recovery code once — as conditional writes, never as read-then-write.
 */

import { and, desc, eq, gt, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  actionChallenges,
  recoveryCodes,
  type TwoFactorAction,
  twoFactorAttempts,
  twoFactorEmailCodes,
  twoFactorReplays,
  twoFactors,
} from "../db/schema/two-factor";

export type TwoFactorFactor = {
  userId: string;
  secretCiphertext: string;
  enabledAt: Date | null;
};

export type ActionChallengeRecord = {
  id: string;
  userId: string;
  action: TwoFactorAction;
  deviceKeyThumbprint: string;
  nonce: string;
  /** Present only on a `re_enroll` challenge: the recovery code it is bound to. */
  recoveryCodeHash: string | null;
  expiresAt: Date;
  consumedAt: Date | null;
};

class ReEnrollAbort extends Error {
  constructor(readonly reason: "challenge_expired" | "not_enabled") {
    super(reason);
  }
}

export type TwoFactorEmailCodeResult =
  | "ok"
  | "invalid"
  | "missing"
  | "too_many";

export type TwoFactorStore = {
  factor(userId: string): Promise<TwoFactorFactor | null>;
  /** Writes a pending secret, replacing an earlier pending one. Never overwrites an enabled row. */
  savePending(input: {
    userId: string;
    secretCiphertext: string;
    now: Date;
  }): Promise<boolean>;
  /** Turns a pending row into an enabled factor. False when there is nothing pending. */
  enable(input: { userId: string; now: Date }): Promise<boolean>;
  /**
   * Replaces even an enabled factor with a pending secret, for a recovery re-enrollment. Only the
   * service calls it, after a recovery code and the local confirmation of #425 etapa 2.
   */
  replaceWithPending(input: {
    userId: string;
    secretCiphertext: string;
    now: Date;
  }): Promise<boolean>;
  /** Deletes the factor and every row that belongs to it, in one transaction. */
  disable(userId: string): Promise<void>;

  attempts(userId: string): Promise<{
    failures: number;
    lockedUntil: Date | null;
  }>;
  recordFailure(input: {
    userId: string;
    now: Date;
    maxFailures: number;
    lockMs: number;
  }): Promise<{ failures: number; lockedUntil: Date | null }>;
  clearFailures(userId: string): Promise<void>;

  /** Atomically accepts `step` when it is newer than the last accepted one. */
  acceptStep(input: {
    userId: string;
    step: number;
    now: Date;
  }): Promise<boolean>;

  createChallenge(input: {
    userId: string;
    action: TwoFactorAction;
    deviceKeyThumbprint: string;
    nonce: string;
    /** Only for a `re_enroll` challenge. */
    recoveryCodeHash?: string;
    now: Date;
    expiresAt: Date;
  }): Promise<ActionChallengeRecord>;
  /** Whether this exact recovery code still exists and has not been spent. */
  hasUnusedRecoveryCode(userId: string, codeHash: string): Promise<boolean>;
  challenge(userId: string, id: string): Promise<ActionChallengeRecord | null>;
  /** Consumes a live challenge once. False when expired, already used, or somebody else's. */
  consumeChallenge(input: {
    userId: string;
    id: string;
    action: TwoFactorAction;
    now: Date;
  }): Promise<boolean>;

  saveRecoveryCodes(input: {
    userId: string;
    codeHashes: string[];
    now: Date;
  }): Promise<void>;
  /** Spends one unused recovery code. False when the hash is unknown or already used. */
  useRecoveryCode(input: {
    userId: string;
    codeHash: string;
    now: Date;
  }): Promise<boolean>;
  /**
   * #425 etapa 2: spends the code, consumes the challenge and replaces the factor in ONE
   * transaction. A code already spent, an expired challenge or a factor gone all leave the other
   * two untouched, so a failed attempt never burns the request.
   */
  consumeReEnroll(input: {
    userId: string;
    challengeId: string;
    codeHash: string;
    secretCiphertext: string;
    now: Date;
  }): Promise<"ok" | "code_spent" | "challenge_expired" | "not_enabled">;
  /**
   * The recovery re-enrollment without a local confirmation (28/11): spends one unused recovery
   * code and replaces the enabled factor with a pending secret in one transaction.
   *
   * The password proof happened before this call. A code already spent or unknown leaves the
   * factor untouched; a factor that is not enabled leaves the code untouched. The new secret only
   * becomes active when `verifyEnrollment` accepts the first code.
   */
  consumeRecoveryAndReplace(input: {
    userId: string;
    codeHash: string;
    secretCiphertext: string;
    now: Date;
  }): Promise<"ok" | "code_spent" | "not_enabled">;
  recoveryCodeCount(userId: string): Promise<number>;

  createEmailCode(input: {
    userId: string;
    purpose: string;
    codeHash: string;
    now: Date;
    expiresAt: Date;
  }): Promise<void>;
  consumeEmailCode(input: {
    userId: string;
    purpose: string;
    codeHash: string;
    now: Date;
    maxFailures: number;
  }): Promise<TwoFactorEmailCodeResult>;
};

export function createTwoFactorStore(database: Database): TwoFactorStore {
  return {
    async factor(userId) {
      const [row] = await database
        .select({
          userId: twoFactors.userId,
          secretCiphertext: twoFactors.secretCiphertext,
          enabledAt: twoFactors.enabledAt,
        })
        .from(twoFactors)
        .where(eq(twoFactors.userId, userId))
        .limit(1);
      return row ?? null;
    },

    async savePending(input) {
      const [row] = await database
        .insert(twoFactors)
        .values({
          userId: input.userId,
          secretCiphertext: input.secretCiphertext,
          enabledAt: null,
          createdAt: input.now,
          updatedAt: input.now,
        })
        .onConflictDoUpdate({
          target: twoFactors.userId,
          // An enabled factor is never replaced: the caller must disable it first, with a code.
          setWhere: isNull(twoFactors.enabledAt),
          set: {
            secretCiphertext: input.secretCiphertext,
            updatedAt: input.now,
          },
        })
        .returning({ userId: twoFactors.userId });
      return Boolean(row);
    },

    async enable(input) {
      const [row] = await database
        .update(twoFactors)
        .set({ enabledAt: input.now, updatedAt: input.now })
        .where(
          and(
            eq(twoFactors.userId, input.userId),
            isNull(twoFactors.enabledAt),
          ),
        )
        .returning({ userId: twoFactors.userId });
      return Boolean(row);
    },

    async replaceWithPending(input) {
      const [row] = await database
        .update(twoFactors)
        .set({
          secretCiphertext: input.secretCiphertext,
          enabledAt: null,
          updatedAt: input.now,
        })
        .where(eq(twoFactors.userId, input.userId))
        .returning({ userId: twoFactors.userId });
      return Boolean(row);
    },

    async disable(userId) {
      await database.transaction(async (tx) => {
        await tx
          .delete(actionChallenges)
          .where(eq(actionChallenges.userId, userId));
        await tx
          .delete(twoFactorEmailCodes)
          .where(eq(twoFactorEmailCodes.userId, userId));
        await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
        await tx
          .delete(twoFactorReplays)
          .where(eq(twoFactorReplays.userId, userId));
        await tx
          .delete(twoFactorAttempts)
          .where(eq(twoFactorAttempts.userId, userId));
        await tx.delete(twoFactors).where(eq(twoFactors.userId, userId));
      });
    },

    async attempts(userId) {
      const [row] = await database
        .select({
          failures: twoFactorAttempts.failures,
          lockedUntil: twoFactorAttempts.lockedUntil,
        })
        .from(twoFactorAttempts)
        .where(eq(twoFactorAttempts.userId, userId))
        .limit(1);
      return {
        failures: row?.failures ?? 0,
        lockedUntil: row?.lockedUntil ?? null,
      };
    },

    async recordFailure(input) {
      /*
       * One statement, so two failures at the same instant both count. The nested CASE repeats the
       * next value because Postgres cannot read the value being written; the expired lock resets
       * the budget on the first failure after it, and a spent budget stamps a new lock.
       */
      const now = input.now;
      const lockUntil = new Date(now.getTime() + input.lockMs);
      const nextFailures = sql<number>`case
        when ${twoFactorAttempts.lockedUntil} is not null
          and ${twoFactorAttempts.lockedUntil} <= ${now}::timestamptz
        then 1
        else ${twoFactorAttempts.failures} + 1
      end`;
      const [row] = await database
        .insert(twoFactorAttempts)
        .values({
          userId: input.userId,
          failures: 1,
          lockedUntil: null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: twoFactorAttempts.userId,
          set: {
            failures: nextFailures,
            lockedUntil: sql`case when (${nextFailures}) >= ${input.maxFailures} then ${lockUntil}::timestamptz else null end`,
            updatedAt: now,
          },
        })
        .returning({
          failures: twoFactorAttempts.failures,
          lockedUntil: twoFactorAttempts.lockedUntil,
        });
      return {
        failures: row?.failures ?? 1,
        lockedUntil: row?.lockedUntil ?? null,
      };
    },

    async clearFailures(userId) {
      await database
        .insert(twoFactorAttempts)
        .values({
          userId,
          failures: 0,
          lockedUntil: null,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: twoFactorAttempts.userId,
          set: { failures: 0, lockedUntil: null, updatedAt: new Date() },
        });
    },

    async acceptStep(input) {
      const [row] = await database
        .insert(twoFactorReplays)
        .values({
          userId: input.userId,
          lastStep: input.step,
          updatedAt: input.now,
        })
        .onConflictDoUpdate({
          target: twoFactorReplays.userId,
          set: { lastStep: input.step, updatedAt: input.now },
          setWhere: lte(twoFactorReplays.lastStep, input.step - 1),
        })
        .returning({ userId: twoFactorReplays.userId });
      return Boolean(row);
    },

    async createChallenge(input) {
      const [row] = await database
        .insert(actionChallenges)
        .values({
          userId: input.userId,
          action: input.action,
          deviceKeyThumbprint: input.deviceKeyThumbprint,
          nonce: input.nonce,
          recoveryCodeHash: input.recoveryCodeHash ?? null,
          createdAt: input.now,
          expiresAt: input.expiresAt,
        })
        .returning();
      if (!row) throw new Error("the action challenge was not written");
      return row;
    },

    async hasUnusedRecoveryCode(userId, codeHash) {
      const [row] = await database
        .select({ id: recoveryCodes.id })
        .from(recoveryCodes)
        .where(
          and(
            eq(recoveryCodes.userId, userId),
            eq(recoveryCodes.codeHash, codeHash),
            isNull(recoveryCodes.usedAt),
          ),
        )
        .limit(1);
      return Boolean(row);
    },

    async challenge(userId, id) {
      const [row] = await database
        .select()
        .from(actionChallenges)
        .where(
          and(eq(actionChallenges.id, id), eq(actionChallenges.userId, userId)),
        )
        .limit(1);
      return row ?? null;
    },

    async consumeChallenge(input) {
      const [row] = await database
        .update(actionChallenges)
        .set({ consumedAt: input.now })
        .where(
          and(
            eq(actionChallenges.id, input.id),
            eq(actionChallenges.userId, input.userId),
            eq(actionChallenges.action, input.action),
            isNull(actionChallenges.consumedAt),
            gt(actionChallenges.expiresAt, input.now),
          ),
        )
        .returning({ id: actionChallenges.id });
      return Boolean(row);
    },

    async saveRecoveryCodes(input) {
      await database.transaction(async (tx) => {
        await tx
          .delete(recoveryCodes)
          .where(eq(recoveryCodes.userId, input.userId));
        if (input.codeHashes.length === 0) return;
        await tx.insert(recoveryCodes).values(
          input.codeHashes.map((codeHash) => ({
            userId: input.userId,
            codeHash,
            createdAt: input.now,
          })),
        );
      });
    },

    async useRecoveryCode(input) {
      const [row] = await database
        .update(recoveryCodes)
        .set({ usedAt: input.now })
        .where(
          and(
            eq(recoveryCodes.userId, input.userId),
            eq(recoveryCodes.codeHash, input.codeHash),
            isNull(recoveryCodes.usedAt),
          ),
        )
        .returning({ id: recoveryCodes.id });
      return Boolean(row);
    },

    async consumeReEnroll(input) {
      try {
        return await database.transaction(async (tx) => {
          // The code first: if it is already spent, the challenge below is never touched.
          const [code] = await tx
            .update(recoveryCodes)
            .set({ usedAt: input.now })
            .where(
              and(
                eq(recoveryCodes.userId, input.userId),
                eq(recoveryCodes.codeHash, input.codeHash),
                isNull(recoveryCodes.usedAt),
              ),
            )
            .returning({ id: recoveryCodes.id });
          if (!code) return "code_spent";
          const [challenge] = await tx
            .update(actionChallenges)
            .set({ consumedAt: input.now })
            .where(
              and(
                eq(actionChallenges.id, input.challengeId),
                eq(actionChallenges.userId, input.userId),
                eq(actionChallenges.action, "re_enroll"),
                isNull(actionChallenges.consumedAt),
                gt(actionChallenges.expiresAt, input.now),
                eq(actionChallenges.recoveryCodeHash, input.codeHash),
              ),
            )
            .returning({ id: actionChallenges.id });
          if (!challenge) throw new ReEnrollAbort("challenge_expired");
          const [factor] = await tx
            .update(twoFactors)
            .set({
              secretCiphertext: input.secretCiphertext,
              enabledAt: null,
              updatedAt: input.now,
            })
            .where(eq(twoFactors.userId, input.userId))
            .returning({ userId: twoFactors.userId });
          if (!factor) throw new ReEnrollAbort("not_enabled");
          return "ok";
        });
      } catch (error) {
        if (error instanceof ReEnrollAbort) return error.reason;
        throw error;
      }
    },

    async consumeRecoveryAndReplace(input) {
      return database.transaction(async (tx) => {
        /*
         * THE FACTOR IS CHECKED BEFORE THE CODE. A request for an account whose factor is not on
         * must not burn a code: the transaction returns before the update, so the row stays
         * unused and the person can try again after the factor is restored.
         */
        const [factor] = await tx
          .select({ enabledAt: twoFactors.enabledAt })
          .from(twoFactors)
          .where(eq(twoFactors.userId, input.userId))
          .limit(1)
          // Two replacements at once must not both spend a code and race for the same row.
          .for("update");
        if (!factor?.enabledAt) return "not_enabled";

        const [code] = await tx
          .update(recoveryCodes)
          .set({ usedAt: input.now })
          .where(
            and(
              eq(recoveryCodes.userId, input.userId),
              eq(recoveryCodes.codeHash, input.codeHash),
              isNull(recoveryCodes.usedAt),
            ),
          )
          .returning({ id: recoveryCodes.id });
        if (!code) return "code_spent";

        const [replaced] = await tx
          .update(twoFactors)
          .set({
            secretCiphertext: input.secretCiphertext,
            enabledAt: null,
            updatedAt: input.now,
          })
          .where(
            and(
              eq(twoFactors.userId, input.userId),
              isNotNull(twoFactors.enabledAt),
            ),
          )
          .returning({ userId: twoFactors.userId });
        // The factor was read in this transaction and only this flow writes it; a missing row
        // here would be a database contradiction, and the transaction must not commit the code.
        if (!replaced)
          throw new Error("the factor disappeared during re-enrollment");
        return "ok";
      });
    },

    async recoveryCodeCount(userId) {
      const [row] = await database
        .select({ count: sql<number>`count(*)::int` })
        .from(recoveryCodes)
        .where(
          and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)),
        );
      return row?.count ?? 0;
    },

    async createEmailCode(input) {
      await database.transaction(async (tx) => {
        await tx
          .delete(twoFactorEmailCodes)
          .where(
            and(
              eq(twoFactorEmailCodes.userId, input.userId),
              eq(twoFactorEmailCodes.purpose, input.purpose),
            ),
          );
        await tx.insert(twoFactorEmailCodes).values({
          userId: input.userId,
          purpose: input.purpose,
          codeHash: input.codeHash,
          createdAt: input.now,
          expiresAt: input.expiresAt,
        });
      });
    },

    async consumeEmailCode(input) {
      return database.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(twoFactorEmailCodes)
          .where(
            and(
              eq(twoFactorEmailCodes.userId, input.userId),
              eq(twoFactorEmailCodes.purpose, input.purpose),
              isNull(twoFactorEmailCodes.consumedAt),
              gt(twoFactorEmailCodes.expiresAt, input.now),
            ),
          )
          .orderBy(desc(twoFactorEmailCodes.createdAt))
          .limit(1)
          .for("update");
        if (!row) return "missing";
        if (row.codeHash !== input.codeHash) {
          const failures = row.failures + 1;
          await tx
            .update(twoFactorEmailCodes)
            .set({
              failures,
              ...(failures >= input.maxFailures
                ? { consumedAt: input.now }
                : {}),
            })
            .where(eq(twoFactorEmailCodes.id, row.id));
          return failures >= input.maxFailures ? "too_many" : "invalid";
        }
        const [used] = await tx
          .update(twoFactorEmailCodes)
          .set({ consumedAt: input.now })
          .where(
            and(
              eq(twoFactorEmailCodes.id, row.id),
              isNull(twoFactorEmailCodes.consumedAt),
            ),
          )
          .returning({ id: twoFactorEmailCodes.id });
        return used ? "ok" : "missing";
      });
    },
  };
}

/** Whether an account has a confirmed factor, for the #302 door. */
export async function twoFactorEnabled(
  store: TwoFactorStore,
  userId: string,
): Promise<boolean> {
  const factor = await store.factor(userId);
  return Boolean(factor?.enabledAt);
}

/** Kept for callers that only need the liveness test without the rest of the service. */
export function hasLiveFactor(
  factor: TwoFactorFactor | null | undefined,
): boolean {
  return Boolean(factor?.enabledAt);
}

/** A helper the service uses to keep its own queries honest. */
export function isLocked(
  attempts: { lockedUntil: Date | null },
  now: Date,
): boolean {
  return Boolean(
    attempts.lockedUntil && attempts.lockedUntil.getTime() > now.getTime(),
  );
}
