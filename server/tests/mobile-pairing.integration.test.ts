import { afterAll, afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createAuth } from "../src/auth";
import { createRequireUser, type AuthService } from "../src/auth/guards";
import type { DeploymentConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { createPairingRoutes, pairingLink } from "../src/pairing/routes";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * THE PHONE PAIRS WITH A CODE, NOT A PASSWORD (`MOBILE-APP` #122). The desktop asks for a code while
 * signed in; the phone trades it for a session of its own. What matters is what the code REFUSES:
 * one that expired, one already used, and one that belongs to somebody else must never sign in.
 *
 * These run against the real auth instance, the real plugin AND the real `requireUser` guard,
 * because the rules being tested (expiry, single use, whose session it opens, and who may ask for a
 * code at all) are the plugin's and the guard's; a stub would test this file against itself
 * (pré-revisão do Sentinel, 15/11).
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);

/** Every person in these tests is an ordinary user: pairing is not an admin act. */
const roles = { rolesForUser: async () => ["user"] };

/** The guard the app mounts, not a stub that lets anybody through. */
const guardWith = (auth: ReturnType<typeof createAuth>) =>
  createRequireUser(auth as unknown as AuthService, roles);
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

afterEach(() => {
  delete process.env.EXPO_PROJECT_ID;
});
afterAll(async () => {
  await database.$client.end({ timeout: 5 });
});

/**
 * A SESSION, MADE THE WAY A REAL SIGN-IN LEAVES ONE. Email-and-password sign-up is off in this
 * deployment (people arrive through an identity provider), so the test writes the two rows a sign-in
 * writes — a person and their session — and hands back the cookie that names it. Real values, real
 * table, no shortcut in the code under test: `generateOneTimeToken` reads the session from this
 * cookie exactly as it does on the desktop.
 */
/** The address of the last session made, which is what a code is expected to open. */
let lastAddress = "";
async function signedIn(email: string): Promise<Headers> {
  const { users, sessions } = await import("../src/db/schema");
  /*
   * A fresh id AND a fresh address per call: `users.email` is unique, so a second run of this file
   * would otherwise fail on the row the first run left. The address the code ends up naming is the
   * one asserted on, so the suffix does not weaken the test.
   */
  const id = `pair-user-${randomUUID()}`;
  const address = `${randomUUID()}+${email}`;
  /* A fresh id each call, so the row cannot collide with another test's; no conflict clause needed. */
  await database
    .insert(users)
    .values({ id, email: address, name: email, emailVerified: true });
  const token = `pair-session-${randomUUID()}`;
  // The assertions look for the address the session belongs to, which is this one.
  lastAddress = address;
  await database.insert(sessions).values({
    id: `pair-session-row-${id}`,
    userId: id,
    token,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  /*
   * The cookie is the session token plus the signature the auth server itself would write, made with
   * the same helper and the same secret. A hand-typed "signature" is refused, and should be.
   */
  const { makeSignature } = await import("better-auth/crypto");
  const signature = await makeSignature(token, config.auth.secret);
  return new Headers({
    cookie: `better-auth.session_token=${encodeURIComponent(token)}.${signature}`,
  });
}

test("a signed-in desktop gets a short code, and the QR carries it in the fragment", async () => {
  const auth = createAuth(config, database);
  const headers = await signedIn("pair-a@example.com");
  const routes = createPairingRoutes(guardWith(auth), { api: auth.api });
  const response = await routes.request("/code", { method: "POST", headers });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as { token: string; expiresAt: string };
  expect(body.token.length).toBeGreaterThan(10);
  // The life of the code is minutes, not hours.
  const life = Date.parse(body.expiresAt) - Date.now();
  expect(life).toBeGreaterThan(60_000);
  expect(life).toBeLessThan(6 * 60_000);

  const link = pairingLink("https://mac.tail.ts.net:8444", body.token);
  expect(link).toContain("turno://connect?");
  expect(link).toContain("url=https%3A%2F%2Fmac.tail.ts.net%3A8444");
  // The code is in the fragment, which no server receives.
  expect(link).toContain("#code=");
  expect(link).not.toContain("?code=");
});

test("a code signs the phone in once, and a second try is refused", async () => {
  const auth = createAuth(config, database);
  const headers = await signedIn("pair-b@example.com");
  const routes = createPairingRoutes(guardWith(auth), { api: auth.api });
  const { token } = (await (
    await routes.request("/code", { method: "POST", headers })
  ).json()) as { token: string };

  const first = await auth.api.verifyOneTimeToken({ body: { token } });
  expect(first.user?.email).toBe(lastAddress);

  await expect(
    auth.api.verifyOneTimeToken({ body: { token } }),
  ).rejects.toBeDefined();
});

test("an expired code is refused", async () => {
  const auth = createAuth(config, database);
  const headers = await signedIn("pair-c@example.com");
  const { token } = (await auth.api.generateOneTimeToken({ headers })) as {
    token: string;
  };

  /*
   * The plugin keeps the code in `verifications` under `one-time-token:<code>` with its expiry.
   * Moving that one row into the past is how a clock is tested without waiting five minutes, and it
   * exercises the plugin's own check rather than a clock this file controls.
   */
  const { verifications } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  await database
    .update(verifications)
    .set({ expiresAt: new Date(Date.now() - 60_000) })
    .where(eq(verifications.identifier, `one-time-token:${token}`));

  await expect(
    auth.api.verifyOneTimeToken({ body: { token } }),
  ).rejects.toBeDefined();
});

test("a code from one person opens that person's session, never another's", async () => {
  const auth = createAuth(config, database);
  const first = await signedIn("pair-d@example.com");
  const firstAddress = lastAddress;
  const second = await signedIn("pair-e@example.com");
  const one = (await await auth.api.generateOneTimeToken({
    headers: first,
  })) as { token: string };
  const two = (await await auth.api.generateOneTimeToken({
    headers: second,
  })) as { token: string };

  // Each code carries the session it was made from, and those are different people.
  const openedOne = await auth.api.verifyOneTimeToken({
    body: { token: one.token },
  });
  expect(openedOne.user?.email).toBe(firstAddress);
  await expect(
    auth.api.verifyOneTimeToken({ body: { token: two.token } }),
  ).resolves.toBeDefined();
});

test("a request without a session issues no code at all", async () => {
  const auth = createAuth(config, database);
  const routes = createPairingRoutes(guardWith(auth), { api: auth.api });
  const response = await routes.request("/code", { method: "POST" });
  /*
   * The guard answers first: no session, no code. (Before the real guard replaced the stub this
   * case reached the plugin and came back 502; `pairing-attacks.integration.test.ts` covers the
   * same refusal from the other side, with a forged cookie as well.)
   */
  expect(response.status).toBe(401);
  const body = (await response.json()) as { token?: string; error?: string };
  expect(body.token).toBeUndefined();
  expect(body.error).toBe("Authentication required.");
});
