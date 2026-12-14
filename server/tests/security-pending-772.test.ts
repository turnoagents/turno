import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { reconcileDirectoryState } from "../src/auth/scim";
import {
  clientAddressForLimits,
  parseTrustedProxyCidrs,
} from "../src/client-address";
import { ComputerUnavailableError } from "../src/computer/client";
import { createComputerRoutes } from "../src/computer/routes";
import {
  assertCanAddPersonUnderComputerProvider,
  assessSharedComputerProvider,
  capabilitiesComputerState,
  createSharedComputerGate,
  guardComputerGateway,
  SharedComputerMultiPersonError,
} from "../src/computer/shared-provider-guard";
import { createDatabase } from "../src/db/client";
import { revokedAccess, users } from "../src/db/schema";
import { securityNoticeEmail } from "../src/email/templates";
import type { PeopleInvitations } from "../src/people/invitations";
import {
  createInvitationAcceptRoutes,
  createPeopleProvisioningRoutes,
} from "../src/people/provisioning-routes";
import {
  createPeopleStore,
  type PeopleStore,
  type Person,
} from "../src/people/store";
import {
  ATTEMPTS_BEFORE_LOCKOUT,
  BACKOFF_SECONDS_SCHEDULE,
  createPostgresTwoFactorLockoutStore,
  createTwoFactorAccountRateLimiter,
  MAX_DISTINCT_IPS,
} from "../src/two-factor/lockout";
import { createTwoFactorRoutes } from "../src/two-factor/routes";
import { createTwoFactorService } from "../src/two-factor/service";
import type {
  ActionChallengeRecord,
  TwoFactorStore,
} from "../src/two-factor/store";
import { totpFor } from "../src/two-factor/totp";
import { testDatabaseUrlFrom } from "./support/database";
import { createMemoryLockoutStore as memoryLockoutStore } from "./support/memory-lockout-store";

const KEY = "two-factor-security-772-test-key";
const BASE_TIME = Date.parse("2026-12-07T12:00:00Z");

function makePerson(
  id: string,
  email: string,
  revoked = false,
  role: "admin" | "user" = "user",
): Person {
  return {
    id,
    email,
    name: id,
    image: null,
    role,
    providers: ["credential"],
    revoked,
    configuredAdmin: role === "admin",
    lastSignedInAt: new Date(BASE_TIME).toISOString(),
  };
}

