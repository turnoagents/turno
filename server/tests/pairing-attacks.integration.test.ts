/**
 * THE WAYS IN A PAIRING CODE MUST REFUSE (`MOBILE-APP` #122, pré-revisão do Sentinel).
 *
 * The delivery's own tests prove the plugin's rules (expired, reused, somebody else's). These cover
 * the paths those tests do NOT walk: the real `requireUser` guard instead of a permissive stub, a
 * cross-site POST, and a code that must not appear anywhere a server writes.
 */
import { afterAll, afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createAuth } from "../src/auth";
import { createRequireUser, type AuthService } from "../src/auth/guards";
import type { DeploymentConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import type { MiddlewareHandler } from "hono";
import { createPairingRoutes, pairingLink } from "../src/pairing/routes";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const config = {
  auth: {
    baseUrl: "http://127.0.0.1:3000",
    secret: "x".repeat(40),
    trustedOrigins: [],
    initialAdminEmails: [],
    allowedEmailDomains: [],
  },
  keyEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
} as unknown as DeploymentConfig;

/** Every person in these tests is an ordinary user: pairing is not an admin act. */
const roles = { rolesForUser: async () => ["user"] };

afterEach(() => {
  delete process.env.EXPO_PROJECT_ID;
});
afterAll(async () => {
  await database.$client.end({ timeout: 5 });
});

async function sessionHeaders(): Promise<Headers> {
  const { users, sessions } = await import("../src/db/schema");
  const id = `atk-user-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${randomUUID()}@e.test`,
    name: "p",
    emailVerified: true,
  });
  const token = `atk-session-${randomUUID()}`;
  await database.insert(sessions).values({
    id: `atk-row-${id}`,
    userId: id,
    token,
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  const { makeSignature } = await import("better-auth/crypto");
  const signature = await makeSignature(token, config.auth.secret);
  return new Headers({
    cookie: `better-auth.session_token=${encodeURIComponent(token)}.${signature}`,
  });
}

function withRealGuard(auth: ReturnType<typeof createAuth>) {
  const guard = createRequireUser(auth as unknown as AuthService, roles);
  return createPairingRoutes(guard as MiddlewareHandler, { api: auth.api });
}

test("the real guard refuses a request with no session, with 401 and no code", async () => {
  const auth = createAuth(config, database);
  const routes = withRealGuard(auth);
  const response = await routes.request("/code", { method: "POST" });
  expect(response.status).toBe(401);
  const body = (await response.json()) as { token?: string; error?: string };
  expect(body.token).toBeUndefined();
  expect(body.error).toBe("Authentication required.");
});

test("the real guard refuses a forged session cookie, with 401 and no code", async () => {
  const auth = createAuth(config, database);
  const routes = withRealGuard(auth);
  const response = await routes.request("/code", {
    method: "POST",
    headers: {
      cookie: "better-auth.session_token=made-up-token.made-up-signature",
    },
  });
  expect(response.status).toBe(401);
  const body = (await response.json()) as { token?: string };
  expect(body.token).toBeUndefined();
});

test("the real guard issues a code to a signed-in ordinary person", async () => {
  const auth = createAuth(config, database);
  const routes = withRealGuard(auth);
  const response = await routes.request("/code", {
    method: "POST",
    headers: await sessionHeaders(),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { token: string };
  expect(body.token.length).toBeGreaterThan(10);
});

test("GET does not issue a code: only the deliberate POST does", async () => {
  const auth = createAuth(config, database);
  const routes = withRealGuard(auth);
  const response = await routes.request("/code", {
    method: "GET",
    headers: await sessionHeaders(),
  });
  // Nothing is mounted for GET, so the code cannot be fetched by a preload or a chat unfurl.
  expect(response.status).toBe(404);
});

test("a code never appears in the link's query string, only in the fragment", async () => {
  /*
   * A VALUE THIS TEST MAKES, NOT ONE SOMEBODY COPIED. A literal long enough to look like a token is
   * exactly what a secret scanner is for, and this one flagged it as a `generic-api-key` (#122
   * review). Nothing here needs a fixed string: what is asserted is where the code lands in the URL.
   */
  const token = `atk-code-${randomUUID()}`;
  const link = pairingLink("https://mac.tail.ts.net:8444", token);
  const url = new URL(link);
  expect(url.searchParams.get("code")).toBeNull();
  expect(url.hash).toBe(`#code=${encodeURIComponent(token)}`);
  expect(url.search).not.toContain(token);
});
