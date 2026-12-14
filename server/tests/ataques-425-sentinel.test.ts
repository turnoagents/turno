/**
 * Ataques de aceitação do #425 etapa 2 — re-enroll do 2FA com assinatura de presença local.
 *
 * Roda contra o serviço real (`createTwoFactorService`) com o store em memória do teste do Nexus e
 * uma chave P-256 de software como `LocalPresenceVerifier`. Cada teste diz o que DEVE ser recusado;
 * quando o servidor aceita, o teste falha e o caso vira achado no relatório.
 */

import { describe, expect, test } from "bun:test";
import {
  createHash,
  generateKeyPairSync,
  randomUUID,
  sign as signPayload,
  verify as verifySignature,
} from "node:crypto";
import type { LocalPresenceVerifier } from "../src/two-factor/presence";
import { localPresencePayload } from "../src/two-factor/presence";
import { createTwoFactorService } from "../src/two-factor/service";
import type {
  ActionChallengeRecord,
  TwoFactorStore,
} from "../src/two-factor/store";
import { hashRecoveryCode, totpFor } from "../src/two-factor/totp";

const KEY = "two-factor-test-key-0123456789";
const NOW = Date.parse("2026-11-27T12:00:00Z");
const USER = "account-1";
const EMAIL = "person@example.com";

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

type SoftwareKey = {
  publicKey: import("node:crypto").KeyObject;
  privateKey: import("node:crypto").KeyObject;
  thumbprint: string;
};

function softwareKey(): SoftwareKey {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  return {
    publicKey,
    privateKey,
    thumbprint: createHash("sha256")
      .update(publicKey.export({ type: "spki", format: "der" }))
      .digest("base64url"),
  };
}

/** Um verificador que confia nas chaves dadas, por thumbprint. */
function verifierFor(keys: SoftwareKey[]): LocalPresenceVerifier {
  const byThumbprint = new Map(keys.map((key) => [key.thumbprint, key]));
  return {
    verify: async ({ payload, signature, publicKeyThumbprint }) => {
      const key = byThumbprint.get(publicKeyThumbprint);
      if (!key) return false;
      return verifySignature(
        "sha256",
        Buffer.from(payload),
        key.publicKey,
        Buffer.from(signature, "base64url"),
      );
    },
  };
}

function signWith(key: SoftwareKey, payload: string): string {
  return signPayload("sha256", Buffer.from(payload), key.privateKey).toString(
    "base64url",
  );
}

function setup(verifier?: LocalPresenceVerifier) {
  const clock = { now: NOW };
  const store = memoryStore();
  const service = createTwoFactorService({
    store,
    key: KEY,
    issuer: "Turno",
    now: () => clock.now,
    reauth: {
      hasPassword: async () => true,
      verifyPassword: async ({ password }) => password === "right-password",
    },
    ...(verifier ? { localPresence: verifier } : {}),
  });
  return { clock, store, service };
}

async function enabled(h: ReturnType<typeof setup>) {
  const enrollment = await h.service.enroll({
    userId: USER,
    email: EMAIL,
    headers: new Headers(),
    password: "right-password",
  });
  const code = await totpFor(enrollment.secret).hotp(
    Math.floor(h.clock.now / 1000 / 30),
  );
  const verified = await h.service.verifyEnrollment({
    userId: USER,
    email: EMAIL,
    code,
  });
  return { secret: enrollment.secret, codes: verified.recoveryCodes };
}

function input(challengeId: string, recoveryCode: string, signature: string) {
  return {
    userId: USER,
    email: EMAIL,
    recoveryCode,
    challengeId,
    signature,
    publicKeyThumbprint: "",
  };
}