function memoryTwoFactorStore(): TwoFactorStore {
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

async function codeAt(secret: string, now: number): Promise<string> {
  return totpFor(secret).hotp(Math.floor(now / 1000 / 30));
}

async function wrongCodeAt(secret: string, now: number): Promise<string> {
  const valid = await codeAt(secret, now);
  return valid === "000000" ? "000001" : "000000";
}

describe("S-01 (#772): COMPUTER_PROVIDER=shared with more than one active person", () => {
  test("allows 0 or 1 active person", async () => {
    await expect(
      assessSharedComputerProvider({
        providerIsolation: "shared",
        envComputerProvider: "shared",
        countActive: async () => 0,
      }),
    ).resolves.toMatchObject({ shared: true, activePeople: 0, blocked: false });

    await expect(
      assessSharedComputerProvider({
        providerIsolation: "shared",
        envComputerProvider: "shared",
        countActive: async () => 1,
      }),
    ).resolves.toMatchObject({ shared: true, activePeople: 1, blocked: false });
  });

  test("does not refuse to boot with 2 active people; blocks and explains instead", async () => {
    const access = await assessSharedComputerProvider({
      providerIsolation: "shared",
      envComputerProvider: "shared",
      countActive: async () => 2,
    });
    expect(access.blocked).toBe(true);
    expect(access.activePeople).toBe(2);
    expect(access.message).toContain("COMPUTER_PROVIDER=shared");
    expect(access.message).toContain("kubernetes");
    expect(capabilitiesComputerState(access)).toEqual({
      shared: true,
      multiPersonBlocked: true,
      message: access.message,
    });

    // A per-bot provider is unrestricted, even with many people.
    await expect(
      assessSharedComputerProvider({
        providerIsolation: "per-bot",
        envComputerProvider: "docker",
        countActive: async () => 2,
      }),
    ).resolves.toMatchObject({ shared: false, blocked: false });
  });

  test("the live gate re-counts and stays blocked after a revoke", async () => {
    let active = 1;
    const gate = createSharedComputerGate({
      shared: () => true,
      countActive: async () => active,
    });
    expect((await gate.refresh()).blocked).toBe(false);
    active = 2;
    expect((await gate.refresh()).blocked).toBe(true);
    expect(await gate.isBlocked()).toBe(true);
    // Revoking the second person does not reopen the computer until a restart.
    active = 1;
    expect((await gate.refresh()).blocked).toBe(true);
    expect(await gate.isBlocked()).toBe(true);
  });

  test("an invitation accepted after boot blocks the gateway on the same process", async () => {
    const active: Person[] = [
      makePerson("admin", "admin@example.com", false, "admin"),
    ];
    const gate = createSharedComputerGate({
      shared: () => true,
      countActive: async () => active.length,
    });
    await gate.refresh();
    expect(await gate.isBlocked()).toBe(false);

    const invitations = {
      peek: async () => ({ email: "second@example.com" }),
      accept: async () => {
        active.push(makePerson("second", "second@example.com"));
        return { email: "second@example.com", passwordAuth: true };
      },
    } as unknown as PeopleInvitations;
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/invitations",
      createInvitationAcceptRoutes({
        invitations,
        onPersonActivated: () => gate.invalidate(),
      }),
    );
    const accepted = await app.request("/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: "invitation",
        name: "Second",
        password: "password-123",
      }),
    });
    expect(accepted.status).toBe(200);
    expect(active).toHaveLength(2);
    expect(await gate.isBlocked()).toBe(true);
    expect(capabilitiesComputerState(gate.current())).toMatchObject({
      multiPersonBlocked: true,
    });
    const gateway = guardComputerGateway(
      { runCommand: async () => ({ ok: true }) },
      { blocked: () => gate.isBlocked() },
    );
    await expect(gateway.runCommand()).rejects.toBeInstanceOf(
      ComputerUnavailableError,
    );

    // The same live gate is what /api/computers reads per request: after the accept, 503.
    const computerRoutes = createComputerRoutes(
      {} as never,
      {} as never,
      async (context, next) => {
        context.set("actor", {
          id: "admin",
          email: "admin@example.com",
          name: "Admin",
          role: "admin",
        });
        await next();
      },
      async () => true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () =>
        (await gate.isBlocked()) ? { message: gate.current().message } : null,
    );
    const refused = await computerRoutes.request("/x/status");
    expect(refused.status).toBe(503);
  });

  test("the computer gateway refuses every action while blocked", async () => {
    const calls: string[] = [];
    const gateway = {
      provider: { name: "shared" },
      tokenFor: () => "computer-token",
      runCommand: async () => {
        calls.push("runCommand");
        return { ok: true };
      },
      screenshot: async () => {
        calls.push("screenshot");
        return { ok: true };
      },
    };
    const blocked = guardComputerGateway(gateway, {
      blocked: () => true,
      blockedCached: () => true,
      message: "blocked for the test",
    });
    await expect(blocked.runCommand()).rejects.toBeInstanceOf(
      ComputerUnavailableError,
    );
    await expect(blocked.screenshot()).rejects.toThrow("blocked for the test");
    expect(() => blocked.tokenFor()).toThrow(ComputerUnavailableError);
    expect(calls).toEqual([]);
    expect(blocked.provider).toEqual({ name: "shared" });

    const open = guardComputerGateway(gateway, {
      blocked: () => false,
      blockedCached: () => false,
    });
    await expect(open.runCommand()).resolves.toEqual({ ok: true });
    expect(open.tokenFor()).toBe("computer-token");
    expect(calls).toEqual(["runCommand"]);
  });

  test("/api/computers authenticates before explaining the block", async () => {
    const routes = createComputerRoutes(
      {} as never,
      {} as never,
      async (context, next) => {
        if (context.req.header("x-anon") === "1")
          return context.json({ error: "Authentication required." }, 401);
        context.set("actor", {
          id: "admin",
          email: "admin@example.com",
          name: "Admin",
          role: "admin",
        });
        await next();
      },
      async () => true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => ({ message: "shared computer blocked" }),
    );
    const anonymous = await routes.request("/x/status", {
      headers: { "x-anon": "1" },
    });
    expect(anonymous.status).toBe(401);
    const signedIn = await routes.request("/x/status");
    expect(signedIn.status).toBe(503);
    const body = (await signedIn.json()) as { code?: string };
    expect(body.code).toBe("shared_computer_multi_person");
  });

  test("creating or inviting a second person is refused with HTTP 409", async () => {
    const activePeople: Person[] = [
      makePerson("admin-1", "admin@example.com", false, "admin"),
    ];
    const fakeStore = {
      list: async () => ({ people: activePeople, nextCursor: null }),
      countActive: async () => activePeople.length,
      find: async (id: string) =>
        activePeople.find((person) => person.id === id) ?? undefined,
    } as unknown as PeopleStore;

    const fakeInvitations = {
      createPerson: async () => ({ id: "user-2" }),
      invite: async () => ({
        id: "inv-1",
        email: "second@example.com",
        role: "user" as const,
        invitedByEmail: "admin@example.com",
        createdAt: new Date(BASE_TIME).toISOString(),
        expiresAt: new Date(BASE_TIME + 86_400_000).toISOString(),
      }),
      resend: async () => ({}),
    } as unknown as PeopleInvitations;

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/admin/people",
      createPeopleProvisioningRoutes(
        {
          invitations: fakeInvitations,
          store: fakeStore,
          passwordAuth: true,
          computerProviderIsolation: "shared",
        },
        async (context, next) => {
          context.set("actor", {
            id: "admin-1",
            email: "admin@example.com",
            name: "Admin",
            role: "admin",
          });
          await next();
        },
      ),
    );

    const createRes = await app.request("/api/admin/people", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "second@example.com",
        name: "Second Person",
        role: "user",
      }),
    });
    expect(createRes.status).toBe(409);
    const createBody = (await createRes.json()) as {
      error?: string;
      message?: string;
    };
    expect(createBody.error).toBe("shared_computer_single_person_only");
    expect(createBody.message).toContain("COMPUTER_PROVIDER=shared");

    const inviteRes = await app.request("/api/admin/people/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "second@example.com", role: "user" }),
    });
    expect(inviteRes.status).toBe(409);
    const inviteBody = (await inviteRes.json()) as { error?: string };
    expect(inviteBody.error).toBe("shared_computer_single_person_only");

    await expect(
      assertCanAddPersonUnderComputerProvider({
        providerIsolation: "shared",
        countActive: () => fakeStore.countActive(),
      }),
    ).rejects.toBeInstanceOf(SharedComputerMultiPersonError);
  });
});

