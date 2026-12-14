import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema";
import {
  ATTEMPTS_BEFORE_LOCKOUT,
  applyFailure,
  createPostgresTwoFactorLockoutStore,
  createTwoFactorAccountRateLimiter,
  type TwoFactorLockoutRow,
  type TwoFactorLockoutStore,
} from "../src/two-factor/lockout";
import {
  createTwoFactorService,
  type TwoFactorError,
} from "../src/two-factor/service";
import type {
  ActionChallengeRecord,
  TwoFactorStore,
} from "../src/two-factor/store";
import { totpFor } from "../src/two-factor/totp";
import { testDatabaseUrlFrom } from "./support/database";

const KEY = "two-factor-burst-test-key-0123456789";
const NOW = Date.parse("2026-12-07T15:00:00Z");

async function codeAt(secret: string, now: number): Promise<string> {
  return totpFor(secret).hotp(Math.floor(now / 1000 / 30));
}

function createSerializedMemoryLockoutStore(): TwoFactorLockoutStore & {
  rows: Map<string, TwoFactorLockoutRow>;
} {
  const rows = new Map<string, TwoFactorLockoutRow>();
  const queues = new Map<string, Promise<void>>();

  async function withRowLock<T>(
    userId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const prev = queues.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    queues.set(userId, tail);
    await prev;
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
        // Yield once to simulate DB round-trip inside SELECT ... FOR UPDATE.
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
        rows.set(input.userId, next.row);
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
        rows.set(input.userId, next.row);
        return next;
      });
    },
    async clear(userId) {
      rows.delete(userId);
    },
  };
}

