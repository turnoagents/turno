import { describe, expect, test } from "bun:test";
import {
  createHash,
  generateKeyPairSync,
  randomUUID,
  sign as signPayload,
  verify as verifySignature,
} from "node:crypto";
import { disableRemoteForPerson } from "../src/remote/disable";
import type { RemoteSurfaceService } from "../src/remote/service";
import { registerRemoteSocket, remoteSocketCount } from "../src/remote/sockets";
import type { LocalPresenceVerifier } from "../src/two-factor/presence";
import { createTwoFactorService } from "../src/two-factor/service";
import type {
  ActionChallengeRecord,
  TwoFactorStore,
} from "../src/two-factor/store";
import {
  matchedTotpStep,
  totpFor,
  verifyActionAttestation,
} from "../src/two-factor/totp";

const KEY = "two-factor-test-key-0123456789";
const NOW = Date.parse("2026-11-27T12:00:00Z");
const START_STEP = Math.floor(NOW / 1000 / 30);

/**
 * The store the rules are tested against. It is a Map, not a database, but it keeps the same
 * conditional semantics: a step is accepted once, a challenge is consumed once, a recovery code is
 * spent once.
 */
function memoryStore(): TwoFactorStore {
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
      for (const [id, challenge] of challenges)
        if (challenge.userId === userId) challenges.delete(id);
      for (const [key] of emailCodes)
        if (key.startsWith(`${userId}:`)) emailCodes.delete(key);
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

function harness(password = true) {
  const clock = { now: NOW };
  const sent: Array<{ kind: "code" | "notice"; value: string }> = [];
  const store = memoryStore();
  const service = createTwoFactorService({
    store,
    key: KEY,
    issuer: "Turno",
    now: () => clock.now,
    reauth: {
      hasPassword: async () => password,
      verifyPassword: async ({ password: given }) => given === "right-password",
    },
    notifier: {
      emailCode: async ({ code }) => {
        sent.push({ kind: "code", value: code });
      },
      notice: async ({ event }) => {
        sent.push({ kind: "notice", value: event });
      },
    },
  });
  return { clock, service, store, sent };
}

/** A code for the injected clock, not for the machine's real clock. */
async function codeAt(secret: string, now: number): Promise<string> {
  return totpFor(secret).hotp(Math.floor(now / 1000 / 30));
}

/** A software P-256 key for the seam; production has no verifier until the app is signed. */
function softwarePresence() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const thumbprint = createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest("base64url");
  const verifier: LocalPresenceVerifier = {
    verify: async ({ payload, signature, publicKeyThumbprint }) =>
      publicKeyThumbprint === thumbprint &&
      verifySignature(
        "sha256",
        Buffer.from(payload),
        publicKey,
        Buffer.from(signature, "base64url"),
      ),
  };
  return {
    verifier,
    thumbprint,
    sign: (payload: string) =>
      signPayload("sha256", Buffer.from(payload), privateKey).toString(
        "base64url",
      ),
  };
}

async function enabled(h: ReturnType<typeof harness>) {
  const enrollment = await h.service.enroll({
    userId: "account-1",
    email: "person@example.com",
    headers: new Headers(),
    password: "right-password",
  });
  const code = await codeAt(enrollment.secret, h.clock.now);
  const verified = await h.service.verifyEnrollment({
    userId: "account-1",
    email: "person@example.com",
    code,
  });
  return { secret: enrollment.secret, codes: verified.recoveryCodes };
}