describe("A-01 (#772): persistent 2FA rate limit across IPs", () => {
  test("5 failures from 5 IPs lock the account, audit and notice once, escalate, unlock automatically, and a valid code clears", async () => {
    const clock = { now: BASE_TIME };
    const lockoutStore = memoryLockoutStore();
    const auditEvents: AuditEventInput[] = [];
    const auditStore: AuditStore = {
      insert: async (event) => {
        auditEvents.push(event);
      },
    };
    const notices: Array<{ to: string; event: string }> = [];

    const accountRateLimiter = createTwoFactorAccountRateLimiter({
      store: lockoutStore,
      auditStore,
      now: () => new Date(clock.now),
    });

    const twoFactorStore = memoryTwoFactorStore();
    const service = createTwoFactorService({
      store: twoFactorStore,
      key: KEY,
      issuer: "Turno",
      now: () => clock.now,
      accountRateLimiter,
      reauth: {
        hasPassword: async () => true,
        verifyPassword: async ({ password }) => password === "right-password",
      },
      notifier: {
        emailCode: async () => {},
        notice: async ({ to, event }) => {
          notices.push({ to, event });
        },
      },
    });

    const enrolled = await service.enroll({
      userId: "account-1",
      email: "owner@example.com",
      headers: new Headers(),
      password: "right-password",
    });
    const verified = await service.verifyEnrollment({
      userId: "account-1",
      email: "owner@example.com",
      code: await codeAt(enrolled.secret, clock.now),
      ipAddress: "198.51.100.1",
    });
    expect(verified.recoveryCodes).toHaveLength(10);
    await accountRateLimiter.recordSuccess("account-1");

    const attackerIps = [
      "203.0.113.10",
      "203.0.113.11",
      "203.0.113.12",
      "203.0.113.13",
      "203.0.113.14",
    ];
    for (let index = 0; index < ATTEMPTS_BEFORE_LOCKOUT - 1; index += 1) {
      const challenge = await service.createChallenge({
        userId: "account-1",
        action: "disable_2fa",
        deviceKeyThumbprint: "account",
        headers: new Headers(),
        password: "right-password",
        ipAddress: attackerIps[index],
      });
      await expect(
        service.confirmChallenge({
          userId: "account-1",
          email: "owner@example.com",
          action: "disable_2fa",
          challengeId: challenge.challengeId,
          code: await wrongCodeAt(enrolled.secret, clock.now),
          ipAddress: attackerIps[index],
        }),
      ).rejects.toMatchObject({ code: "invalid_code", status: 401 });
    }
    expect(auditEvents).toHaveLength(0);
    expect(
      notices.filter((note) => note.event === "account_locked"),
    ).toHaveLength(0);

    const fifth = await service.createChallenge({
      userId: "account-1",
      action: "disable_2fa",
      deviceKeyThumbprint: "account",
      headers: new Headers(),
      password: "right-password",
      ipAddress: attackerIps[4],
    });
    await expect(
      service.confirmChallenge({
        userId: "account-1",
        email: "owner@example.com",
        action: "disable_2fa",
        challengeId: fifth.challengeId,
        code: await wrongCodeAt(enrolled.secret, clock.now),
        ipAddress: attackerIps[4],
      }),
    ).rejects.toMatchObject({
      code: "account_locked",
      status: 429,
      details: { retryAfterSeconds: BACKOFF_SECONDS_SCHEDULE[0] },
    });

    const row = await lockoutStore.get("account-1");
    expect(row?.failedAttempts).toBe(5);
    expect(row?.lockoutLevel).toBe(1);
    expect(row?.distinctIps).toEqual(attackerIps);
    expect(row?.lockedUntil?.getTime()).toBe(
      clock.now + BACKOFF_SECONDS_SCHEDULE[0] * 1000,
    );
    expect(auditEvents).toHaveLength(1);
    expect(auditEvents[0]).toMatchObject({
      eventType: "two_factor.rate_limited",
      targetType: "user",
      targetId: "account-1",
      payload: {
        kind: "totp",
        failedAttempts: 5,
        lockoutLevel: 1,
        retryAfterSeconds: 30,
        distinctIpCount: 5,
        distinctIps: attackerIps,
      },
    });
    expect(
      notices.filter((note) => note.event === "account_locked"),
    ).toHaveLength(1);

    // A valid code during the cooldown is refused too: the lockout is per account, not per code.
    clock.now += 10_000;
    await expect(
      service.confirmChallenge({
        userId: "account-1",
        email: "owner@example.com",
        action: "disable_2fa",
        challengeId: fifth.challengeId,
        code: await codeAt(enrolled.secret, clock.now),
        ipAddress: "198.51.100.99",
      }),
    ).rejects.toMatchObject({ code: "account_locked", status: 429 });

    // Past the cooldown, another failure escalates to 60s.
    clock.now = BASE_TIME + 31_000;
    await expect(
      service.reEnrollWithRecovery({
        userId: "account-1",
        email: "owner@example.com",
        headers: new Headers(),
        password: "right-password",
        recoveryCode: "aaaaa-bbbbb",
        ipAddress: "203.0.113.15",
      }),
    ).rejects.toMatchObject({
      code: "account_locked",
      status: 429,
      details: { retryAfterSeconds: BACKOFF_SECONDS_SCHEDULE[1] },
    });
    expect(auditEvents).toHaveLength(2);
    expect(auditEvents[1]?.payload).toMatchObject({
      kind: "recovery",
      failedAttempts: 6,
      lockoutLevel: 2,
      retryAfterSeconds: 60,
      distinctIpCount: 6,
    });

    // Past the second cooldown, a valid code confirms and clears the row.
    clock.now += 61_000;
    const challenge = await service.createChallenge({
      userId: "account-1",
      action: "disable_2fa",
      deviceKeyThumbprint: "account",
      headers: new Headers(),
      password: "right-password",
    });
    const confirmed = await service.confirmChallenge({
      userId: "account-1",
      email: "owner@example.com",
      action: "disable_2fa",
      challengeId: challenge.challengeId,
      code: await codeAt(enrolled.secret, clock.now),
      ipAddress: "198.51.100.1",
    });
    expect(confirmed.attestation.action).toBe("disable_2fa");
    expect(await lockoutStore.get("account-1")).toBeNull();
    expect(
      notices.filter((note) => note.event === "account_locked"),
    ).toHaveLength(2);

    const template = securityNoticeEmail({
      to: "owner@example.com",
      url: "/account",
      event: "account_locked",
    });
    expect(template.subject).toContain("Pausa temporária");
  });

  test("20 simultaneous wrong codes stop at the budget and send one notice", async () => {
    const clock = { now: BASE_TIME };
    const lockoutStore = memoryLockoutStore();
    const securityNotices: string[] = [];
    const accountRateLimiter = createTwoFactorAccountRateLimiter({
      store: lockoutStore,
      now: () => new Date(clock.now),
    });
    const service = createTwoFactorService({
      store: memoryTwoFactorStore(),
      key: KEY,
      issuer: "Turno",
      now: () => clock.now,
      accountRateLimiter,
      reauth: {
        hasPassword: async () => true,
        verifyPassword: async ({ password }) => password === "right-password",
      },
      notifier: {
        emailCode: async () => {},
        notice: async ({ event }) => {
          securityNotices.push(event);
        },
      },
    });
    const enrolled = await service.enroll({
      userId: "account-20",
      email: "owner@example.com",
      headers: new Headers(),
      password: "right-password",
    });
    const enabled = await service.verifyEnrollment({
      userId: "account-20",
      email: "owner@example.com",
      code: await codeAt(enrolled.secret, clock.now),
      ipAddress: "198.51.100.1",
    });
    expect(enabled.recoveryCodes).toHaveLength(10);
    await accountRateLimiter.recordSuccess("account-20");
    const challenges = [];
    for (let index = 0; index < 20; index += 1)
      challenges.push(
        await service.createChallenge({
          userId: "account-20",
          action: "disable_2fa",
          deviceKeyThumbprint: "account",
          headers: new Headers(),
          password: "right-password",
        }),
      );
    const code = await wrongCodeAt(enrolled.secret, clock.now);
    const outcomes = await Promise.allSettled(
      challenges.map((challenge, index) =>
        service.confirmChallenge({
          userId: "account-20",
          email: "owner@example.com",
          action: "disable_2fa",
          challengeId: challenge.challengeId,
          code,
          ipAddress: `203.0.113.${index + 1}`,
        }),
      ),
    );
    expect(outcomes.every((outcome) => outcome.status === "rejected")).toBe(
      true,
    );
    expect(outcomes.some((outcome) => outcome.status === "fulfilled")).toBe(
      false,
    );
    // #772 task 24: the reservation happens before verification. Only the budget reaches the TOTP
    // check; the rest is refused as locked without spending a guess.
    const codes = outcomes.map(
      (outcome) =>
        (outcome as PromiseRejectedResult).reason as { code?: string },
    );
    expect(codes.filter((error) => error.code === "invalid_code")).toHaveLength(
      ATTEMPTS_BEFORE_LOCKOUT - 1,
    );
    expect(
      codes.filter((error) => error.code === "account_locked"),
    ).toHaveLength(20 - (ATTEMPTS_BEFORE_LOCKOUT - 1));
    const row = await lockoutStore.get("account-20");
    expect(row?.failedAttempts).toBe(ATTEMPTS_BEFORE_LOCKOUT);
    expect(row?.distinctIps).toHaveLength(ATTEMPTS_BEFORE_LOCKOUT);
    expect(
      securityNotices.filter((event) => event === "account_locked"),
    ).toHaveLength(1);
  });

  test("keeps at most the last 25 distinct IPs", async () => {
    const clock = { now: BASE_TIME };
    const lockoutStore = memoryLockoutStore();
    const limiter = createTwoFactorAccountRateLimiter({
      store: lockoutStore,
      now: () => new Date(clock.now),
    });
    for (let index = 0; index < 30; index += 1) {
      clock.now += 1_000;
      await limiter.recordFailure({
        userId: "account-ips",
        ipAddress: `198.51.100.${index + 1}`,
        kind: "totp",
      });
    }
    const row = await lockoutStore.get("account-ips");
    expect(row?.failedAttempts).toBe(30);
    expect(row?.distinctIps).toHaveLength(MAX_DISTINCT_IPS);
    expect(row?.distinctIps[0]).toBe("198.51.100.6");
    expect(row?.distinctIps.at(-1)).toBe("198.51.100.30");
  });

  test("a wrong password spends the reauth budget; a valid one refunds its reservation", async () => {
    const clock = { now: BASE_TIME };
    const lockoutStore = memoryLockoutStore();
    const limiter = createTwoFactorAccountRateLimiter({
      store: lockoutStore,
      now: () => new Date(clock.now),
    });
    const service = createTwoFactorService({
      store: memoryTwoFactorStore(),
      key: KEY,
      issuer: "Turno",
      now: () => clock.now,
      accountRateLimiter: limiter,
      reauth: {
        hasPassword: async () => true,
        verifyPassword: async ({ password }) => password === "right-password",
      },
    });
    const enrolled = await service.enroll({
      userId: "account-password",
      email: "owner@example.com",
      headers: new Headers(),
      password: "right-password",
    });
    await service.verifyEnrollment({
      userId: "account-password",
      email: "owner@example.com",
      code: await codeAt(enrolled.secret, clock.now),
      ipAddress: "198.51.100.1",
    });
    // #772 task 24: a wrong password is reserved before the check, so a burst cannot guess the
    // password in parallel. The first four spend the budget; the fifth starts the lockout.
    for (let index = 0; index < ATTEMPTS_BEFORE_LOCKOUT - 1; index += 1)
      await expect(
        service.createChallenge({
          userId: "account-password",
          action: "disable_2fa",
          deviceKeyThumbprint: "account",
          headers: new Headers(),
          password: "wrong-password",
        }),
      ).rejects.toMatchObject({ code: "invalid_password", status: 401 });
    expect((await lockoutStore.get("account-password"))?.failedAttempts).toBe(
      ATTEMPTS_BEFORE_LOCKOUT - 1,
    );
    await expect(
      service.createChallenge({
        userId: "account-password",
        action: "disable_2fa",
        deviceKeyThumbprint: "account",
        headers: new Headers(),
        password: "wrong-password",
      }),
    ).rejects.toMatchObject({ code: "account_locked", status: 429 });
    expect((await lockoutStore.get("account-password"))?.failedAttempts).toBe(
      ATTEMPTS_BEFORE_LOCKOUT,
    );

    // After the cooldown, the person with the right password is not left with a reservation
    // they never used: the valid reauth refunds the attempt and does not re-lock the account.
    clock.now += BACKOFF_SECONDS_SCHEDULE[0] * 1000 + 1;
    await expect(
      service.createChallenge({
        userId: "account-password",
        action: "disable_2fa",
        deviceKeyThumbprint: "account",
        headers: new Headers(),
        password: "right-password",
      }),
    ).resolves.toMatchObject({ action: "disable_2fa" });
    const afterValid = await lockoutStore.get("account-password");
    expect(afterValid?.failedAttempts).toBe(ATTEMPTS_BEFORE_LOCKOUT);
    expect(afterValid?.lockedUntil).toBeNull();
  });

  test("five wrong codes in a pending enrollment do not lock the account", async () => {
    const clock = { now: BASE_TIME };
    const lockoutStore = memoryLockoutStore();
    const limiter = createTwoFactorAccountRateLimiter({
      store: lockoutStore,
      now: () => new Date(clock.now),
    });
    const service = createTwoFactorService({
      store: memoryTwoFactorStore(),
      key: KEY,
      issuer: "Turno",
      now: () => clock.now,
      accountRateLimiter: limiter,
      reauth: {
        hasPassword: async () => true,
        verifyPassword: async () => true,
      },
    });
    const enrolled = await service.enroll({
      userId: "account-pending",
      email: "owner@example.com",
      headers: new Headers(),
      password: "right-password",
    });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        service.verifyEnrollment({
          userId: "account-pending",
          email: "owner@example.com",
          code: await wrongCodeAt(enrolled.secret, clock.now),
          ipAddress: `203.0.113.${attempt + 10}`,
        }),
      ).rejects.toBeDefined();
    }
    // Without a password in the request, the pending enrollment is not an account lockout.
    expect(await lockoutStore.get("account-pending")).toBeNull();
  });

  test("the account_locked notice is sent even when the audit write fails", async () => {
    const clock = { now: BASE_TIME };
    const lockoutStore = memoryLockoutStore();
    const notices: string[] = [];
    const limiter = createTwoFactorAccountRateLimiter({
      store: lockoutStore,
      now: () => new Date(clock.now),
      auditStore: {
        insert: async () => {
          throw new Error("audit unavailable");
        },
      },
    });
    const service = createTwoFactorService({
      store: memoryTwoFactorStore(),
      key: KEY,
      issuer: "Turno",
      now: () => clock.now,
      accountRateLimiter: limiter,
      reauth: {
        hasPassword: async () => true,
        verifyPassword: async () => true,
      },
      notifier: {
        emailCode: async () => {},
        notice: async ({ event }) => {
          notices.push(event);
        },
      },
    });
    const enrolled = await service.enroll({
      userId: "account-audit",
      email: "owner@example.com",
      headers: new Headers(),
      password: "right-password",
    });
    await service.verifyEnrollment({
      userId: "account-audit",
      email: "owner@example.com",
      code: await codeAt(enrolled.secret, clock.now),
      ipAddress: "198.51.100.1",
    });
    await limiter.recordSuccess("account-audit");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const challenge = await service.createChallenge({
        userId: "account-audit",
        action: "disable_2fa",
        deviceKeyThumbprint: "account",
        headers: new Headers(),
        password: "right-password",
      });
      await expect(
        service.confirmChallenge({
          userId: "account-audit",
          email: "owner@example.com",
          action: "disable_2fa",
          challengeId: challenge.challengeId,
          code: await wrongCodeAt(enrolled.secret, clock.now),
          ipAddress: `203.0.113.${attempt + 20}`,
        }),
      ).rejects.toBeDefined();
    }
    expect(notices.filter((event) => event === "account_locked")).toHaveLength(
      1,
    );
  });

  test("status shows the persistent account lock after a reload", async () => {
    const clock = { now: BASE_TIME };
    const lockoutStore = memoryLockoutStore();
    const limiter = createTwoFactorAccountRateLimiter({
      store: lockoutStore,
      now: () => new Date(clock.now),
    });
    const service = createTwoFactorService({
      store: memoryTwoFactorStore(),
      key: KEY,
      issuer: "Turno",
      now: () => clock.now,
      accountRateLimiter: limiter,
      reauth: {
        hasPassword: async () => true,
        verifyPassword: async () => true,
      },
    });
    for (let attempt = 0; attempt < 5; attempt += 1)
      await limiter.recordFailure({
        userId: "account-status",
        ipAddress: `203.0.113.${attempt + 40}`,
        kind: "totp",
      });
    const status = await service.status("account-status");
    expect(status.lockedUntil).not.toBeNull();
    expect(new Date(status.lockedUntil!).getTime()).toBeGreaterThan(clock.now);
  });

  test("the HTTP route records the trusted socket address, not a forged X-Forwarded-For", async () => {
    const clock = { now: BASE_TIME };
    const lockoutStore = memoryLockoutStore();
    const limiter = createTwoFactorAccountRateLimiter({
      store: lockoutStore,
      now: () => new Date(clock.now),
    });
    const service = createTwoFactorService({
      store: memoryTwoFactorStore(),
      key: KEY,
      issuer: "Turno",
      now: () => clock.now,
      accountRateLimiter: limiter,
      reauth: {
        hasPassword: async () => true,
        verifyPassword: async () => true,
      },
    });
    const enrolled = await service.enroll({
      userId: "account-route",
      email: "owner@example.com",
      headers: new Headers(),
      password: "right-password",
    });
    await service.verifyEnrollment({
      userId: "account-route",
      email: "owner@example.com",
      code: await codeAt(enrolled.secret, clock.now),
      ipAddress: "198.51.100.1",
    });
    await limiter.recordSuccess("account-route");

    const trustedProxies = parseTrustedProxyCidrs("");
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/account",
      createTwoFactorRoutes({
        requireUser: async (context, next) => {
          context.set("actor", {
            id: "account-route",
            email: "owner@example.com",
            name: "Owner",
            role: "user",
          });
          await next();
        },
        service,
        // The same shape createApp wires: a socket peer that is not a trusted proxy.
        clientAddress: (context) =>
          clientAddressForLimits({
            socketAddress: "198.51.100.10",
            forwardedFor: context.req.header("x-forwarded-for"),
            trustedProxies,
          }),
      }),
    );

    // A forged XFF from an untrusted peer cannot change the address the limiter records. The
    // challenge is password-gated; the wrong code is counted by the account limiter.
    const code = await wrongCodeAt(enrolled.secret, clock.now);
    for (let index = 1; index <= 5; index += 1) {
      const challengeResponse = await app.request(
        "/api/account/actions/disable_2fa/challenge",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": `192.0.2.${index}`,
          },
          body: JSON.stringify({
            deviceKeyThumbprint: "account",
            password: "right-password",
          }),
        },
      );
      expect(challengeResponse.status).toBe(200);
      const challenge = (await challengeResponse.json()) as {
        challengeId: string;
      };
      const confirmResponse = await app.request(
        "/api/account/actions/disable_2fa/confirm",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": `192.0.2.${index}`,
          },
          body: JSON.stringify({ challengeId: challenge.challengeId, code }),
        },
      );
      expect([401, 429]).toContain(confirmResponse.status);
    }
    const row = await lockoutStore.get("account-route");
    expect(row?.distinctIps).toEqual(["198.51.100.10"]);
    expect(row?.lastIp).toBe("198.51.100.10");
    expect(row?.failedAttempts).toBe(5);

    // A trusted proxy may name the client; a forged suffix still cannot get past its last hop.
    expect(
      clientAddressForLimits({
        socketAddress: "10.0.0.5",
        forwardedFor: "203.0.113.9, 10.0.0.5",
        trustedProxies: parseTrustedProxyCidrs("10.0.0.0/8"),
      }),
    ).toBe("203.0.113.9");
    expect(
      clientAddressForLimits({
        socketAddress: "198.51.100.10",
        forwardedFor: "203.0.113.9",
        trustedProxies: parseTrustedProxyCidrs("10.0.0.0/8"),
      }),
    ).toBe("198.51.100.10");
  });
});