function createMemoryTwoFactorStore(hooks?: {
  onFactorRead?: () => void;
  onEmailCodeCheck?: () => void;
  onRecoveryCheck?: () => void;
}): TwoFactorStore {
  const factors = new Map<
    string,
    { userId: string; secretCiphertext: string; enabledAt: Date | null }
  >();
  const attempts = new Map<
    string,
    { failures: number; lockedUntil: Date | null }
  >();
  const replays = new Map<string, number>();
  const challenges = new Map<string, ActionChallengeRecord>();
  const recovery = new Map<
    string,
    Array<{ hash: string; usedAt: Date | null }>
  >();
  const emailCodes = new Map<
    string,
    {
      hash: string;
      failures: number;
      expiresAt: Date;
      consumedAt: Date | null;
    }
  >();

  return {
    async factor(userId) {
      hooks?.onFactorRead?.();
      return factors.get(userId) ?? null;
    },
    async savePending({ userId, secretCiphertext }) {
      const existing = factors.get(userId);
      if (existing?.enabledAt) return false;
      factors.set(userId, { userId, secretCiphertext, enabledAt: null });
      return true;
    },
    async enable({ userId, now }) {
      const factor = factors.get(userId);
      if (!factor || factor.enabledAt) return false;
      factor.enabledAt = now;
      return true;
    },
    async replaceWithPending({ userId, secretCiphertext }) {
      const factor = factors.get(userId);
      if (!factor) return false;
      factor.secretCiphertext = secretCiphertext;
      factor.enabledAt = null;
      return true;
    },
    async disable(userId) {
      factors.delete(userId);
      attempts.delete(userId);
      replays.delete(userId);
      recovery.delete(userId);
    },
    async attempts(userId) {
      return attempts.get(userId) ?? { failures: 0, lockedUntil: null };
    },
    async recordFailure({ userId, now, maxFailures, lockMs }) {
      const current = attempts.get(userId);
      const expired =
        current?.lockedUntil && current.lockedUntil.getTime() <= now.getTime();
      const failures = !current || expired ? 1 : current.failures + 1;
      const lockedUntil =
        failures >= maxFailures ? new Date(now.getTime() + lockMs) : null;
      attempts.set(userId, { failures, lockedUntil });
      return { failures, lockedUntil };
    },
    async clearFailures(userId) {
      attempts.set(userId, { failures: 0, lockedUntil: null });
    },
    async acceptStep({ userId, step }) {
      const last = replays.get(userId);
      if (last !== undefined && step <= last) return false;
      replays.set(userId, step);
      return true;
    },
    async createChallenge(input) {
      const record: ActionChallengeRecord = {
        id: randomUUID(),
        userId: input.userId,
        action: input.action,
        deviceKeyThumbprint: input.deviceKeyThumbprint,
        nonce: input.nonce,
        recoveryCodeHash: input.recoveryCodeHash ?? null,
        expiresAt: input.expiresAt,
        consumedAt: null,
      };
      challenges.set(record.id, record);
      return record;
    },
    async hasUnusedRecoveryCode(userId, codeHash) {
      hooks?.onRecoveryCheck?.();
      return Boolean(
        recovery
          .get(userId)
          ?.find((item) => item.hash === codeHash && !item.usedAt),
      );
    },
    async challenge(userId, id) {
      const record = challenges.get(id);
      return record?.userId === userId ? record : null;
    },
    async consumeChallenge({ userId, id, action, now }) {
      const record = challenges.get(id);
      if (
        !record ||
        record.userId !== userId ||
        record.action !== action ||
        record.consumedAt ||
        record.expiresAt.getTime() <= now.getTime()
      )
        return false;
      record.consumedAt = now;
      return true;
    },
    async saveRecoveryCodes({ userId, codeHashes }) {
      recovery.set(
        userId,
        codeHashes.map((hash) => ({ hash, usedAt: null })),
      );
    },
    async useRecoveryCode({ userId, codeHash, now }) {
      const entry = recovery
        .get(userId)
        ?.find((item) => item.hash === codeHash);
      if (!entry || entry.usedAt) return false;
      entry.usedAt = now;
      return true;
    },
    async consumeReEnroll({
      userId,
      challengeId,
      codeHash,
      secretCiphertext,
      now,
    }) {
      hooks?.onRecoveryCheck?.();
      const entry = recovery
        .get(userId)
        ?.find((item) => item.hash === codeHash && !item.usedAt);
      if (!entry) return "code_spent";
      const challenge = challenges.get(challengeId);
      if (
        !challenge ||
        challenge.userId !== userId ||
        challenge.action !== "re_enroll" ||
        challenge.consumedAt ||
        challenge.expiresAt.getTime() <= now.getTime() ||
        challenge.recoveryCodeHash !== codeHash
      )
        return "challenge_expired";
      const factor = factors.get(userId);
      if (!factor) return "not_enabled";
      entry.usedAt = now;
      challenge.consumedAt = now;
      factor.secretCiphertext = secretCiphertext;
      factor.enabledAt = null;
      return "ok";
    },
    async consumeRecoveryAndReplace({
      userId,
      codeHash,
      secretCiphertext,
      now,
    }) {
      hooks?.onRecoveryCheck?.();
      const factor = factors.get(userId);
      if (!factor?.enabledAt) return "not_enabled";
      const entry = recovery
        .get(userId)
        ?.find((item) => item.hash === codeHash && !item.usedAt);
      if (!entry) return "code_spent";
      entry.usedAt = now;
      factor.secretCiphertext = secretCiphertext;
      factor.enabledAt = null;
      return "ok";
    },
    async recoveryCodeCount(userId) {
      return (recovery.get(userId) ?? []).filter((entry) => !entry.usedAt)
        .length;
    },
    async createEmailCode({ userId, purpose, codeHash, expiresAt }) {
      emailCodes.set(`${userId}:${purpose}`, {
        hash: codeHash,
        failures: 0,
        expiresAt,
        consumedAt: null,
      });
    },
    async consumeEmailCode({ userId, purpose, codeHash, now, maxFailures }) {
      hooks?.onEmailCodeCheck?.();
      const entry = emailCodes.get(`${userId}:${purpose}`);
      if (
        !entry ||
        entry.consumedAt ||
        entry.expiresAt.getTime() <= now.getTime()
      )
        return "missing";
      if (entry.hash !== codeHash) {
        entry.failures += 1;
        if (entry.failures >= maxFailures) entry.consumedAt = now;
        return entry.failures >= maxFailures ? "too_many" : "invalid";
      }
      entry.consumedAt = now;
      return "ok";
    },
  };
}

function createHarness(options?: { hasPassword?: boolean }) {
  const clock = { now: NOW };
  const lockoutStore = createSerializedMemoryLockoutStore();
  const accountRateLimiter = createTwoFactorAccountRateLimiter({
    store: lockoutStore,
    now: () => new Date(clock.now),
  });
  let passwordChecks = 0;
  let emailCodeChecks = 0;
  let recoveryChecks = 0;
  const sentCodes: string[] = [];
  const notices: string[] = [];

  const store = createMemoryTwoFactorStore({
    onEmailCodeCheck: () => {
      emailCodeChecks += 1;
    },
    onRecoveryCheck: () => {
      recoveryChecks += 1;
    },
  });

  const service = createTwoFactorService({
    store,
    key: KEY,
    issuer: "Turno",
    accountRateLimiter,
    now: () => clock.now,
    reauth: {
      hasPassword: async () => options?.hasPassword ?? true,
      verifyPassword: async ({ password }) => {
        passwordChecks += 1;
        // Simulate async password hash verification delay so concurrent callers overlap.
        await new Promise((resolve) => setTimeout(resolve, 5));
        return password === "right-password";
      },
    },
    notifier: {
      emailCode: async ({ code }) => {
        sentCodes.push(code);
      },
      notice: async ({ event }) => {
        notices.push(event);
      },
    },
  });

  return {
    clock,
    store,
    lockoutStore,
    accountRateLimiter,
    service,
    sentCodes,
    notices,
    getCounts: () => ({
      passwordChecks,
      emailCodeChecks,
      recoveryChecks,
    }),
  };
}

