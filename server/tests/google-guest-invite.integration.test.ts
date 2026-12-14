/**
 * #448 — the beta guest, through Google's real callback, on the deployment that only hands out
 * identities.
 *
 * WHAT THIS ADDS. The unverified-address rule and the creation hook had proofs
 * (`auth-email.integration.test.ts`, calling the hook with a fake endpoint), the password leg of the
 * invitation is proven end to end (`guest-account-e2e.integration.test.ts`), the admin's guest-list
 * routes are proven (`beta-invites.integration.test.ts`) and the deployment probe names Google
 * (`identity-app-wiring.test.ts`). None of them drives `GET /api/auth/callback/google`: the provider
 * round trip, the invitation cookie the callback consumes, and the account linking that
 * `ACCOUNTS_IDENTITY_ONLY` configures had no route-level proof. That is what this file is.
 *
 * HOW GOOGLE IS SIMULATED, AND WHY AT THESE TWO SEAMS. There is no Google client in a test: the
 * process's network guard refuses every non-loopback host. The token exchange is a `fetch` to
 * `https://oauth2.googleapis.com/token`, so the stub below answers exactly that URL and returns the
 * shape Google returns (code in, tokens out), then hands everything else to the guard. The profile
 * is the provider's documented `getUserInfo` seam, injected on the deployment's own `google`
 * options, which is where a provider is allowed to answer from the id token instead. Nothing is
 * added to the product: both seams exist in the library, and the app still builds the provider from
 * `GOOGLE_OAUTH_CLIENT_ID`/`SECRET` exactly as production does.
 *
 * THE DEPLOYMENT IS THE PRODUCTION ONE for this feature: `createApp` with the real `createAuth`,
 * `SIGNUP_INVITE_ONLY=true` and `ACCOUNTS_IDENTITY_ONLY=true`, so the invitation gate, the verified
 * address rule, the role refusal and the account-linking policy are the ones that ship.
 *
 * THE RATE LIMIT IS PER VISITOR. Better Auth limits `/sign-in*` to 3 per 10 s per address. Each case
 * here is a different person arriving, so each flow names an address in the RFC 5737 documentation
 * range — the same device the server's invitation test uses — instead of turning the fourth case
 * into a test of the limiter.
 */