const configuredDatabase = process.env.TEST_DATABASE_URL?.trim();
const dbTest = configuredDatabase ? describe : describe.skip;

dbTest(
  "A-01 (#772): Postgres lockout store is atomic across concurrent failures",
  () => {
    const database = createDatabase(testDatabaseUrlFrom(process.env), {
      max: 4,
    });
    const store = createPostgresTwoFactorLockoutStore(database);
    const userId = `772-${randomUUID()}`;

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

    test("20 parallel failures count 20, keep every IP, and notify only the first lock", async () => {
      const now = new Date("2026-12-07T12:00:00Z");
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
          store.recordFailure({
            userId,
            ipAddress: `203.0.113.${index + 1}`,
            now,
          }),
        ),
      );
      const row = await store.get(userId);
      expect(row?.failedAttempts).toBe(20);
      expect(row?.distinctIps).toHaveLength(20);
      expect(row?.lockoutLevel).toBe(16);
      expect(row?.lockedUntil?.getTime()).toBe(
        now.getTime() + BACKOFF_SECONDS_SCHEDULE.at(-1)! * 1000,
      );
      expect(results.filter((result) => result.notify)).toHaveLength(1);

      // A fresh store (another server replica) reads the same persisted state.
      const otherReplica = createPostgresTwoFactorLockoutStore(database);
      expect((await otherReplica.get(userId))?.failedAttempts).toBe(20);

      await store.clear(userId);
      expect(await store.get(userId)).toBeNull();
    }, 30_000);

    test("countActive is one SQL count and ignores revoked people", async () => {
      const people = createPeopleStore(database, []);
      const first = `772-count-${randomUUID()}`;
      const second = `772-count-${randomUUID()}`;
      const revokedEmail = `${second}@example.com`;
      const before = await people.countActive();
      await database.insert(users).values([
        { id: first, email: `${first}@example.com` },
        { id: second, email: revokedEmail },
      ]);
      await database
        .insert(revokedAccess)
        .values({ email: revokedEmail, revokedBy: "test" });
      expect(await people.countActive()).toBe(before + 1);
      await database.delete(users).where(eq(users.id, first));
      await database.delete(users).where(eq(users.id, second));
      await database
        .delete(revokedAccess)
        .where(eq(revokedAccess.email, revokedEmail));
    }, 30_000);

    test("a SCIM reactivation re-counts the shared-computer gate", async () => {
      const id = `772-scim-${randomUUID()}`;
      const email = `${id}@example.com`;
      await database.insert(users).values({ id, email });
      await database
        .insert(revokedAccess)
        .values({ email, revokedBy: "scim:directory" });
      let counted = 0;
      await reconcileDirectoryState(
        {
          database,
          initialAdminEmails: [],
          onPersonActivated: () => {
            counted += 1;
          },
        },
        { userId: id, active: true },
      );
      expect(counted).toBe(1);
      await database.delete(users).where(eq(users.id, id));
      await database
        .delete(revokedAccess)
        .where(eq(revokedAccess.email, email));
    }, 30_000);
  },
);