async function enrollAndEnable(h: ReturnType<typeof createHarness>) {
  const enrollment = await h.service.enroll({
    userId: "user-1",
    email: "user@example.com",
    headers: new Headers(),
    password: "right-password",
  });
  const code = await codeAt(enrollment.secret, h.clock.now);
  const verified = await h.service.verifyEnrollment({
    userId: "user-1",
    email: "user@example.com",
    code,
  });
  return { secret: enrollment.secret, recoveryCodes: verified.recoveryCodes };
}

describe("2FA burst race protection (#772)", () => {
  test("20 concurrent wrong TOTP codes in Promise.all only allow up to ATTEMPTS_BEFORE_LOCKOUT checks and lock the rest", async () => {
    const h = createHarness();
    const { secret } = await enrollAndEnable(h);
    const challenge = await h.service.createChallenge({
      userId: "user-1",
      action: "disable_2fa",
      deviceKeyThumbprint: "account",
      headers: new Headers(),
      password: "right-password",
    });

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        h.service.confirmChallenge({
          userId: "user-1",
          email: "user@example.com",
          action: "disable_2fa",
          challengeId: challenge.challengeId,
          code: String(100000 + i),
          ipAddress: `198.51.100.${i + 1}`,
        }),
      ),
    );

    const codes = results.map((r) => {
      expect(r.status).toBe("rejected");
      const err = (r as PromiseRejectedResult).reason as TwoFactorError;
      return err.code;
    });

    const invalidCount = codes.filter((c) => c === "invalid_code").length;
    const lockedCount = codes.filter((c) => c === "account_locked").length;

    // Attempts 1..4 fail with invalid_code, attempt 5 locks with account_locked,
    // and attempts 6..20 are rejected before verification with account_locked.
    expect(invalidCount).toBe(ATTEMPTS_BEFORE_LOCKOUT - 1);
    expect(lockedCount).toBe(20 - (ATTEMPTS_BEFORE_LOCKOUT - 1));
    expect(h.lockoutStore.rows.get("user-1")?.failedAttempts).toBe(
      ATTEMPTS_BEFORE_LOCKOUT,
    );
    expect(h.notices.filter((e) => e === "account_locked")).toHaveLength(1);

    // A valid TOTP code stays refused while the lockout is active.
    h.clock.now += 30_000 - 1_000;
    const validWhileLocked = await codeAt(secret, h.clock.now);
    await expect(
      h.service.confirmChallenge({
        userId: "user-1",
        email: "user@example.com",
        action: "disable_2fa",
        challengeId: challenge.challengeId,
        code: validWhileLocked,
      }),
    ).rejects.toMatchObject({ code: "account_locked", status: 429 });

    // Once the 30s cooldown expires, a valid code succeeds and resets the counter.
    h.clock.now += 2_000;
    const validAfterCooldown = await codeAt(secret, h.clock.now);
    await expect(
      h.service.confirmChallenge({
        userId: "user-1",
        email: "user@example.com",
        action: "disable_2fa",
        challengeId: challenge.challengeId,
        code: validAfterCooldown,
      }),
    ).resolves.toMatchObject({ attestation: { action: "disable_2fa" } });

    expect(h.lockoutStore.rows.get("user-1")).toBeUndefined();
  });

  test("20 concurrent wrong password reauth attempts only verify up to ATTEMPTS_BEFORE_LOCKOUT times", async () => {
    const h = createHarness({ hasPassword: true });
    await enrollAndEnable(h);
    const before = h.getCounts().passwordChecks;

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        h.service.createChallenge({
          userId: "user-1",
          action: "disable_2fa",
          deviceKeyThumbprint: "account",
          headers: new Headers(),
          password: `wrong-password-${i}`,
        }),
      ),
    );

    const after = h.getCounts().passwordChecks;
    expect(after - before).toBeLessThanOrEqual(ATTEMPTS_BEFORE_LOCKOUT);

    const errorCodes = results.map((r) => {
      expect(r.status).toBe("rejected");
      return ((r as PromiseRejectedResult).reason as TwoFactorError).code;
    });
    expect(errorCodes.filter((c) => c === "account_locked").length).toBe(
      20 - (ATTEMPTS_BEFORE_LOCKOUT - 1),
    );
  });

  test("20 concurrent wrong email-code reauth attempts only verify up to ATTEMPTS_BEFORE_LOCKOUT times", async () => {
    const h = createHarness({ hasPassword: false });
    await h.service.requestEmailCode({
      userId: "user-1",
      email: "user@example.com",
      purpose: "enroll_2fa",
    });
    const enrollment = await h.service.enroll({
      userId: "user-1",
      email: "user@example.com",
      headers: new Headers(),
      emailCode: h.sentCodes[0],
    });
    await h.service.verifyEnrollment({
      userId: "user-1",
      email: "user@example.com",
      code: await codeAt(enrollment.secret, h.clock.now),
    });

    await h.service.requestEmailCode({
      userId: "user-1",
      email: "user@example.com",
      purpose: "disable_2fa",
    });
    const before = h.getCounts().emailCodeChecks;

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        h.service.createChallenge({
          userId: "user-1",
          action: "disable_2fa",
          deviceKeyThumbprint: "account",
          headers: new Headers(),
          emailCode: String(200000 + i),
        }),
      ),
    );

    const after = h.getCounts().emailCodeChecks;
    expect(after - before).toBeLessThanOrEqual(ATTEMPTS_BEFORE_LOCKOUT);

    const lockedCount = results.filter(
      (r) =>
        r.status === "rejected" &&
        (r.reason as TwoFactorError).code === "account_locked",
    ).length;
    expect(lockedCount).toBe(20 - (ATTEMPTS_BEFORE_LOCKOUT - 1));
  });

  test("20 concurrent wrong recovery codes in reEnrollWithRecovery only verify up to ATTEMPTS_BEFORE_LOCKOUT times", async () => {
    const h = createHarness({ hasPassword: true });
    await enrollAndEnable(h);
    const before = h.getCounts().recoveryChecks;

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        h.service.reEnrollWithRecovery({
          userId: "user-1",
          email: "user@example.com",
          headers: new Headers(),
          password: "right-password",
          recoveryCode: `WRONG-${String(i).padStart(5, "0")}`,
          ipAddress: `203.0.113.${i + 1}`,
        }),
      ),
    );

    const after = h.getCounts().recoveryChecks;
    expect(after - before).toBeLessThanOrEqual(ATTEMPTS_BEFORE_LOCKOUT);

    const lockedCount = results.filter(
      (r) =>
        r.status === "rejected" &&
        (r.reason as TwoFactorError).code === "account_locked",
    ).length;
    expect(lockedCount).toBe(20 - (ATTEMPTS_BEFORE_LOCKOUT - 1));
  });

  test("a valid TOTP code resets prior failures and valid password reauth does not wipe prior TOTP failures", async () => {
    const h = createHarness({ hasPassword: true });
    const { secret } = await enrollAndEnable(h);

    // 3 wrong TOTP attempts
    for (let i = 0; i < 3; i++) {
      const challenge = await h.service.createChallenge({
        userId: "user-1",
        action: "disable_2fa",
        deviceKeyThumbprint: "account",
        headers: new Headers(),
        password: "right-password",
      });
      await expect(
        h.service.confirmChallenge({
          userId: "user-1",
          action: "disable_2fa",
          challengeId: challenge.challengeId,
          code: "000000",
        }),
      ).rejects.toMatchObject({ code: "invalid_code" });
    }

    // Valid password reauth in createChallenge must preserve the 3 prior TOTP failures.
    const nextChallenge = await h.service.createChallenge({
      userId: "user-1",
      action: "disable_2fa",
      deviceKeyThumbprint: "account",
      headers: new Headers(),
      password: "right-password",
    });
    expect(h.lockoutStore.rows.get("user-1")?.failedAttempts).toBe(3);

    // A valid TOTP code resets the counter back to 0.
    h.clock.now += 30_000;
    const validCode = await codeAt(secret, h.clock.now);
    await expect(
      h.service.confirmChallenge({
        userId: "user-1",
        action: "disable_2fa",
        challengeId: nextChallenge.challengeId,
        code: validCode,
      }),
    ).resolves.toMatchObject({ attestation: { action: "disable_2fa" } });

    expect(h.lockoutStore.rows.get("user-1")).toBeUndefined();

    // Replaying a code that was already spent is not a new guess: the reservation is refunded.
    const replayChallenge = await h.service.createChallenge({
      userId: "user-1",
      action: "disable_2fa",
      deviceKeyThumbprint: "account",
      headers: new Headers(),
      password: "right-password",
    });
    await expect(
      h.service.confirmChallenge({
        userId: "user-1",
        action: "disable_2fa",
        challengeId: replayChallenge.challengeId,
        code: validCode,
      }),
    ).rejects.toMatchObject({ code: "code_replayed" });
    expect(h.lockoutStore.rows.get("user-1")).toBeUndefined();
  });
});

