import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createTwoFactorRoutes } from "../src/two-factor/routes";
import {
  TwoFactorError,
  type TwoFactorService,
} from "../src/two-factor/service";

const ACTOR = {
  id: "account-1",
  email: "person@example.com",
  name: "Person",
  role: "user" as const,
};

function fakeService() {
  const calls: Array<{ method: string; input: unknown }> = [];
  const service = {
    status: async (userId: string) => {
      calls.push({ method: "status", input: userId });
      return {
        enabled: false,
        pending: false,
        recoveryCodesRemaining: 0,
        lockedUntil: null,
      };
    },
    enroll: async (input: unknown) => {
      calls.push({ method: "enroll", input });
      return { secret: "SECRET", otpauthUrl: "otpauth://totp/Turno:person" };
    },
    verifyEnrollment: async (input: unknown) => {
      calls.push({ method: "verifyEnrollment", input });
      return { recoveryCodes: ["abcde-fghij"] };
    },
    requestEmailCode: async (input: unknown) => {
      calls.push({ method: "requestEmailCode", input });
      return { expiresAt: "2026-11-27T12:10:00.000Z" };
    },
    createChallenge: async (input: {
      action: string;
      deviceKeyThumbprint: string;
    }) => {
      calls.push({ method: "createChallenge", input });
      return {
        challengeId: "challenge-1",
        action: input.action,
        deviceKeyThumbprint: input.deviceKeyThumbprint,
        nonce: "nonce",
        expiresAt: "2026-11-27T12:02:00.000Z",
      };
    },
    confirmChallenge: async (input: unknown) => {
      calls.push({ method: "confirmChallenge", input });
      return { attestation: { action: "approve_device" }, token: "token" };
    },
    disable: async (input: unknown) => {
      calls.push({ method: "disable", input });
      return { disabled: true };
    },
    regenerateRecovery: async (input: unknown) => {
      calls.push({ method: "regenerateRecovery", input });
      return { recoveryCodes: ["newco-deabc"] };
    },
    createReEnrollChallenge: async (input: unknown) => {
      calls.push({ method: "createReEnrollChallenge", input });
      return {
        challengeId: "recovery-1",
        action: "re_enroll",
        nonce: "nonce",
        payload: "425-local-v1|re_enroll|account-1|recovery-1|nonce|hash",
        expiresAt: "2026-11-27T12:02:00.000Z",
      };
    },
    reEnroll: async (input: unknown) => {
      calls.push({ method: "reEnroll", input });
      return { secret: "NEW", otpauthUrl: "otpauth://totp/new" };
    },
    reEnrollWithRecovery: async (input: unknown) => {
      calls.push({ method: "reEnrollWithRecovery", input });
      return { secret: "NEW", otpauthUrl: "otpauth://totp/new" };
    },
    isEnabled: async () => true,
  } as unknown as TwoFactorService;
  return { calls, service };
}

function app(service: TwoFactorService, authorized = true) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.route(
    "/api/account",
    createTwoFactorRoutes({
      requireUser: async (context, next) => {
        if (!authorized)
          return context.json({ error: "Authentication required." }, 401);
        context.set("actor", ACTOR);
        await next();
      },
      service,
    }),
  );
  return routes;
}

function body(response: Response): Promise<Record<string, unknown>> {
  return response.json() as Promise<Record<string, unknown>>;
}

/**
 * The invitation account (#476, brief 3): a valid session, no workspace role.
 *
 * `requireUser` is the workspace guard and refuses; `requireAccount` is the activation guard and
 * sets `account` only. That is exactly the split the deployment mounts.
 */
function identityApp(
  service: TwoFactorService,
  options: { session?: boolean } = {},
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.route(
    "/api/account",
    createTwoFactorRoutes({
      requireUser: async (context) =>
        context.json({ error: "Authorization required." }, 403),
      requireAccount: async (context, next) => {
        if (options.session === false)
          return context.json({ error: "Authentication required." }, 401);
        context.set("account", {
          id: "guest-1",
          email: "guest@example.com",
          name: "Guest",
        });
        await next();
      },
      service,
    }),
  );
  return routes;
}