import { afterAll, afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { createApp } from "../src/app";
import { createAuditStore } from "../src/audit";
import { createAuth } from "../src/auth";
import { createBetaInviteStore } from "../src/beta/invites";
import { type DeploymentConfig, loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import {
  accounts,
  betaInvites,
  sessions,
  userRoles,
  users,
  verifications,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `gsi-${randomUUID()}`;
const baseUrl = "http://localhost:3001";
const admin = "admin@example.test";

type Profile = { email: string; emailVerified: boolean };

/** What Google says about the person on this flow. The test sets it before each round trip. */
let profile: Profile = { email: "", emailVerified: true };
/** The verifier Google would demand, when a case is about PKCE; unset means "any". */
let requiredVerifier: string | undefined;
/** What the token exchange actually received, so the verifier can be inspected. */
const exchanges: { code: string; verifier: string }[] = [];

const guardedFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const raw =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : ((input as { url?: string } | null)?.url ?? String(input));
  if (raw === "https://oauth2.googleapis.com/token") {
    const body = typeof init?.body === "string" ? init.body : "";
    const form = new URLSearchParams(body);
    const code = form.get("code") ?? "";
    const verifier = form.get("code_verifier") ?? "";
    exchanges.push({ code, verifier });
    if (requiredVerifier !== undefined && verifier !== requiredVerifier)
      return new Response(JSON.stringify({ error: "invalid_grant" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    return new Response(
      JSON.stringify({
        access_token: `access-${code}`,
        refresh_token: `refresh-${code}`,
        expires_in: 3600,
        token_type: "Bearer",
        scope: "openid email profile",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  return guardedFetch(input as RequestInfo | URL, init);
}) as typeof globalThis.fetch;

afterEach(async () => {
  const people = await database
    .select({ id: users.id })
    .from(users)
    .where(sql`${users.email} like ${`${prefix}%`}`);
  const ids = people.map((row) => row.id);
  if (ids.length) {
    await database.delete(accounts).where(inArray(accounts.userId, ids));
    await database.delete(sessions).where(inArray(sessions.userId, ids));
    await database.delete(userRoles).where(inArray(userRoles.userId, ids));
  }
  await database.delete(users).where(sql`${users.email} like ${`${prefix}%`}`);
  await database
    .delete(betaInvites)
    .where(sql`${betaInvites.email} like ${`${prefix}%`}`);
  requiredVerifier = undefined;
});

afterAll(async () => {
  globalThis.fetch = guardedFetch;
  await database.$client.close();
});

function deploymentConfig(): DeploymentConfig {
  return loadConfig(
    testEnvironment({
      BETTER_AUTH_URL: baseUrl,
      GOOGLE_OAUTH_CLIENT_ID: "google-client-id",
      GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret",
      SIGNUP_INVITE_ONLY: "true",
      ACCOUNTS_IDENTITY_ONLY: "true",
      INITIAL_ADMIN_EMAILS: admin,
    }),
  );
}

type App = ReturnType<typeof createApp>;

function appFor(): {
  app: App;
  store: ReturnType<typeof createBetaInviteStore>;
} {
  const deployment = deploymentConfig();
  const store = createBetaInviteStore(database);
  /*
   * The provider's profile seam: Google answers from its own `getUserInfo` when the app asks. The
   * library checks `options.getUserInfo` first, so this is the same code path a provider takes.
   */
  const google = deployment.auth?.google as unknown as Record<string, unknown>;
  google.getUserInfo = async () => ({
    user: {
      name: "Convidado Google",
      email: profile.email,
      image: null,
      emailVerified: profile.emailVerified,
    },
    data: {
      sub: `sub-${profile.email}`,
      email: profile.email,
      email_verified: profile.emailVerified,
    },
  });
  const auth = createAuth(
    deployment,
    database,
    undefined,
    createAuditStore(database),
    {
      isInvited: (email) => store.isInvited(email),
      lookupInviteToken: (token) => store.checkToken(token),
      consumeInviteToken: (token, email) => store.consumeToken(token, email),
    },
  );
  /*
   * `betaInvites` is a late positional slot in `createApp` (server/src/app.ts:933), appended after
   * every optional store for the same reason the comment there gives. Filling the gap keeps this
   * test off the whole dependency graph it would otherwise have to build.
   */
  const args: unknown[] = [deployment, auth];
  while (args.length < 45) args.push(undefined);
  args[45] = store;
  return { app: createApp(...(args as never[])), store };
}

function namedCookies(response: Response): Map<string, string> {
  const all = new Map<string, string>();
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(";")[0] ?? "";
    const index = pair.indexOf("=");
    if (index > 0) all.set(pair.slice(0, index), pair.slice(index + 1));
  }
  return all;
}

let visitor = 0;

/** The authorization half: the real `/sign-in/social`, its cookies, and the state Google would echo. */
async function startGoogle(
  app: App,
  token?: string,
): Promise<{
  state: string;
  authorize: URL;
  cookies: string;
  inviteCookie: string;
}> {
  visitor += 1;
  const forwardedFor = `198.51.100.${visitor}`;
  let invite = "";
  if (token) {
    const read = await app.request(
      `${baseUrl}/api/auth/invite?token=${encodeURIComponent(token)}`,
      { headers: { "accept-language": "pt-BR" } },
    );
    expect(read.status, "the invitation link the screen opens").toBe(200);
    const setCookie = read.headers.getSetCookie().join("\n");
    expect(setCookie).toContain("openbot_beta_invite=");
    expect(setCookie.toLowerCase()).toContain("httponly");
    invite = namedCookies(read).get("openbot_beta_invite") ?? "";
  }
  const response = await app.request(`${baseUrl}/api/auth/sign-in/social`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: baseUrl,
      "x-forwarded-for": forwardedFor,
      ...(invite ? { cookie: `openbot_beta_invite=${invite}` } : {}),
    },
    body: JSON.stringify({ provider: "google", callbackURL: `${baseUrl}/` }),
  });
  expect(response.status, "the sign-in that opens Google").toBe(200);
  const body = (await response.json()) as { url?: string; redirect?: boolean };
  const authorize = new URL(body.url ?? "");
  /*
   * The provider is the real one, configured from GOOGLE_OAUTH_CLIENT_ID/SECRET: what it builds is
   * Google's authorization URL, with the callback this deployment mounts and PKCE.
   */
  expect(authorize.origin).toBe("https://accounts.google.com");
  expect(authorize.searchParams.get("redirect_uri")).toBe(
    `${baseUrl}/api/auth/callback/google`,
  );
  expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
  expect(authorize.searchParams.get("code_challenge") ?? "").not.toBe("");
  const state = authorize.searchParams.get("state") ?? "";
  expect(state).not.toBe("");
  const cookies = [
    ...response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0] ?? ""),
    invite && `openbot_beta_invite=${invite}`,
  ]
    .filter(Boolean)
    .join("; ");
  return { state, authorize, cookies, inviteCookie: invite };
}

/** The callback Google would redirect to, as the browser sends it: code, state and the cookies. */
async function callback(
  app: App,
  input: { state: string; cookies: string; code?: string },
): Promise<Response> {
  return app.request(
    `${baseUrl}/api/auth/callback/google?code=${encodeURIComponent(input.code ?? "code-ok")}&state=${encodeURIComponent(input.state)}`,
    {
      headers: {
        cookie: input.cookies,
        origin: baseUrl,
        "accept-language": "pt-BR",
      },
      redirect: "manual",
    },
  );
}

type AccountState = {
  users: number;
  accounts: number;
  providers: string[];
  sessions: number;
  roles: number;
  verified: boolean | null;
};

async function stateOf(email: string): Promise<AccountState> {
  const [row] = await database
    .select({ id: users.id, verified: users.emailVerified })
    .from(users)
    .where(eq(users.email, email));
  if (!row)
    return {
      users: 0,
      accounts: 0,
      providers: [],
      sessions: 0,
      roles: 0,
      verified: null,
    };
  const linked = await database
    .select({ providerId: accounts.providerId })
    .from(accounts)
    .where(eq(accounts.userId, row.id));
  const active = await database
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.userId, row.id));
  const roles = await database
    .select({ role: userRoles.role })
    .from(userRoles)
    .where(eq(userRoles.userId, row.id));
  return {
    users: 1,
    accounts: linked.length,
    providers: linked.map((account) => account.providerId).sort(),
    sessions: active.length,
    roles: roles.length,
    verified: row.verified,
  };
}

async function invitation(email: string) {
  const [row] = await database
    .select({
      usedAt: betaInvites.usedAt,
      expiresAt: betaInvites.tokenExpiresAt,
      hash: betaInvites.tokenHash,
    })
    .from(betaInvites)
    .where(eq(betaInvites.email, email));
  return row;
}

/** An account that already exists with another provider, as Admin › People creates one. */
async function localAccount(email: string, verified: boolean) {
  const id = randomUUID();
  await database
    .insert(users)
    .values({ id, email, name: "Pessoa Local", emailVerified: verified });
  await database.insert(accounts).values({
    id: randomUUID(),
    userId: id,
    accountId: id,
    providerId: "credential",
    password: "not-used-by-this-test",
  });
  return id;
}

test("a listed, verified Google address creates the guest account, spends the invitation and gets no role", async () => {
  const email = `${prefix}-guest@example.test`;
  const { app, store } = appFor();
  const invite = await store.createTokenInvite({ email, invitedBy: admin });
  profile = { email, emailVerified: true };

  const started = await startGoogle(app, invite.token);
  const response = await callback(app, started);

  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(`${baseUrl}/`);
  expect(await stateOf(email)).toEqual({
    users: 1,
    accounts: 1,
    providers: ["google"],
    sessions: 1,
    roles: 0,
    verified: true,
  });
  const row = await invitation(email);
  expect(row?.usedAt).toBeInstanceOf(Date);
  expect(row?.hash).not.toBeNull();
});

test("an address outside the list is refused before any row exists", async () => {
  const email = `${prefix}-outside@example.test`;
  const { app } = appFor();
  profile = { email, emailVerified: true };

  const started = await startGoogle(app);
  const response = await callback(app, started);

  expect(response.status).toBe(403);
  expect(await response.text()).toContain("beta fechada");
  expect(await stateOf(email)).toEqual({
    users: 0,
    accounts: 0,
    providers: [],
    sessions: 0,
    roles: 0,
    verified: null,
  });
});

test("an invitation for one address does not admit the address Google reports", async () => {
  const invited = `${prefix}-invited@example.test`;
  const reported = `${prefix}-reported@example.test`;
  const { app, store } = appFor();
  const invite = await store.createTokenInvite({
    email: invited,
    invitedBy: admin,
  });
  profile = { email: reported, emailVerified: true };

  const started = await startGoogle(app, invite.token);
  const response = await callback(app, started);

  expect(response.status).toBe(403);
  expect(await stateOf(reported)).toEqual({
    users: 0,
    accounts: 0,
    providers: [],
    sessions: 0,
    roles: 0,
    verified: null,
  });
  // The refusal did not spend the invitation it was not for.
  expect((await invitation(invited))?.usedAt).toBeNull();
});

test("an unverified Google address is refused even with a valid invitation", async () => {
  const email = `${prefix}-unverified@example.test`;
  const { app, store } = appFor();
  const invite = await store.createTokenInvite({ email, invitedBy: admin });
  profile = { email, emailVerified: false };

  const started = await startGoogle(app, invite.token);
  const response = await callback(app, started);

  expect(response.status).toBe(403);
  expect(await stateOf(email)).toEqual({
    users: 0,
    accounts: 0,
    providers: [],
    sessions: 0,
    roles: 0,
    verified: null,
  });
  expect((await invitation(email))?.usedAt).toBeNull();
});

test("an expired invitation creates no account through Google either", async () => {
  /*
   * THE LINK'S RULE IS THE LIST'S RULE (CEO, 24/11). The screen already refused the dead link; Google
   * still created the account, because the gate only looked the address up.
   */
  const email = `${prefix}-expired@example.test`;
  const { app, store } = appFor();
  const invite = await store.createTokenInvite({
    email,
    invitedBy: admin,
    ttlMs: -1_000,
  });
  profile = { email, emailVerified: true };

  const read = await app.request(
    `${baseUrl}/api/auth/invite?token=${encodeURIComponent(invite.token)}`,
    { headers: { "accept-language": "pt-BR" } },
  );
  expect(read.status).toBe(410);
  const response = await callback(app, await startGoogle(app));

  expect(response.status).toBe(403);
  expect((await stateOf(email)).users).toBe(0);
  expect((await stateOf(email)).accounts).toBe(0);
  expect((await stateOf(email)).sessions).toBe(0);
  expect((await invitation(email))?.usedAt).toBeNull();
});

test("a spent invitation does not create a second account once the first is gone", async () => {
  const email = `${prefix}-gone@example.test`;
  const { app, store } = appFor();
  const invite = await store.createTokenInvite({ email, invitedBy: admin });
  expect(await store.consumeToken(invite.token, email)).toBe(true);
  profile = { email, emailVerified: true };

  const response = await callback(app, await startGoogle(app));

  expect(response.status).toBe(403);
  expect((await stateOf(email)).users).toBe(0);
});

test("an address the administrator put on the list by hand has no link and stays invited", async () => {
  const email = `${prefix}-by-hand@example.test`;
  const { app, store } = appFor();
  await store.addMany(admin, [email]);
  profile = { email, emailVerified: true };

  const response = await callback(app, await startGoogle(app));

  expect(response.status).toBe(302);
  expect((await stateOf(email)).users).toBe(1);
  expect((await stateOf(email)).roles).toBe(0);
});

test("a spent invitation signs the same guest in again, without a second account", async () => {
  const email = `${prefix}-spent@example.test`;
  const { app, store } = appFor();
  const invite = await store.createTokenInvite({ email, invitedBy: admin });
  profile = { email, emailVerified: true };

  const first = await startGoogle(app, invite.token);
  expect((await callback(app, first)).status).toBe(302);
  expect((await invitation(email))?.usedAt).toBeInstanceOf(Date);

  // The same person, later: no invitation cookie, Google says the same verified address.
  const second = await startGoogle(app);
  const response = await callback(app, second);

  expect(response.status).toBe(302);
  expect(await stateOf(email)).toEqual({
    users: 1,
    accounts: 1,
    providers: ["google"],
    sessions: 2,
    roles: 0,
    verified: true,
  });
});

test("an existing verified local account is linked to Google", async () => {
  const email = `${prefix}-local@example.test`;
  const { app } = appFor();
  await localAccount(email, true);
  profile = { email, emailVerified: true };

  const started = await startGoogle(app);
  const response = await callback(app, started);

  expect(response.status).toBe(302);
  expect(await stateOf(email)).toEqual({
    users: 1,
    accounts: 2,
    providers: ["credential", "google"],
    sessions: 1,
    roles: 0,
    verified: true,
  });
});

test("an existing unverified local account is not linked to Google", async () => {
  const email = `${prefix}-local-unverified@example.test`;
  const { app } = appFor();
  await localAccount(email, false);
  profile = { email, emailVerified: true };

  const started = await startGoogle(app);
  const response = await callback(app, started);

  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(
    `${baseUrl}/api/auth/error?error=account_not_linked`,
  );
  expect(await stateOf(email)).toEqual({
    users: 1,
    accounts: 1,
    providers: ["credential"],
    sessions: 0,
    roles: 0,
    verified: false,
  });
});

test("an existing account is not linked to a different address Google reports", async () => {
  const existing = `${prefix}-existing@example.test`;
  const other = `${prefix}-different@example.test`;
  const { app } = appFor();
  await localAccount(existing, true);
  profile = { email: other, emailVerified: true };

  const started = await startGoogle(app);
  const response = await callback(app, started);

  expect(response.status).toBe(403);
  expect(await stateOf(existing)).toEqual({
    users: 1,
    accounts: 1,
    providers: ["credential"],
    sessions: 0,
    roles: 0,
    verified: true,
  });
  expect((await stateOf(other)).users).toBe(0);
});

test("a tampered state is refused before the code exchange", async () => {
  const email = `${prefix}-state@example.test`;
  const { app, store } = appFor();
  const invite = await store.createTokenInvite({ email, invitedBy: admin });
  profile = { email, emailVerified: true };

  const started = await startGoogle(app, invite.token);
  const tampered = `${started.state.slice(0, -1)}${started.state.endsWith("A") ? "B" : "A"}`;
  const before = exchanges.length;
  const response = await callback(app, { ...started, state: tampered });

  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(
    `${baseUrl}/api/auth/error?error=state_mismatch`,
  );
  expect(exchanges.length, "nothing was exchanged").toBe(before);
  expect((await stateOf(email)).users).toBe(0);
});

test("a tampered code verifier is caught at the exchange and no account is created", async () => {
  const email = `${prefix}-pkce@example.test`;
  const { app, store } = appFor();
  const invite = await store.createTokenInvite({ email, invitedBy: admin });
  profile = { email, emailVerified: true };

  const started = await startGoogle(app, invite.token);
  const stored = await database
    .select({ id: verifications.id, value: verifications.value })
    .from(verifications)
    .where(eq(verifications.identifier, `auth-state:${started.state}`));
  const value = JSON.parse(stored[0]?.value ?? "{}") as {
    codeVerifier?: string;
  };
  const verifier = value.codeVerifier ?? "";
  expect(verifier).not.toBe("");
  /*
   * Google compares the verifier with the challenge the authorization carried. The stub does the
   * same: it only accepts the verifier the flow minted. Tampering the stored state is what a broken
   * or rewritten state store does, and the exchange has to catch it.
   */
  requiredVerifier = verifier;
  await database
    .update(verifications)
    .set({
      value: JSON.stringify({
        ...value,
        codeVerifier: `${verifier.slice(0, -4)}AAAA`,
      }),
    })
    .where(eq(verifications.id, stored[0]?.id ?? ""));

  const before = exchanges.length;
  const response = await callback(app, started);

  expect(exchanges.length).toBe(before + 1);
  expect(exchanges[before]?.verifier).not.toBe(verifier);
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(
    `${baseUrl}/api/auth/error?error=invalid_code`,
  );
  expect((await stateOf(email)).users).toBe(0);
});

test("the untouched flow sends the verifier the state minted", async () => {
  const email = `${prefix}-pkce-ok@example.test`;
  const { app, store } = appFor();
  const invite = await store.createTokenInvite({ email, invitedBy: admin });
  profile = { email, emailVerified: true };

  const started = await startGoogle(app, invite.token);
  const stored = await database
    .select({ value: verifications.value })
    .from(verifications)
    .where(eq(verifications.identifier, `auth-state:${started.state}`));
  const verifier = (
    JSON.parse(stored[0]?.value ?? "{}") as { codeVerifier?: string }
  ).codeVerifier;
  requiredVerifier = verifier;
  const before = exchanges.length;
  const response = await callback(app, started);

  expect(response.status).toBe(302);
  expect(exchanges[before]?.verifier).toBe(verifier ?? "");
  expect((await stateOf(email)).users).toBe(1);
});
