import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  clientAddressForLimits,
  parseTrustedProxyCidrs,
} from "../src/client-address";
import {
  capabilitiesComputerState,
  createSharedComputerGate,
  guardComputerGateway,
} from "../src/computer/shared-provider-guard";
import type { PeopleInvitations } from "../src/people/invitations";
import { createInvitationAcceptRoutes } from "../src/people/provisioning-routes";
import type { Person } from "../src/people/store";
import {
  ATTEMPTS_BEFORE_LOCKOUT,
  createTwoFactorAccountRateLimiter,
} from "../src/two-factor/lockout";
import { createTwoFactorService } from "../src/two-factor/service";
import type { TwoFactorStore } from "../src/two-factor/store";
import {
  generateTotpSecret,
  sealTotpSecret,
  totpFor,
} from "../src/two-factor/totp";
import { createMemoryLockoutStore as memoryLockoutStore } from "./support/memory-lockout-store";

const KEY = "sentinel-772-attack-key";
const BASE_TIME = Date.parse("2026-12-07T12:00:00Z");

function person(id: string, email: string): Person {
  return {
    id,
    email,
    name: id,
    image: null,
    role: "user",
    providers: ["credential"],
    revoked: false,
    configuredAdmin: false,
    lastSignedInAt: new Date(BASE_TIME).toISOString(),
  };
}

function pendingStore(secretCiphertext: string): TwoFactorStore {
  return {
    factor: async () => ({
      userId: "attacker-target",
      secretCiphertext,
      enabledAt: null,
    }),
    attempts: async () => ({ failures: 0, lockedUntil: null }),
    recordFailure: async () => ({ failures: 0, lockedUntil: null }),
    clearFailures: async () => {},
    acceptStep: async () => true,
    enable: async () => true,
    saveRecoveryCodes: async () => {},
  } as unknown as TwoFactorStore;
}

function enabledStore(secretCiphertext: string): TwoFactorStore {
  return {
    factor: async () => ({
      userId: "attacker-target",
      secretCiphertext,
      enabledAt: new Date(BASE_TIME),
    }),
    attempts: async () => ({ failures: 0, lockedUntil: null }),
    recordFailure: async () => ({ failures: 0, lockedUntil: null }),
    clearFailures: async () => {},
    acceptStep: async () => true,
    hasUnusedRecoveryCode: async () => false,
  } as unknown as TwoFactorStore;
}

async function wrongCode(secret: string, now: number): Promise<string> {
  const valid = await totpFor(secret).hotp(Math.floor(now / 1000 / 30));
  return valid === "000000" ? "000001" : "000000";
}