describe("the account's 2FA routes", () => {
  test("fails closed without a session and never caches an answer", async () => {
    const { service } = fakeService();
    const anonymous = await app(service, false).request("/api/account/2fa");
    expect(anonymous.status).toBe(401);

    const status = await app(service).request("/api/account/2fa");
    expect(status.status).toBe(200);
    expect(status.headers.get("cache-control")).toBe("no-store");
    expect(await body(status)).toMatchObject({ enabled: false });
  });

  test("passes the session identity and the password to enrollment", async () => {
    const { calls, service } = fakeService();
    const response = await app(service).request("/api/account/2fa/enroll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "right-password" }),
    });
    expect(response.status).toBe(200);
    expect(await body(response)).toMatchObject({ secret: "SECRET" });
    expect(calls[0]).toMatchObject({
      method: "enroll",
      input: { userId: "account-1", email: "person@example.com" },
    });
    expect(calls[0]?.input).toHaveProperty("password", "right-password");
  });

  test("requires six digits and names the failure in the body", async () => {
    const { calls, service } = fakeService();
    const response = await app(service).request("/api/account/2fa/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "12ab" }),
    });
    expect(response.status).toBe(422);
    expect(await body(response)).toMatchObject({ code: "invalid_code" });
    expect(calls).toHaveLength(0);
  });

  test("an account action without a device gets the account thumbprint", async () => {
    const { calls, service } = fakeService();
    const response = await app(service).request(
      "/api/account/actions/disable_2fa/challenge",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "right-password" }),
      },
    );
    expect(response.status).toBe(200);
    expect(calls[0]?.input).toMatchObject({
      action: "disable_2fa",
      deviceKeyThumbprint: "account",
      password: "right-password",
    });
  });

  test("a device action must name the device; an unknown action is refused", async () => {
    const { calls, service } = fakeService();
    const missing = await app(service).request(
      "/api/account/actions/approve_device/challenge",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "right-password" }),
      },
    );
    expect(missing.status).toBe(422);
    expect(await body(missing)).toMatchObject({ code: "action_invalid" });

    const recovery = await app(service).request(
      "/api/account/actions/re_enroll/challenge",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    expect(recovery.status).toBe(422);
    expect(await body(recovery)).toMatchObject({ code: "action_invalid" });

    const unknown = await app(service).request(
      "/api/account/actions/erase_everything/challenge",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    expect(unknown.status).toBe(422);
    expect(calls).toHaveLength(0);
  });

  test("maps a service refusal to its status and code", async () => {
    const { service } = fakeService();
    const refusing = {
      ...service,
      createChallenge: async () => {
        throw new TwoFactorError(
          "account_locked",
          429,
          "Too many wrong codes. Try again later.",
          { retryAt: "2026-11-27T12:15:00.000Z" },
        );
      },
    } as unknown as TwoFactorService;
    const response = await app(refusing).request(
      "/api/account/actions/disable_2fa/challenge",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "right-password" }),
      },
    );
    expect(response.status).toBe(429);
    expect(await body(response)).toMatchObject({
      code: "account_locked",
      retryAt: "2026-11-27T12:15:00.000Z",
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test("recovery re-enrollment is the password plus one code, without a challenge", async () => {
    const { calls, service } = fakeService();
    const response = await app(service).request(
      "/api/account/2fa/recovery/re-enroll",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          password: "right-password",
          recoveryCode: "abcde-fghij",
        }),
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ secret: "NEW" });
    expect(calls[0]).toMatchObject({
      method: "reEnrollWithRecovery",
      input: {
        userId: "account-1",
        email: "person@example.com",
        recoveryCode: "abcde-fghij",
        password: "right-password",
      },
    });

    const bare = await app(service).request(
      "/api/account/2fa/recovery/re-enroll",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "right-password" }),
      },
    );
    expect(bare.status).toBe(422);
    expect(await bare.json()).toMatchObject({ code: "invalid_code" });
  });

  test("the local-presence challenge stays available for the next step", async () => {
    const { calls, service } = fakeService();
    const challenge = await app(service).request(
      "/api/account/2fa/recovery/re-enroll/challenge",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ recoveryCode: "abcde-fghij" }),
      },
    );
    expect(challenge.status).toBe(200);
    expect(await challenge.json()).toMatchObject({
      action: "re_enroll",
      payload: expect.stringContaining("425-local-v1|re_enroll|"),
    });
    expect(calls[0]).toMatchObject({
      method: "createReEnrollChallenge",
      input: { userId: "account-1", recoveryCode: "abcde-fghij" },
    });
  });

  test("disable and regenerate need both the challenge and the code", async () => {
    const { service } = fakeService();
    for (const path of [
      "/api/account/2fa/disable",
      "/api/account/2fa/recovery/regenerate",
    ]) {
      const response = await app(service).request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ challengeId: "challenge-1" }),
      });
      expect(response.status).toBe(422);
      expect(await body(response)).toMatchObject({ code: "challenge_expired" });
    }
  });
});