const configuredDatabase = process.env.TEST_DATABASE_URL?.trim();
const dbTest = configuredDatabase ? describe : describe.skip;

dbTest("2FA burst race (#772) against Postgres", () => {
  const database = createDatabase(testDatabaseUrlFrom(process.env), {
    max: 2,
  });
  const store = createPostgresTwoFactorLockoutStore(database);
  const userId = `772-burst-${randomUUID()}`;

  beforeAll(async () => {
    await database.insert(users).values({
      id: userId,
      email: `${userId}@example.com`,
    });
  });

  afterAll(async () => {
    await database.delete(users).where(eq(users.id, userId));
    await database.$client.close();
  });

  test("20 parallel reservations allow exactly the budget and block the rest", async () => {
    const now = new Date("2026-12-07T15:00:00Z");
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        store.reserveAttempt({
          userId,
          ipAddress: `203.0.113.${index + 1}`,
          now,
        }),
      ),
    );
    expect(results.filter((result) => result.allowed)).toHaveLength(
      ATTEMPTS_BEFORE_LOCKOUT,
    );
    expect(results.filter((result) => !result.allowed)).toHaveLength(
      20 - ATTEMPTS_BEFORE_LOCKOUT,
    );
    const row = await store.get(userId);
    expect(row?.failedAttempts).toBe(ATTEMPTS_BEFORE_LOCKOUT);
    expect(row?.distinctIps).toHaveLength(ATTEMPTS_BEFORE_LOCKOUT);
    expect(row?.lockedUntil?.getTime()).toBeGreaterThan(now.getTime());
    await store.clear(userId);
  }, 30_000);

  test("a transaction that fails never keeps a pool connection", async () => {
    const missing = `772-missing-${randomUUID()}`;
    const failed = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        store.reserveAttempt({ userId: missing, now: new Date() }),
      ),
    );
    expect(failed.every((result) => result.status === "rejected")).toBe(true);

    // The pool has two connections. If any failed transaction leaked one, these hang.
    const now = new Date("2026-12-07T15:00:00Z");
    const recovered = await Promise.all(
      Array.from({ length: 3 }, (_, index) =>
        store.reserveAttempt({
          userId,
          ipAddress: `198.51.100.${index + 1}`,
          now,
        }),
      ),
    );
    expect(recovered.every((result) => result.allowed)).toBe(true);
    await store.clear(userId);
  }, 30_000);

  test("a refund undoes the reservation that created the lock, not prior TOTP failures", async () => {
    const now = new Date("2026-12-07T15:00:00Z");
    for (let index = 0; index < ATTEMPTS_BEFORE_LOCKOUT - 1; index += 1)
      await store.recordFailure({
        userId,
        ipAddress: `203.0.113.${index + 1}`,
        now,
      });
    expect((await store.get(userId))?.failedAttempts).toBe(
      ATTEMPTS_BEFORE_LOCKOUT - 1,
    );

    const reservation = await store.reserveAttempt({
      userId,
      ipAddress: "198.51.100.10",
      now,
    });
    expect(reservation.allowed).toBe(true);
    expect(reservation.row.failedAttempts).toBe(ATTEMPTS_BEFORE_LOCKOUT);
    const createdLock =
      reservation.row.lockedUntil !== null &&
      reservation.row.lockedUntil.getTime() > now.getTime();
    expect(createdLock).toBe(true);

    await store.releaseAttempt({
      userId,
      now,
      createdLock,
      expectedFailedAttempts: reservation.row.failedAttempts,
    });
    const afterValid = await store.get(userId);
    expect(afterValid?.failedAttempts).toBe(ATTEMPTS_BEFORE_LOCKOUT - 1);
    expect(afterValid?.lockedUntil).toBeNull();

    // The prior TOTP failures survive, so the next wrong code locks again.
    const nextWrong = await store.reserveAttempt({
      userId,
      ipAddress: "203.0.113.99",
      now,
    });
    expect(nextWrong.row.failedAttempts).toBe(ATTEMPTS_BEFORE_LOCKOUT);
    expect(nextWrong.row.lockedUntil?.getTime()).toBeGreaterThan(now.getTime());
    await store.clear(userId);
  }, 30_000);
});