describe("#425 etapa 2 — ataques ao re-enroll", () => {
  test("recovery code sozinho, sem assinatura, não reinscreve", async () => {
    const key = softwareKey();
    const h = setup(verifierFor([key]));
    const { codes } = await enabled(h);
    const code = codes[0] as string;
    const challenge = await h.service.createReEnrollChallenge({
      headers: new Headers(),
      password: "right-password",
      userId: USER,
      recoveryCode: code,
      publicKeyThumbprint: key.thumbprint,
    });

    await expect(
      h.service.reEnroll({
        ...input(challenge.challengeId, code, ""),
        publicKeyThumbprint: key.thumbprint,
      }),
    ).rejects.toMatchObject({ code: "local_confirmation_invalid" });

    // A falha não gastou o código nem o challenge: a assinatura certa ainda passa.
    expect(
      await h.store.hasUnusedRecoveryCode(USER, hashRecoveryCode(code)),
    ).toBe(true);
    expect(
      (await h.store.challenge(USER, challenge.challengeId))?.consumedAt,
    ).toBe(null);
    const ok = await h.service.reEnroll({
      ...input(challenge.challengeId, code, signWith(key, challenge.payload)),
      publicKeyThumbprint: key.thumbprint,
    });
    expect(ok.secret.length).toBeGreaterThan(10);
  });

  test("assinatura de outra chave (não confiada) é recusada", async () => {
    const a = softwareKey();
    const b = softwareKey();
    const h = setup(verifierFor([a]));
    const { codes } = await enabled(h);
    const code = codes[1] as string;
    const challenge = await h.service.createReEnrollChallenge({
      headers: new Headers(),
      password: "right-password",
      userId: USER,
      recoveryCode: code,
      publicKeyThumbprint: a.thumbprint,
    });

    await expect(
      h.service.reEnroll({
        ...input(challenge.challengeId, code, signWith(b, challenge.payload)),
        publicKeyThumbprint: b.thumbprint,
      }),
    ).rejects.toMatchObject({ code: "local_confirmation_invalid" });

    expect(
      await h.store.hasUnusedRecoveryCode(USER, hashRecoveryCode(code)),
    ).toBe(true);
    expect(
      (await h.store.challenge(USER, challenge.challengeId))?.consumedAt,
    ).toBe(null);
  });

  test("assinatura de outra ação, outra conta e outro challenge é recusada", async () => {
    const key = softwareKey();
    const h = setup(verifierFor([key]));
    const { codes } = await enabled(h);
    const code = codes[2] as string;
    const codeHash = hashRecoveryCode(code);
    const challenge = await h.service.createReEnrollChallenge({
      headers: new Headers(),
      password: "right-password",
      userId: USER,
      recoveryCode: code,
      publicKeyThumbprint: key.thumbprint,
    });
    const other = await h.service.createReEnrollChallenge({
      headers: new Headers(),
      password: "right-password",
      userId: USER,
      recoveryCode: code,
      publicKeyThumbprint: key.thumbprint,
    });

    const otherAction = localPresencePayload({
      accountId: USER,
      action: "re_enroll",
      challengeId: challenge.challengeId,
      nonce: challenge.nonce,
      recoveryCodeHash: codeHash,
    }).replace("|re_enroll|", "|enable_remote|");
    await expect(
      h.service.reEnroll({
        ...input(challenge.challengeId, code, signWith(key, otherAction)),
        publicKeyThumbprint: key.thumbprint,
      }),
    ).rejects.toMatchObject({ code: "local_confirmation_invalid" });

    const otherAccount = challenge.payload.replace(`|${USER}|`, "|account-2|");
    await expect(
      h.service.reEnroll({
        ...input(challenge.challengeId, code, signWith(key, otherAccount)),
        publicKeyThumbprint: key.thumbprint,
      }),
    ).rejects.toMatchObject({ code: "local_confirmation_invalid" });

    // A assinatura do challenge 1 não vale para o challenge 2.
    await expect(
      h.service.reEnroll({
        ...input(other.challengeId, code, signWith(key, challenge.payload)),
        publicKeyThumbprint: key.thumbprint,
      }),
    ).rejects.toMatchObject({ code: "local_confirmation_invalid" });

    // Nenhuma falha gastou o código ou o challenge; o challenge 2 ainda fecha.
    expect(await h.store.hasUnusedRecoveryCode(USER, codeHash)).toBe(true);
    expect((await h.store.challenge(USER, other.challengeId))?.consumedAt).toBe(
      null,
    );
    const ok = await h.service.reEnroll({
      ...input(other.challengeId, code, signWith(key, other.payload)),
      publicKeyThumbprint: key.thumbprint,
    });
    expect(ok.secret.length).toBeGreaterThan(10);
  });

  test("challenge vencido (>2 min) é recusado e não gasta o código", async () => {
    const key = softwareKey();
    const h = setup(verifierFor([key]));
    const { codes } = await enabled(h);
    const code = codes[3] as string;
    const challenge = await h.service.createReEnrollChallenge({
      headers: new Headers(),
      password: "right-password",
      userId: USER,
      recoveryCode: code,
      publicKeyThumbprint: key.thumbprint,
    });
    h.clock.now += 2 * 60 * 1000 + 1_000;

    await expect(
      h.service.reEnroll({
        ...input(challenge.challengeId, code, signWith(key, challenge.payload)),
        publicKeyThumbprint: key.thumbprint,
      }),
    ).rejects.toMatchObject({ code: "challenge_expired" });

    expect(
      await h.store.hasUnusedRecoveryCode(USER, hashRecoveryCode(code)),
    ).toBe(true);
    expect(
      (await h.store.challenge(USER, challenge.challengeId))?.consumedAt,
    ).toBe(null);
  });

  test("código de recuperação já gasto é recusado sem consumir o challenge", async () => {
    const key = softwareKey();
    const h = setup(verifierFor([key]));
    const { codes } = await enabled(h);
    const code = codes[4] as string;
    const codeHash = hashRecoveryCode(code);
    const challenge = await h.service.createReEnrollChallenge({
      headers: new Headers(),
      password: "right-password",
      userId: USER,
      recoveryCode: code,
      publicKeyThumbprint: key.thumbprint,
    });
    // Simula outro fluxo que gastou o código entre o challenge e a assinatura.
    await h.store.useRecoveryCode({
      userId: USER,
      codeHash,
      now: new Date(h.clock.now),
    });

    await expect(
      h.service.reEnroll({
        ...input(challenge.challengeId, code, signWith(key, challenge.payload)),
        publicKeyThumbprint: key.thumbprint,
      }),
    ).rejects.toMatchObject({ code: "invalid_code" });

    // A falha não pode ter consumido o challenge (o código já estava gasto).
    expect(
      (await h.store.challenge(USER, challenge.challengeId))?.consumedAt,
    ).toBe(null);
  });

  test("replay do mesmo challenge depois do sucesso é recusado", async () => {
    const key = softwareKey();
    const h = setup(verifierFor([key]));
    const { codes } = await enabled(h);
    const code = codes[5] as string;
    const challenge = await h.service.createReEnrollChallenge({
      headers: new Headers(),
      password: "right-password",
      userId: USER,
      recoveryCode: code,
      publicKeyThumbprint: key.thumbprint,
    });
    await h.service.reEnroll({
      ...input(challenge.challengeId, code, signWith(key, challenge.payload)),
      publicKeyThumbprint: key.thumbprint,
    });
    // O sucesso consumiu o challenge: o replay não pode reencontrá-lo.
    expect(
      (await h.store.challenge(USER, challenge.challengeId))?.consumedAt,
    ).not.toBe(null);

    await expect(
      h.service.reEnroll({
        ...input(challenge.challengeId, code, signWith(key, challenge.payload)),
        publicKeyThumbprint: key.thumbprint,
      }),
    ).rejects.toMatchObject({ code: expect.any(String) });
  });

  test("sem verificador (produção) o challenge é 503 e não cria linha", async () => {
    const without = setup();
    const { codes } = await enabled(without);
    await expect(
      without.service.createReEnrollChallenge({
        headers: new Headers(),
        password: "right-password",
        userId: USER,
        recoveryCode: codes[6] as string,
      }),
    ).rejects.toMatchObject({ code: "local_confirmation_required" });
  });

  test("challenge criado com verificador não é consumido se o verificador sumiu", async () => {
    const key = softwareKey();
    const withVerifier = setup(verifierFor([key]));
    const { codes } = await enabled(withVerifier);
    const code = codes[7] as string;
    const challenge = await withVerifier.service.createReEnrollChallenge({
      headers: new Headers(),
      password: "right-password",
      userId: USER,
      recoveryCode: code,
      publicKeyThumbprint: key.thumbprint,
    });

    const without = createTwoFactorService({
      store: withVerifier.store,
      key: KEY,
      issuer: "Turno",
      now: () => withVerifier.clock.now,
      reauth: {
        hasPassword: async () => true,
        verifyPassword: async () => true,
      },
    });
    await expect(
      without.reEnroll({
        ...input(challenge.challengeId, code, signWith(key, challenge.payload)),
        publicKeyThumbprint: key.thumbprint,
      }),
    ).rejects.toMatchObject({ code: "local_confirmation_required" });

    expect(
      (await withVerifier.store.challenge(USER, challenge.challengeId))
        ?.consumedAt,
    ).toBeNull();
    expect(
      await withVerifier.store.hasUnusedRecoveryCode(
        USER,
        hashRecoveryCode(code),
      ),
    ).toBe(true);
  });

  test("o challenge deve estar preso à chave que o abriu", async () => {
    const a = softwareKey();
    const b = softwareKey();
    // As duas chaves são confiadas para a mesma conta: o servidor ainda tem de exigir a do challenge.
    const h = setup(verifierFor([a, b]));
    const { codes } = await enabled(h);
    const code = codes[8] as string;
    const challenge = await h.service.createReEnrollChallenge({
      headers: new Headers(),
      password: "right-password",
      userId: USER,
      recoveryCode: code,
      publicKeyThumbprint: a.thumbprint,
    });

    // Assinatura de B, com o thumbprint de B, num challenge aberto com A.
    await expect(
      h.service.reEnroll({
        ...input(challenge.challengeId, code, signWith(b, challenge.payload)),
        publicKeyThumbprint: b.thumbprint,
      }),
    ).rejects.toMatchObject({ code: "local_confirmation_invalid" });
  });
});