/**
 * The invitation account: a valid session, no workspace role (#476, brief 3).
 *
 * It may turn the factor on and prove it — that is the only account-level security action it needs.
 * It may not disable, regenerate, re-enroll or confirm anything else, and a factor that already
 * exists is never replaced by a session plus a mailed code.
 */
describe("the activation door for an account without a role", () => {
  test("status, enroll, verify and the enrollment e-mail code are allowed", async () => {
    const { calls, service } = fakeService();
    const routes = identityApp(service);

    const status = await routes.request("/api/account/2fa");
    expect(status.status).toBe(200);
    expect(status.headers.get("cache-control")).toBe("no-store");

    const enroll = await routes.request("/api/account/2fa/enroll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "right-password" }),
    });
    expect(enroll.status).toBe(200);
    expect(calls[1]).toMatchObject({
      method: "enroll",
      input: { userId: "guest-1", email: "guest@example.com" },
    });

    const verify = await routes.request("/api/account/2fa/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "123456" }),
    });
    expect(verify.status).toBe(200);
    expect(calls[2]).toMatchObject({
      method: "verifyEnrollment",
      input: { userId: "guest-1", code: "123456" },
    });

    const mail = await routes.request("/api/account/2fa/email-code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ purpose: "enroll_2fa" }),
    });
    expect(mail.status).toBe(200);
    expect(calls[3]).toMatchObject({
      method: "requestEmailCode",
      input: { userId: "guest-1", purpose: "enroll_2fa" },
    });
  });

  test("the mailed code cannot be asked for an action on an existing factor", async () => {
    const { calls, service } = fakeService();
    const response = await identityApp(service).request(
      "/api/account/2fa/email-code",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ purpose: "disable_2fa" }),
      },
    );
    expect(response.status).toBe(403);
    expect(await body(response)).toMatchObject({ code: "action_invalid" });
    expect(calls).toHaveLength(0);
  });

  test("a factor that is already on is not replaced through enroll", async () => {
    const { service } = fakeService();
    const refusing = {
      ...service,
      enroll: async () => {
        throw new TwoFactorError(
          "already_enabled",
          409,
          "Two-step verification is already on.",
        );
      },
    } as unknown as TwoFactorService;
    const response = await identityApp(refusing).request(
      "/api/account/2fa/enroll",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "right-password" }),
      },
    );
    expect(response.status).toBe(409);
    expect(await body(response)).toMatchObject({ code: "already_enabled" });
  });

  test("disable, regenerate, re-enroll and the actions stay behind the workspace guard", async () => {
    const { calls, service } = fakeService();
    for (const path of [
      "/api/account/2fa/disable",
      "/api/account/2fa/recovery/regenerate",
      "/api/account/2fa/recovery/re-enroll",
      "/api/account/2fa/recovery/re-enroll/challenge",
      "/api/account/actions/disable_2fa/challenge",
      "/api/account/actions/disable_2fa/confirm",
    ]) {
      const response = await identityApp(service).request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(response.status).toBe(403);
    }
    expect(calls).toHaveLength(0);
  });

  test("without a session the activation routes are 401", async () => {
    const { service } = fakeService();
    for (const path of ["/api/account/2fa"]) {
      const response = await identityApp(service, { session: false }).request(
        path,
      );
      expect(response.status).toBe(401);
    }
  });
});
