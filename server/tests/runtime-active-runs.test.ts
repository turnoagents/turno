import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createApp } from "../src/app";
import type { AuthService, RoleRepository } from "../src/auth/guards";
import { loadConfig } from "../src/config";

function testConfig(singleUser = false) {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3001",
    DATABASE_URL: "postgres://openbot:openbot@localhost:5432/openbot",
    KEY_ENCRYPTION_KEY: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
    INTELLIGENCE_API_URL: "https://intelligence.example.test",
    INTELLIGENCE_GATEWAY_WS_URL: "wss://intelligence.example.test/ws",
    INTELLIGENCE_API_KEY: "int_test_key",
    INTELLIGENCE_LICENSE_TOKEN: "lic_test_token",
    ...(singleUser
      ? {}
      : {
          BETTER_AUTH_SECRET: "0123456789abcdef0123456789abcdef",
          BETTER_AUTH_URL: "https://turno.example.test",
          GOOGLE_OAUTH_CLIENT_ID: "google-client",
          GOOGLE_OAUTH_CLIENT_SECRET: "google-secret",
          INITIAL_ADMIN_EMAILS: "admin@example.test",
        }),
  });
}

function sessionAuth(
  usersByToken: Record<string, { id: string; email: string }>,
): {
  auth: AuthService;
  roles: RoleRepository;
} {
  return {
    auth: {
      handler: async () => new Response("not found", { status: 404 }),
      api: {
        getSession: async ({ headers }: { headers: Headers }) => {
          const token = headers.get("x-test-session") ?? "";
          const user = usersByToken[token];
          if (!user) return null;
          return {
            user: {
              id: user.id,
              email: user.email,
              name: user.id,
            },
            session: { id: `sess_${user.id}`, userId: user.id },
          };
        },
      },
    } as unknown as AuthService,
    roles: {
      rolesForUser: async () => ["user"],
    },
  };
}

describe("GET /api/runtime/active-runs (#762)", () => {
  test("refuses unauthenticated requests with 401", async () => {
    const { auth, roles } = sessionAuth({
      "alice-token": { id: "user_alice", email: "alice@example.test" },
    });
    const app = createApp(
      testConfig(false),
      auth,
      roles,
      undefined,
      undefined,
      undefined,
      new Hono(),
    );
    const response = await app.request(
      "https://turno.example.test/api/runtime/active-runs",
    );
    expect(response.status).toBe(401);
  });

  test("returns activeRuns scoped strictly to the signed-in person's session", async () => {
    const { auth, roles } = sessionAuth({
      "alice-token": { id: "user_alice", email: "alice@example.test" },
      "bob-token": { id: "user_bob", email: "bob@example.test" },
    });
    const activeByPerson = new Map<string, number>([
      ["user_alice", 2],
      ["user_bob", 0],
    ]);
    const app = createApp(
      testConfig(false),
      auth,
      roles,
      undefined,
      undefined,
      undefined,
      new Hono(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        activeRunsFor: (actor) => activeByPerson.get(actor.id) ?? 0,
      },
    );

    const aliceRes = await app.request(
      "https://turno.example.test/api/runtime/active-runs",
      { headers: { "x-test-session": "alice-token" } },
    );
    expect(aliceRes.status).toBe(200);
    expect(aliceRes.headers.get("cache-control")).toBe("no-store");
    expect(await aliceRes.json()).toEqual({ activeRuns: 2 });

    const bobRes = await app.request(
      "https://turno.example.test/api/runtime/active-runs",
      { headers: { "x-test-session": "bob-token" } },
    );
    expect(bobRes.status).toBe(200);
    expect(await bobRes.json()).toEqual({ activeRuns: 0 });
  });
});
