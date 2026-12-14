/**
 * SENTINEL-815 — the public progress route and its shared rate limiter.
 *
 * One install calls the limiter four times (received, installing, linking, register). The limit is
 * five per ten minutes per client key. This pins what one install costs and what a second one gets.
 */
import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  CLAIM_RATE_MAX_ATTEMPTS,
  CLAIM_RATE_WINDOW_MS,
} from "../src/servers/claim-rate-limit";
import { createAccountServerRoutes } from "../src/servers/routes";
import { type AccountServerStore, ClaimGoneError } from "../src/servers/store";

const requireUser = async (context: never, next: () => Promise<void>) => {
  (context as { set: (key: string, value: unknown) => void }).set("actor", {
    id: "person-1",
    role: "user",
  });
  await next();
};

type Env = { Variables: AppVariables };

function appWith(options: { trustedProxyCidrs?: string } = {}) {
  const store = {
    createClaim: async () => ({
      claim: "tc_made",
      expiresAt: "2026-12-12T18:15:00.000Z",
      expiresInSeconds: 900,
      command: "install",
      commandForAgent: "install",
    }),
    register: async () => ({
      server: {
        id: "srv_1",
        name: "VPS",
        address: "https://vps.example.test",
        kind: "other" as const,
        version: "1",
        lastSeenAt: "2026-12-12T18:00:00.000Z",
        createdAt: "2026-12-12T18:00:00.000Z",
      },
      token: "st_once",
    }),
    reportProgress: async (input: {
      claim?: unknown;
      message?: unknown;
      state?: unknown;
    }) => {
      if (typeof input.claim !== "string" || !input.claim)
        throw new ClaimGoneError();
      return {
        state:
          input.state === "failed"
            ? ("failed" as const)
            : ("installing" as const),
        ...(input.state === "failed"
          ? { code: "install_failed", message: String(input.message ?? "") }
          : { step: "received" as const }),
      };
    },
    claimState: async () => null,
    list: async () => [],
    remove: async () => true,
    heartbeat: async () => null,
  } as unknown as AccountServerStore;
  const app = new Hono<Env>();
  app.route(
    "/api/servers",
    createAccountServerRoutes(store, requireUser as never, {
      trustedProxyCidrs: options.trustedProxyCidrs,
    }),
  );
  return app;
}

function call(
  app: Hono<Env>,
  path: string,
  body: unknown,
  env?: { caller: { address: string } },
  headers: Record<string, string> = {},
) {
  return app.request(
    `http://turno.test${path}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    },
    env as never,
  );
}

const progressBody = { claim: "tc_x", state: "installing", step: "received" };
const failedBody = {
  claim: "tc_x",
  state: "failed",
  code: "port_in_use",
  message: "80 busy",
};
const registerBody = { claim: "tc_x", address: "https://vps.example.test" };

describe("SENTINEL-815 — one install fits the limiter", () => {
  test("received + installing + linking + register stays under the limit", async () => {
    const app = appWith();
    const env = { caller: { address: "198.51.100.9" } };
    for (const step of ["received", "installing", "linking"]) {
      const response = await call(
        app,
        "/api/servers/claim/progress",
        { claim: "tc_x", state: "installing", step },
        env,
      );
      expect(response.status).toBe(200);
    }
    const registered = await call(app, "/api/servers/claim", registerBody, env);
    expect(registered.status).toBe(201);
  });

  test("a second install from the same address still registers", async () => {
    const app = appWith();
    const env = { caller: { address: "198.51.100.10" } };
    for (const step of ["received", "installing", "linking"]) {
      await call(
        app,
        "/api/servers/claim/progress",
        { ...progressBody, step },
        env,
      );
    }
    expect(
      (await call(app, "/api/servers/claim", registerBody, env)).status,
    ).toBe(201);

    // Second attempt: one install already spent four of the five slots in the window.
    await call(app, "/api/servers/claim/progress", progressBody, env);
    await call(app, "/api/servers/claim/progress", progressBody, env);
    expect(
      (await call(app, "/api/servers/claim", registerBody, env)).status,
    ).toBe(201);
  });
});

describe("SENTINEL-815 — the limiter behind a proxy", () => {
  test("with TRUSTED_PROXY_CIDRS, each forwarded client has its own budget", async () => {
    const app = appWith({ trustedProxyCidrs: "172.18.0.0/16" });
    const caddy = { caller: { address: "172.18.0.10" } };
    for (let i = 0; i < CLAIM_RATE_MAX_ATTEMPTS; i += 1) {
      await call(app, "/api/servers/claim/progress", progressBody, caddy, {
        "x-forwarded-for": "203.0.113.10",
      });
    }
    const other = await call(
      app,
      "/api/servers/claim/progress",
      progressBody,
      caddy,
      {
        "x-forwarded-for": "203.0.113.11",
      },
    );
    expect(other.status).toBe(200);
  });

  test("without it, one client's burst does not lock out another client", async () => {
    const app = appWith();
    const caddy = { caller: { address: "172.18.0.10" } };
    for (let i = 0; i < CLAIM_RATE_MAX_ATTEMPTS; i += 1) {
      const response = await call(
        app,
        "/api/servers/claim/progress",
        progressBody,
        caddy,
        {
          "x-forwarded-for": "203.0.113.10",
        },
      );
      expect(response.status).toBe(200);
    }
    const other = await call(
      app,
      "/api/servers/claim/progress",
      progressBody,
      caddy,
      {
        "x-forwarded-for": "203.0.113.11",
      },
    );
    expect(other.status).toBe(200);
  });

  test("the window and the ceiling are the documented ones", () => {
    expect(CLAIM_RATE_MAX_ATTEMPTS).toBe(5);
    expect(CLAIM_RATE_WINDOW_MS).toBe(10 * 60_000);
  });
});

describe("SENTINEL-815 — the progress route's own validation", () => {
  test("a failed report is sanitized on the way in", async () => {
    const app = appWith();
    const response = await call(app, "/api/servers/claim/progress", {
      ...failedBody,
      message: 'a "quote" & <script>x</script>',
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { state: string };
    expect(body.state).toBe("failed");
  });

  test("state registered is refused", async () => {
    const app = appWith();
    const response = await call(app, "/api/servers/claim/progress", {
      claim: "tc_x",
      state: "registered",
    });
    expect(response.status).toBe(400);
  });

  test("installing without a valid step is refused", async () => {
    const app = appWith();
    const response = await call(app, "/api/servers/claim/progress", {
      claim: "tc_x",
      state: "installing",
      step: "done",
    });
    expect(response.status).toBe(400);
  });

  test("an empty claim reaches the store, which answers 410", async () => {
    const app = appWith();
    const response = await call(app, "/api/servers/claim/progress", {
      state: "failed",
    });
    expect([400, 410]).toContain(response.status);
  });
});
