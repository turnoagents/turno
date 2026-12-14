/**
 * #776 — Rate limit for 2FA email verification codes:
 * - Max 3 codes per 15 minutes per account.
 * - Max 10 codes per hour per IP.
 * - Returns HTTP 429 with `Retry-After` and sends NO email when limited.
 * - Counters reset after their respective windows; one account does not affect another on a
 *   different IP.
 */

import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createTwoFactorRoutes } from "../src/two-factor/routes";
import {
  createTwoFactorService,
  EMAIL_CODE_ACCOUNT_MAX,
  EMAIL_CODE_ACCOUNT_WINDOW_MS,
  EMAIL_CODE_IP_MAX,
  EMAIL_CODE_IP_WINDOW_MS,
} from "../src/two-factor/service";
import type { TwoFactorStore } from "../src/two-factor/store";

function createStubStore(): TwoFactorStore {
  return {
    createEmailCode: async () => undefined,
  } as unknown as TwoFactorStore;
}

describe("#776 2FA email code rate limit", () => {
  test("limits to 3 codes per 15 minutes per account, returns 429 with Retry-After, sends no email, and resets after window", async () => {
    let clock = 1_700_000_000_000;
    const sentEmails: Array<{ to: string; code: string }> = [];

    const service = createTwoFactorService({
      store: createStubStore(),
      key: "test-secret-key-0123456789abcdef",
      issuer: "Turno",
      reauth: {
        hasPassword: async () => false,
        verifyPassword: async () => false,
      },
      notifier: {
        emailCode: async (input) => {
          sentEmails.push({ to: input.to, code: input.code });
        },
        notice: async () => undefined,
      },
      locale: "pt-BR",
      now: () => clock,
    });

    let currentActor = {
      id: "user_alice",
      email: "alice@example.com",
      name: "Alice",
      role: "user" as const,
    };
    let currentIp = "203.0.113.10";

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/account",
      createTwoFactorRoutes({
        service,
        requireUser: async (c, next) => {
          c.set("actor", currentActor);
          return next();
        },
        clientAddress: () => currentIp,
      }),
    );

    const requestCode = () =>
      app.request("/api/account/2fa/email-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ purpose: "enroll_2fa" }),
      });

    for (let i = 0; i < EMAIL_CODE_ACCOUNT_MAX; i++) {
      const res = await requestCode();
      expect(res.status).toBe(200);
    }
    expect(sentEmails).toHaveLength(3);

    // 4th request for Alice within 15m -> 429 + Retry-After, no email sent
    const limited = await requestCode();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(sentEmails).toHaveLength(3);

    // Another account on a different IP is NOT affected by Alice's account limit
    currentActor = {
      id: "user_bob",
      email: "bob@example.com",
      name: "Bob",
      role: "user",
    };
    currentIp = "203.0.113.20";
    const bobRes = await requestCode();
    expect(bobRes.status).toBe(200);
    expect(sentEmails).toHaveLength(4);

    // Advance past 15-minute window -> Alice's counter resets
    clock += EMAIL_CODE_ACCOUNT_WINDOW_MS + 1_000;
    currentActor = {
      id: "user_alice",
      email: "alice@example.com",
      name: "Alice",
      role: "user",
    };
    currentIp = "203.0.113.10";
    const afterReset = await requestCode();
    expect(afterReset.status).toBe(200);
    expect(sentEmails).toHaveLength(5);
  });

  test("limits to 10 codes per hour per IP across accounts and resets after 1 hour", async () => {
    let clock = 1_700_100_000_000;
    let sentCount = 0;

    const service = createTwoFactorService({
      store: createStubStore(),
      key: "test-secret-key-0123456789abcdef",
      issuer: "Turno",
      reauth: {
        hasPassword: async () => false,
        verifyPassword: async () => false,
      },
      notifier: {
        emailCode: async () => {
          sentCount += 1;
        },
        notice: async () => undefined,
      },
      locale: "en",
      now: () => clock,
    });

    const sharedIp = "198.51.100.77";
    let currentUser = "u_0";

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/account",
      createTwoFactorRoutes({
        service,
        requireUser: async (c, next) => {
          c.set("actor", {
            id: currentUser,
            email: `${currentUser}@example.com`,
            name: currentUser,
            role: "user",
          });
          return next();
        },
        clientAddress: () => sharedIp,
      }),
    );

    const requestCode = () =>
      app.request("/api/account/2fa/email-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ purpose: "enroll_2fa" }),
      });

    for (let i = 0; i < EMAIL_CODE_IP_MAX; i++) {
      currentUser = `u_${i}`;
      const res = await requestCode();
      expect(res.status).toBe(200);
    }
    expect(sentCount).toBe(10);

    // 11th request from same IP (even with a brand new account) -> 429 + Retry-After, no email
    currentUser = "u_10";
    const blocked = await requestCode();
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(sentCount).toBe(10);

    // Advance past 1-hour IP window -> allowed again
    clock += EMAIL_CODE_IP_WINDOW_MS + 1_000;
    const allowed = await requestCode();
    expect(allowed.status).toBe(200);
    expect(sentCount).toBe(11);
  });
});