describe("S-01 attack: a person added after boot re-assesses the gate", () => {
  test("an invitation accepted after boot blocks the gateway", async () => {
    const active: Person[] = [person("admin", "admin@example.com")];
    const gate = createSharedComputerGate({
      shared: () => true,
      countActive: async () => active.length,
    });
    await gate.refresh();
    expect(await gate.isBlocked()).toBe(false);

    const invitations = {
      peek: async () => ({ email: "second@example.com" }),
      accept: async () => {
        active.push(person("second", "second@example.com"));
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
    // The live gate re-counted after the commit: two people means blocked, immediately.
    expect(await gate.isBlocked()).toBe(true);
    expect(gate.current().activePeople).toBe(2);
    expect(capabilitiesComputerState(gate.current())).toMatchObject({
      multiPersonBlocked: true,
    });
    const gateway = guardComputerGateway(
      { runCommand: async () => ({ ok: true }) },
      { blocked: () => gate.isBlocked() },
    );
    await expect(gateway.runCommand()).rejects.toBeInstanceOf(Error);
  });
});

describe("A-01 attack: lockout without a password in the request", () => {
  test("a pending enrollment can be locked from a session alone", async () => {
    const clock = { now: BASE_TIME };
    const secret = generateTotpSecret();
    const factor = pendingStore(await sealTotpSecret({ secret, key: KEY }));
    const lockout = memoryLockoutStore();
    const limiter = createTwoFactorAccountRateLimiter({
      store: lockout,
      now: () => new Date(clock.now),
    });
    const service = createTwoFactorService({
      store: factor,
      key: KEY,
      issuer: "Turno",
      now: () => clock.now,
      accountRateLimiter: limiter,
      reauth: {
        hasPassword: async () => true,
        verifyPassword: async () => false,
      },
    });
    const code = await wrongCode(secret, clock.now);
    for (let attempt = 0; attempt < ATTEMPTS_BEFORE_LOCKOUT; attempt += 1) {
      await expect(
        service.verifyEnrollment({
          userId: "attacker-target",
          email: "owner@example.com",
          code,
          ipAddress: `203.0.113.${attempt + 10}`,
        }),
      ).rejects.toBeDefined();
    }
    // Without a password in the request, the pending enrollment is not an account lockout.
    expect(await lockout.get("attacker-target")).toBeNull();
  });

  test("a local-presence recovery challenge counts wrong codes without a password", async () => {
    const clock = { now: BASE_TIME };
    const secret = generateTotpSecret();
    const lockout = memoryLockoutStore();
    const limiter = createTwoFactorAccountRateLimiter({
      store: lockout,
      now: () => new Date(clock.now),
    });
    const service = createTwoFactorService({
      store: enabledStore(await sealTotpSecret({ secret, key: KEY })),
      key: KEY,
      issuer: "Turno",
      now: () => clock.now,
      accountRateLimiter: limiter,
      reauth: {
        hasPassword: async () => true,
        verifyPassword: async () => false,
      },
      localPresence: { verify: async () => true },
    });
    for (let attempt = 0; attempt < ATTEMPTS_BEFORE_LOCKOUT; attempt += 1) {
      await expect(
        service.createReEnrollChallenge({
          userId: "attacker-target",
          email: "owner@example.com",
          recoveryCode: "aaaaa-bbbbb",
          ipAddress: `203.0.113.${attempt + 30}`,
        }),
      ).rejects.toBeDefined();
    }
    // proveReauth runs before the recovery code is checked/counted.
    expect(await lockout.get("attacker-target")).toBeNull();
  });
});

describe("A-01 attack: one notice per lockout, not per failure", () => {
  test("20 failures at once notify once; a new lockout after cooldown notifies again", async () => {
    const clock = { now: BASE_TIME };
    const lockout = memoryLockoutStore();
    const limiter = createTwoFactorAccountRateLimiter({
      store: lockout,
      now: () => new Date(clock.now),
    });
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        limiter.recordFailure({
          userId: "notice-account",
          ipAddress: `203.0.113.${index + 1}`,
          kind: "totp",
        }),
      ),
    );
    expect(results.filter((result) => result.notified)).toHaveLength(1);
    expect((await lockout.get("notice-account"))?.distinctIps).toHaveLength(20);

    clock.now += 901_000;
    const next = await limiter.recordFailure({
      userId: "notice-account",
      ipAddress: "203.0.113.99",
      kind: "totp",
    });
    expect(next.notified).toBe(true);
    clock.now += 901_000;
    const third = await limiter.recordFailure({
      userId: "notice-account",
      ipAddress: "203.0.113.100",
      kind: "totp",
    });
    expect(third.notified).toBe(true);
  });
});

describe("client address attack matrix", () => {
  test("forged headers cannot replace the socket without a trusted proxy", () => {
    const trusted = parseTrustedProxyCidrs("");
    expect(
      clientAddressForLimits({
        socketAddress: "198.51.100.10",
        forwardedFor: "203.0.113.9",
        trustedProxies: trusted,
      }),
    ).toBe("198.51.100.10");
  });

  test("a trusted chain uses the rightmost non-trusted address", () => {
    const trusted = parseTrustedProxyCidrs("10.0.0.0/8");
    const cases: Array<[string, string, string]> = [
      ["10.0.0.5", "203.0.113.9, 10.0.0.6, 10.0.0.5", "203.0.113.9"],
      ["10.0.0.5", "10.0.0.6, 10.0.0.5", "10.0.0.5"],
      ["10.0.0.5", "evil, 203.0.113.9, 10.0.0.5", "203.0.113.9"],
      ["10.0.0.5", "203.0.113.9:443, 10.0.0.5", "203.0.113.9"],
      ["::ffff:10.0.0.5", "203.0.113.9", "203.0.113.9"],
      ["10.0.0.5", "2001:db8::1", "2001:db8::1"],
      ["10.0.0.5", "[2001:db8::2]:443", "2001:db8::2"],
    ];
    for (const [socket, forwarded, expected] of cases) {
      expect(
        clientAddressForLimits({
          socketAddress: socket,
          forwardedFor: forwarded,
          trustedProxies: trusted,
        }),
      ).toBe(expected);
    }
  });

  test("a malformed rightmost entry falls back to the socket, not to a header", () => {
    const trusted = parseTrustedProxyCidrs("10.0.0.0/8");
    expect(
      clientAddressForLimits({
        socketAddress: "10.0.0.5",
        forwardedFor: "203.0.113.9, not-an-ip, 10.0.0.5",
        trustedProxies: trusted,
      }),
    ).toBe("10.0.0.5");
  });
});
