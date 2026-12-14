/**
 * Sentinel review of #776 (task 29): attacks on the 2FA e-mail code limit.
 *
 * These are review tests, not part of the delivery. Each test states the behaviour the person
 * should get; a failing test is a finding in REPORT.md.
 */
import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  clientAddressForLimits,
  parseTrustedProxyCidrs,
} from "../src/client-address";
import { createTwoFactorRoutes } from "../src/two-factor/routes";
import { createTwoFactorService } from "../src/two-factor/service";
import type { TwoFactorStore } from "../src/two-factor/store";

type StoreState = {
  failCreates: boolean;
  created: number;
};

function storeOf(state: StoreState): TwoFactorStore {
  return {
    createEmailCode: async () => {
      if (state.failCreates) throw new Error("database unavailable");
      state.created += 1;
    },
  } as unknown as TwoFactorStore;
}

function serviceWith(options: {
  store: TwoFactorStore;
  clock: () => number;
  sent: string[];
}) {
  return createTwoFactorService({
    store: options.store,
    key: "test-secret-key-0123456789abcdef",
    issuer: "Turno",
    reauth: {
      hasPassword: async () => false,
      verifyPassword: async () => false,
    },
    notifier: {
      emailCode: async (input) => {
        options.sent.push(input.to);
      },
      notice: async () => undefined,
    },
    locale: "pt-BR",
    now: options.clock,
  });
}

function appWith(options: {
  service: ReturnType<typeof createTwoFactorService>;
  actor: { id: string; email: string; name: string; role: "user" };
  ip?: (headers: Headers) => string;
}) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/account",
    createTwoFactorRoutes({
      service: options.service,
      requireUser: async (c, next) => {
        c.set("actor", options.actor);
        return next();
      },
      ...(options.ip
        ? { clientAddress: (c) => options.ip!(c.req.raw.headers) }
        : {}),
    }),
  );
  return app;
}

const CODE_REQUEST = {
  method: "POST" as const,
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ purpose: "enroll_2fa" }),
};