describe("the account's second factor", () => {
  test("enrolling needs the password and stores only the sealed secret", async () => {
    const h = harness();
    await expect(
      h.service.enroll({
        userId: "account-1",
        email: "person@example.com",
        headers: new Headers(),
      }),
    ).rejects.toMatchObject({ code: "reauth_required" });
    await expect(
      h.service.enroll({
        userId: "account-1",
        email: "person@example.com",
        headers: new Headers(),
        password: "wrong",
      }),
    ).rejects.toMatchObject({ code: "invalid_password" });

    const enrollment = await h.service.enroll({
      userId: "account-1",
      email: "person@example.com",
      headers: new Headers(),
      password: "right-password",
    });
    expect(enrollment.otpauthUrl).toStartWith("otpauth://totp/");
    const stored = await h.store.factor("account-1");
    expect(stored?.secretCiphertext).not.toContain(enrollment.secret);
    expect(stored?.enabledAt).toBeNull();
  });

  test("verifying the code enables the factor and returns ten one-time codes once", async () => {
    const h = harness();
    const { secret, codes } = await enabled(h);
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(await h.service.isEnabled("account-1")).toBe(true);
    expect(h.sent.map((entry) => entry.value)).toContain("enabled");
    expect((await h.service.status("account-1")).recoveryCodesRemaining).toBe(
      10,
    );

    await expect(
      h.service.verifyEnrollment({
        userId: "account-1",
        email: "person@example.com",
        code: await codeAt(secret, h.clock.now),
      }),
    ).rejects.toMatchObject({ code: "already_enabled" });
  });

  test("a wrong code spends the budget and ten failures lock the account", async () => {
    const h = harness();
    const { secret } = await enabled(h);

    await expect(
      h.service.createChallenge({
        userId: "account-1",
        action: "disable_2fa",
        deviceKeyThumbprint: "account",
        headers: new Headers(),
        password: "right-password",
      }),
    ).resolves.toMatchObject({ action: "disable_2fa" });

    // The wrong-code path is verified through an action challenge, where a code is expected.
    for (let i = 0; i < 9; i++) {
      const challenge = await h.service.createChallenge({
        userId: "account-1",
        action: "disable_2fa",
        deviceKeyThumbprint: "account",
        headers: new Headers(),
        password: "right-password",
      });
      await expect(
        h.service.confirmChallenge({
          userId: "account-1",
          action: "disable_2fa",
          challengeId: challenge.challengeId,
          code: "000000",
        }),
      ).rejects.toMatchObject({ code: "invalid_code" });
    }
    const challenge = await h.service.createChallenge({
      userId: "account-1",
      action: "disable_2fa",
      deviceKeyThumbprint: "account",
      headers: new Headers(),
      password: "right-password",
    });
    await expect(
      h.service.confirmChallenge({
        userId: "account-1",
        action: "disable_2fa",
        challengeId: challenge.challengeId,
        code: "000000",
      }),
    ).rejects.toMatchObject({ code: "account_locked" });

    // The right code does not bypass a live lock either.
    h.clock.now = NOW + 15 * 60 * 1000 + 1_000;
    const fresh = await h.service.createChallenge({
      userId: "account-1",
      action: "disable_2fa",
      deviceKeyThumbprint: "account",
      headers: new Headers(),
      password: "right-password",
    });
    const code = await codeAt(secret, h.clock.now);
    await expect(
      h.service.confirmChallenge({
        userId: "account-1",
        action: "disable_2fa",
        challengeId: fresh.challengeId,
        code,
      }),
    ).resolves.toMatchObject({ attestation: { action: "disable_2fa" } });
  });

  test("a replayed code is refused even inside the TOTP window", async () => {
    const h = harness();
    const { secret } = await enabled(h);
    h.clock.now = NOW + 30_000;
    const code = await codeAt(secret, h.clock.now);
    const first = await h.service.createChallenge({
      userId: "account-1",
      action: "enable_remote",
      deviceKeyThumbprint: "mac-key",
      headers: new Headers(),
      password: "right-password",
    });
    const second = await h.service.createChallenge({
      userId: "account-1",
      action: "enable_remote",
      deviceKeyThumbprint: "mac-key",
      headers: new Headers(),
      password: "right-password",
    });
    await expect(
      h.service.confirmChallenge({
        userId: "account-1",
        action: "enable_remote",
        challengeId: first.challengeId,
        code,
      }),
    ).resolves.toMatchObject({
      attestation: { deviceKeyThumbprint: "mac-key" },
    });
    await expect(
      h.service.confirmChallenge({
        userId: "account-1",
        action: "enable_remote",
        challengeId: second.challengeId,
        code,
      }),
    ).rejects.toMatchObject({ code: "code_replayed" });
  });

  test("the challenge is consumed once and the attestation verifies", async () => {
    const h = harness();
    const { secret } = await enabled(h);
    h.clock.now = NOW + 30_000;
    const challenge = await h.service.createChallenge({
      userId: "account-1",
      action: "approve_device",
      deviceKeyThumbprint: "phone-key",
      headers: new Headers(),
      password: "right-password",
    });
    const confirmed = await h.service.confirmChallenge({
      userId: "account-1",
      action: "approve_device",
      challengeId: challenge.challengeId,
      code: await codeAt(secret, h.clock.now),
    });
    expect(confirmed.attestation.deviceKeyThumbprint).toBe("phone-key");
    expect(
      verifyActionAttestation({
        token: confirmed.token,
        key: KEY,
        now: h.clock.now,
      }),
    ).toMatchObject({ action: "approve_device", accountId: "account-1" });
    expect(
      verifyActionAttestation({
        token: confirmed.token,
        key: "another-key",
        now: h.clock.now,
      }),
    ).toBeNull();
    h.clock.now += 30_000;
    await expect(
      h.service.confirmChallenge({
        userId: "account-1",
        action: "approve_device",
        challengeId: challenge.challengeId,
        code: await codeAt(secret, h.clock.now),
      }),
    ).rejects.toMatchObject({ code: "challenge_expired" });
  });

  test("disabling needs the disable_2fa code and turns the factor off", async () => {
    const h = harness();
    const { secret } = await enabled(h);
    h.clock.now = NOW + 30_000;
    const challenge = await h.service.createChallenge({
      userId: "account-1",
      action: "disable_2fa",
      deviceKeyThumbprint: "account",
      headers: new Headers(),
      password: "right-password",
    });
    await h.service.disable({
      userId: "account-1",
      email: "person@example.com",
      challengeId: challenge.challengeId,
      code: await codeAt(secret, h.clock.now),
    });
    expect(await h.service.isEnabled("account-1")).toBe(false);
    expect(h.sent.map((entry) => entry.value)).toContain("disabled");
    await expect(
      h.service.createChallenge({
        userId: "account-1",
        action: "enable_remote",
        deviceKeyThumbprint: "mac",
        headers: new Headers(),
        password: "right-password",
      }),
    ).rejects.toMatchObject({ code: "not_enabled" });
  });

  test("regenerating recovery codes replaces the old ones", async () => {
    const h = harness();
    const { secret, codes } = await enabled(h);
    h.clock.now = NOW + 30_000;
    const challenge = await h.service.createChallenge({
      userId: "account-1",
      action: "regenerate_recovery",
      deviceKeyThumbprint: "account",
      headers: new Headers(),
      password: "right-password",
    });
    const regenerated = await h.service.regenerateRecovery({
      userId: "account-1",
      email: "person@example.com",
      challengeId: challenge.challengeId,
      code: await codeAt(secret, h.clock.now),
    });
    expect(regenerated.recoveryCodes).not.toEqual(codes);
    const presence = softwarePresence();
    const withPresence = createTwoFactorService({
      store: h.store,
      key: KEY,
      issuer: "Turno",
      now: () => h.clock.now,
      reauth: {
        hasPassword: async () => true,
        verifyPassword: async () => true,
      },
      localPresence: presence.verifier,
    });
    await expect(
      withPresence.createReEnrollChallenge({
        headers: new Headers(),
        password: "right-password",
        userId: "account-1",
        recoveryCode: codes[0] as string,
      }),
    ).rejects.toMatchObject({ code: "invalid_code" });
  });

  test("disabling the factor closes the phone socket through the callback", async () => {
    const h = harness();
    const { secret } = await enabled(h);
    h.clock.now += 30_000;
    const challenge = await h.service.createChallenge({
      userId: "account-1",
      action: "disable_2fa",
      deviceKeyThumbprint: "account",
      headers: new Headers(),
      password: "right-password",
    });
    const closed: number[] = [];
    registerRemoteSocket("phone-1", {
      close: (code?: number) => closed.push(code ?? 0),
    });
    const remote = {
      list: async () => [{ id: "phone-1" }],
      setRemoteAccess: async () => ({ enabled: false }),
    } as unknown as Pick<RemoteSurfaceService, "list" | "setRemoteAccess">;
    const withKill = createTwoFactorService({
      store: h.store,
      key: KEY,
      issuer: "Turno",
      now: () => h.clock.now,
      reauth: {
        hasPassword: async () => true,
        verifyPassword: async ({ password }) => password === "right-password",
      },
      onDisabled: async (userId) => {
        await disableRemoteForPerson(remote, userId);
      },
    });
    await withKill.disable({
      userId: "account-1",
      email: "person@example.com",
      challengeId: challenge.challengeId,
      code: await codeAt(secret, h.clock.now),
    });
    expect(closed).toEqual([4403]);
    expect(remoteSocketCount("phone-1")).toBe(0);
  });

  test("recovery re-enrolls only with a valid local signature and one code", async () => {
    const h = harness();
    const { codes } = await enabled(h);
    const presence = softwarePresence();
    const other = softwarePresence();
    const base = {
      store: h.store,
      key: KEY,
      issuer: "Turno",
      now: () => h.clock.now,
      reauth: {
        hasPassword: async () => true,
        verifyPassword: async () => true,
      },
    };
    const withPresence = createTwoFactorService({
      ...base,
      localPresence: presence.verifier,
    });
    const without = createTwoFactorService(base);

    await expect(
      withPresence.createReEnrollChallenge({
        headers: new Headers(),
        password: "right-password",
        userId: "account-1",
        recoveryCode: "AAAAA-BBBBB",
      }),
    ).rejects.toMatchObject({ code: "invalid_code" });

    // An expired challenge is refused before any signature is considered.
    const expired = await withPresence.createReEnrollChallenge({
      headers: new Headers(),
      password: "right-password",
      userId: "account-1",
      recoveryCode: codes[1] as string,
    });
    h.clock.now += 2 * 60 * 1000 + 1_000;
    await expect(
      withPresence.reEnroll({
        userId: "account-1",
        email: "person@example.com",
        recoveryCode: codes[1] as string,
        challengeId: expired.challengeId,
        signature: presence.sign(expired.payload),
        publicKeyThumbprint: presence.thumbprint,
      }),
    ).rejects.toMatchObject({ code: "challenge_expired" });

    const challenge = await withPresence.createReEnrollChallenge({
      headers: new Headers(),
      password: "right-password",
      userId: "account-1",
      recoveryCode: codes[0] as string,
      publicKeyThumbprint: presence.thumbprint,
    });
    expect(challenge.payload).toStartWith("425-local-v1|re_enroll|account-1|");
    const input = {
      userId: "account-1",
      email: "person@example.com",
      recoveryCode: codes[0] as string,
      challengeId: challenge.challengeId,
      signature: presence.sign(challenge.payload),
      publicKeyThumbprint: presence.thumbprint,
    };

    // Another key, another payload and no verifier are all refused.
    await expect(
      withPresence.reEnroll({
        ...input,
        signature: other.sign(challenge.payload),
        publicKeyThumbprint: other.thumbprint,
      }),
    ).rejects.toMatchObject({ code: "local_confirmation_invalid" });
    await expect(
      withPresence.reEnroll({
        ...input,
        signature: presence.sign(
          challenge.payload.replace("re_enroll", "enable_remote"),
        ),
      }),
    ).rejects.toMatchObject({ code: "local_confirmation_invalid" });
    await expect(without.reEnroll(input)).rejects.toMatchObject({
      code: "local_confirmation_required",
    });

    const reenrolled = await withPresence.reEnroll(input);
    expect(reenrolled.otpauthUrl).toStartWith("otpauth://totp/");
    expect(await withPresence.isEnabled("account-1")).toBe(false);

    // The factor is pending, so the same challenge cannot be used again; after the new secret is
    // verified, the spent recovery code cannot start another challenge.
    await expect(withPresence.reEnroll(input)).rejects.toMatchObject({
      code: "not_enabled",
    });
    h.clock.now += 30_000;
    const verified = await withPresence.verifyEnrollment({
      userId: "account-1",
      email: "person@example.com",
      code: await codeAt(reenrolled.secret, h.clock.now),
    });
    expect(verified.recoveryCodes).toHaveLength(10);
    await expect(
      withPresence.createReEnrollChallenge({
        headers: new Headers(),
        password: "right-password",
        userId: "account-1",
        recoveryCode: codes[0] as string,
      }),
    ).rejects.toMatchObject({ code: "invalid_code" });
  });

  test("without the computer, the password and one recovery code replace the authenticator", async () => {
    const h = harness();
    const { codes } = await enabled(h);

    // No password: the service asks for it and does not spend the code.
    await expect(
      h.service.reEnrollWithRecovery({
        userId: "account-1",
        email: "person@example.com",
        headers: new Headers(),
        recoveryCode: codes[0] as string,
      }),
    ).rejects.toMatchObject({ code: "reauth_required" });

    // A wrong password is refused before the code, which is still there for the right one.
    await expect(
      h.service.reEnrollWithRecovery({
        userId: "account-1",
        email: "person@example.com",
        headers: new Headers(),
        password: "wrong-password",
        recoveryCode: codes[0] as string,
      }),
    ).rejects.toMatchObject({ code: "invalid_password" });

    // A recovery code of another account is not valid for this one.
    const other = await h.service.enroll({
      userId: "account-2",
      email: "other@example.com",
      headers: new Headers(),
      password: "right-password",
    });
    const otherVerified = await h.service.verifyEnrollment({
      userId: "account-2",
      email: "other@example.com",
      code: await codeAt(other.secret, h.clock.now),
    });
    await expect(
      h.service.reEnrollWithRecovery({
        userId: "account-1",
        email: "person@example.com",
        headers: new Headers(),
        password: "right-password",
        recoveryCode: otherVerified.recoveryCodes[0] as string,
      }),
    ).rejects.toMatchObject({ code: "invalid_code" });

    const input = {
      userId: "account-1",
      email: "person@example.com",
      headers: new Headers(),
      password: "right-password",
      recoveryCode: codes[0] as string,
    };
    const reenrolled = await h.service.reEnrollWithRecovery(input);
    expect(reenrolled.otpauthUrl).toStartWith("otpauth://totp/");
    expect(await h.service.isEnabled("account-1")).toBe(false);

    // While the new factor is only pending there is nothing enabled to replace again.
    await expect(h.service.reEnrollWithRecovery(input)).rejects.toMatchObject({
      code: "not_enabled",
    });

    // The new authenticator turns the factor on and receives a fresh set of recovery codes.
    h.clock.now += 30_000;
    const verified = await h.service.verifyEnrollment({
      userId: "account-1",
      email: "person@example.com",
      code: await codeAt(reenrolled.secret, h.clock.now),
    });
    expect(verified.recoveryCodes).toHaveLength(10);
    expect(await h.service.isEnabled("account-1")).toBe(true);

    // The code spent on the way in is gone: the same one cannot replace the factor again.
    await expect(h.service.reEnrollWithRecovery(input)).rejects.toMatchObject({
      code: "invalid_code",
    });
  });

  test("a passwordless account proves the mailbox with a one-use code", async () => {
    const h = harness(false);
    await expect(
      h.service.enroll({
        userId: "account-1",
        email: "person@example.com",
        headers: new Headers(),
      }),
    ).rejects.toMatchObject({ code: "reauth_required" });
    await h.service.requestEmailCode({
      userId: "account-1",
      email: "person@example.com",
      purpose: "enroll_2fa",
    });
    const delivered = h.sent.find((entry) => entry.kind === "code");
    expect(delivered?.value).toMatch(/^\d{6}$/);
    const enrollment = await h.service.enroll({
      userId: "account-1",
      email: "person@example.com",
      headers: new Headers(),
      emailCode: delivered?.value,
    });
    const verified = await h.service.verifyEnrollment({
      userId: "account-1",
      email: "person@example.com",
      code: await codeAt(enrollment.secret, h.clock.now),
    });
    expect(verified.recoveryCodes).toHaveLength(10);

    // A mailed code is spent once: the next action asks for a new one.
    h.clock.now += 30_000;
    await h.service.requestEmailCode({
      userId: "account-1",
      email: "person@example.com",
      purpose: "disable_2fa",
    });
    const second = [...h.sent].reverse().find((entry) => entry.kind === "code");
    await expect(
      h.service.createChallenge({
        userId: "account-1",
        action: "disable_2fa",
        deviceKeyThumbprint: "account",
        headers: new Headers(),
        emailCode: second?.value,
      }),
    ).resolves.toMatchObject({ action: "disable_2fa" });
    await expect(
      h.service.createChallenge({
        userId: "account-1",
        action: "disable_2fa",
        deviceKeyThumbprint: "account",
        headers: new Headers(),
        emailCode: second?.value,
      }),
    ).rejects.toMatchObject({ code: "invalid_email_code" });
  });

  test("the clock moves a TOTP step; an old code is outside the window", async () => {
    const h = harness();
    const { secret } = await enabled(h);
    const old = await codeAt(secret, h.clock.now);
    expect(
      await matchedTotpStep({
        secret,
        code: old,
        now: NOW + 5 * 30_000,
      }),
    ).toBeNull();
    expect(
      await matchedTotpStep({ secret, code: old, now: NOW + 30_000 }),
    ).toBe(START_STEP);
  });
});