describe("#776 attacks", () => {
  test("a parallel burst cannot exceed 3 codes: exactly 3 e-mails leave", async () => {
    let clock = 1_700_000_000_000;
    const sent: string[] = [];
    const state = { failCreates: false, created: 0 };
    const service = serviceWith({
      store: storeOf(state),
      clock: () => clock,
      sent,
    });
    const app = appWith({
      service,
      actor: {
        id: "alice",
        email: "alice@example.com",
        name: "A",
        role: "user",
      },
      ip: () => "203.0.113.7",
    });

    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        app.request("/api/account/2fa/email-code", CODE_REQUEST),
      ),
    );
    expect(responses.filter((r) => r.status === 200)).toHaveLength(3);
    expect(responses.filter((r) => r.status === 429)).toHaveLength(17);
    expect(sent).toHaveLength(3);
  });

  test("changing the letter case or spaces in the e-mail does not create a second allowance", async () => {
    let clock = 1_700_000_000_000;
    const sent: string[] = [];
    const state = { failCreates: false, created: 0 };
    const service = serviceWith({
      store: storeOf(state),
      clock: () => clock,
      sent,
    });
    const variants = [
      "alice@example.com",
      " ALICE@EXAMPLE.COM ",
      "Alice@Example.Com",
    ];
    // The actor identity is the same account; only the address the mail goes to changes surface.
    const actor = {
      id: "alice",
      email: variants[0]!,
      name: "A",
      role: "user" as const,
    };
    const app = appWith({ service, actor, ip: () => "203.0.113.8" });
    for (const variant of variants) {
      actor.email = variant;
      const response = await app.request(
        "/api/account/2fa/email-code",
        CODE_REQUEST,
      );
      expect(response.status).toBe(200);
    }
    actor.email = "aLiCe@ExAmPlE.CoM ";
    const fourth = await app.request(
      "/api/account/2fa/email-code",
      CODE_REQUEST,
    );
    expect(fourth.status).toBe(429);
    expect(sent).toHaveLength(3);
  });

  test("a forged X-Forwarded-For does not buy a new IP allowance", async () => {
    let clock = 1_700_000_000_000;
    const sent: string[] = [];
    const state = { failCreates: false, created: 0 };
    const service = serviceWith({
      store: storeOf(state),
      clock: () => clock,
      sent,
    });
    const trusted = parseTrustedProxyCidrs(undefined);
    const actor = {
      id: "alice-0",
      email: "alice-0@example.com",
      name: "A",
      role: "user" as const,
    };
    let request = 0;
    const app = appWith({
      service,
      actor,
      ip: (headers) =>
        clientAddressForLimits({
          socketAddress: "203.0.113.9",
          forwardedFor: headers.get("x-forwarded-for"),
          trustedProxies: trusted,
        }),
    });
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      request += 1;
      // A fresh account per request isolates the per-IP limit from the 3-per-account one.
      actor.id = `alice-${request}`;
      actor.email = `alice-${request}@example.com`;
      const response = await app.request("/api/account/2fa/email-code", {
        ...CODE_REQUEST,
        headers: {
          ...CODE_REQUEST.headers,
          "x-forwarded-for": `198.51.100.${request}`,
        },
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(200));
    expect(statuses.slice(10)).toEqual([429, 429]);
    expect(sent).toHaveLength(10);
  });

  test("a failed send must not consume the person's allowance", async () => {
    let clock = 1_700_000_000_000;
    const sent: string[] = [];
    const state = { failCreates: true, created: 0 };
    const service = serviceWith({
      store: storeOf(state),
      clock: () => clock,
      sent,
    });
    const app = appWith({
      service,
      actor: {
        id: "alice",
        email: "alice@example.com",
        name: "A",
        role: "user",
      },
      ip: () => "203.0.113.10",
    });

    for (let i = 0; i < 3; i++) {
      const failed = await app.request(
        "/api/account/2fa/email-code",
        CODE_REQUEST,
      );
      expect(failed.status).toBe(500);
    }
    // The database is healthy again; a real code can be requested now.
    state.failCreates = false;
    const afterRecovery = await app.request(
      "/api/account/2fa/email-code",
      CODE_REQUEST,
    );
    expect(afterRecovery.status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  test("the 429 carries Retry-After and no e-mail is sent before it", async () => {
    let clock = 1_700_000_000_000;
    const sent: string[] = [];
    const state = { failCreates: false, created: 0 };
    const service = serviceWith({
      store: storeOf(state),
      clock: () => clock,
      sent,
    });
    const app = appWith({
      service,
      actor: {
        id: "alice",
        email: "alice@example.com",
        name: "A",
        role: "user",
      },
      ip: () => "203.0.113.11",
    });
    for (let i = 0; i < 3; i++)
      await app.request("/api/account/2fa/email-code", CODE_REQUEST);
    const limited = await app.request(
      "/api/account/2fa/email-code",
      CODE_REQUEST,
    );
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(sent).toHaveLength(3);
  });

  test("an in-memory limit is per process: a restart forgets it (accepted risk, recorded here)", async () => {
    let clock = 1_700_000_000_000;
    const sent: string[] = [];
    const state = { failCreates: false, created: 0 };
    const store = storeOf(state);
    const first = serviceWith({ store, clock: () => clock, sent });
    const firstApp = appWith({
      service: first,
      actor: {
        id: "alice",
        email: "alice@example.com",
        name: "A",
        role: "user",
      },
      ip: () => "203.0.113.12",
    });
    for (let i = 0; i < 3; i++)
      await firstApp.request("/api/account/2fa/email-code", CODE_REQUEST);
    expect(
      (await firstApp.request("/api/account/2fa/email-code", CODE_REQUEST))
        .status,
    ).toBe(429);

    // A new process builds a new service, exactly as a server restart does.
    const second = serviceWith({ store, clock: () => clock, sent });
    const secondApp = appWith({
      service: second,
      actor: {
        id: "alice",
        email: "alice@example.com",
        name: "A",
        role: "user",
      },
      ip: () => "203.0.113.12",
    });
    expect(
      (await secondApp.request("/api/account/2fa/email-code", CODE_REQUEST))
        .status,
    ).toBe(200);
  });
});

describe("#776 extra attacks", () => {
  test("a notifier failure refunds the allowance and the next request sends", async () => {
    let clock = 1_700_000_000_000;
    const sent: string[] = [];
    let failNotify = true;
    const state = { failCreates: false, created: 0 };
    const service = createTwoFactorService({
      store: storeOf(state),
      key: "test-secret-key-0123456789abcdef",
      issuer: "Turno",
      reauth: {
        hasPassword: async () => false,
        verifyPassword: async () => false,
      },
      notifier: {
        emailCode: async (input) => {
          if (failNotify) throw new Error("smtp down");
          sent.push(input.to);
        },
        notice: async () => undefined,
      },
      locale: "pt-BR",
      now: () => clock,
    });
    const app = appWith({
      service,
      actor: {
        id: "alice",
        email: "alice@example.com",
        name: "A",
        role: "user",
      },
      ip: () => "203.0.113.20",
    });
    for (let i = 0; i < 3; i++) {
      expect(
        (await app.request("/api/account/2fa/email-code", CODE_REQUEST)).status,
      ).toBe(500);
    }
    failNotify = false;
    expect(
      (await app.request("/api/account/2fa/email-code", CODE_REQUEST)).status,
    ).toBe(200);
    expect(sent).toHaveLength(1);
  });

  test("a denied account releases its IP slot for another account", async () => {
    let clock = 1_700_000_000_000;
    const sent: string[] = [];
    const state = { failCreates: false, created: 0 };
    const service = serviceWith({
      store: storeOf(state),
      clock: () => clock,
      sent,
    });
    const actor = {
      id: "a",
      email: "a@example.com",
      name: "A",
      role: "user" as const,
    };
    const app = appWith({ service, actor, ip: () => "203.0.113.21" });
    for (let i = 0; i < 3; i++) {
      expect(
        (await app.request("/api/account/2fa/email-code", CODE_REQUEST)).status,
      ).toBe(200);
    }
    expect(
      (await app.request("/api/account/2fa/email-code", CODE_REQUEST)).status,
    ).toBe(429);
    actor.id = "b";
    actor.email = "b@example.com";
    expect(
      (await app.request("/api/account/2fa/email-code", CODE_REQUEST)).status,
    ).toBe(200);
  });
});
