import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { groupOf } from "../src/auth/consent-page";
import type { AuthService, RoleRepository } from "../src/auth/guards";
import { createRequireIdentity, createRequireUser } from "../src/auth/guards";
import {
  createOAuthProvider,
  OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  OAUTH_SCOPES,
} from "../src/auth/oauth";
import type { OAuthStore } from "../src/auth/oauth-store";

const PERSON = {
  id: "person-1",
  email: "person@example.test",
  name: "Person",
  role: "user" as const,
};

const REDIRECT = "http://127.0.0.1:4321/callback";
const CLIENT = "openbot-desktop-oauth";

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
}

function memoryStore(clock: () => Date): OAuthStore {
  const rows = new Map<string, { value: unknown; expiresAt: Date }>();
  return {
    async put(id, value, expiresAt) {
      rows.set(id, { value, expiresAt });
    },
    async take(id) {
      const row = rows.get(id);
      rows.delete(id);
      if (!row || row.expiresAt.getTime() <= clock().getTime()) return null;
      return row;
    },
    async get(id) {
      const row = rows.get(id);
      if (!row) return null;
      if (row.expiresAt.getTime() <= clock().getTime()) {
        rows.delete(id);
        return null;
      }
      return row;
    },
    async remove(id) {
      rows.delete(id);
    },
  };
}

function harness(
  options: {
    rateLimit?: (
      endpoint: "authorize" | "token" | "revoke",
      caller: string,
    ) => boolean;
    /** Whether the person has been removed (#448, review point 2). */
    isRevoked?: () => boolean;
  } = {},
) {
  let now = Date.UTC(2026, 10, 18, 12, 0, 0);
  const clock = () => new Date(now);
  type SessionUser = {
    id: string;
    email: string;
    name?: string | null;
    role?: "admin" | "user";
  };
  let session: { user: SessionUser } | null = { user: PERSON };
  let signedOut = 0;
  const store = memoryStore(clock);
  const oauth = createOAuthProvider({
    store,
    getSession: async () => session,
    signOut: async () => {
      session = null;
      signedOut += 1;
      return new Response(null, {
        headers: { "set-cookie": "session=; Max-Age=0; Path=/" },
      });
    },
    loadActor: async (id) => (id === PERSON.id ? PERSON : null),
    /*
     * The person themselves, role or no role (#448). The default harness is a normal user, so the
     * identity load answers the same person; the guest tests below override it.
     */
    loadIdentity: async (id) => (id === PERSON.id ? PERSON : null),
    // A confirmed address, which the identity grant requires of a role-less person (#448).
    isVerified: async (id) => id === PERSON.id,
    // Nobody removed, which is the ordinary case; the removal tests below override it.
    isRevoked: async () => options.isRevoked?.() ?? false,
    // This harness has guest accounts, which is what the identity grant belongs to (#448).
    guests: true,
    organizations: {
      ownFor: async (id) => (id === PERSON.id ? "org-a" : null),
      isMember: async (id, organizationId) =>
        id === PERSON.id && organizationId === "org-a",
    },
    baseUrl: "http://127.0.0.1:3010",
    productName: "Turno",
    now: clock,
    rateLimit: options.rateLimit,
  });

  const auth = {
    handler: () => new Response(null, { status: 501 }),
    api: { getSession: async () => null },
  } as unknown as AuthService;
  const roles: RoleRepository = { rolesForUser: async () => ["user"] };
  const requireUser = createRequireUser(auth, roles);
  const requireIdentity = createRequireIdentity(auth, roles);

  const app = new Hono<{
    Variables: import("../src/auth/guards").AppVariables;
  }>();
  app.use("/api/*", oauth.middleware);
  app.route("/api/auth/oauth2", oauth.routes);
  app.get("/.well-known/oauth-authorization-server/api/auth", oauth.metadata);
  app.get("/api/me", requireIdentity, (context) => {
    // The real route omits `role` for an identity rather than nulling it (#448, CONTRATO-TELA).
    const actor = context.var.actor;
    const identity = context.var.identity;
    const person = actor ?? identity;
    if (!person)
      return context.json({ error: "Authentication required." }, 401);
    return context.json({
      user: actor ? { ...actor } : { ...identity },
      organizationId: context.var.organizationId ?? null,
    });
  });
  app.get("/api/tasks", requireUser, (context) =>
    context.json({ tasks: [], user: context.var.actor }),
  );
  app.get("/api/attachments/:attachmentId", requireUser, (context) =>
    context.json({ id: context.req.param("attachmentId") }),
  );
  app.get("/api/runtime/info", requireUser, (context) =>
    context.json({ info: true }),
  );
  app.post("/api/runtime/agent/run", requireUser, (context) =>
    context.json({ started: true }),
  );
  app.get("/api/intelligence/client/websocket", requireUser, (context) =>
    context.json({ socket: true }),
  );
  app.get(
    "/api/v2/organizations/:organizationId/deployment",
    requireUser,
    (context) =>
      context.json({
        edition: "company",
        organizationId: context.var.organizationId ?? null,
      }),
  );
  app.get("/api/v2/me", requireUser, (context) =>
    context.json({ organizationId: context.var.organizationId ?? null }),
  );
  // Reached only without a bearer: an app token must not carry these account actions.
  app.all("/api/auth/*", (context) => context.json({ reached: true }));
  app.get("/api/me/model-settings", requireUser, (context) =>
    context.json({ model: "none" }),
  );
  app.put("/api/me/model-settings", requireUser, (context) =>
    context.json({ saved: true }),
  );
  app.get("/api/secrets", requireUser, (context) =>
    context.json({ secrets: [] }),
  );
  app.post("/api/secrets", requireUser, (context) =>
    context.json({ saved: true }),
  );
  app.post("/api/mobile/pairing", requireUser, (context) =>
    context.json({ code: "pair" }),
  );
  app.post("/api/admin/credentials", requireUser, (context) =>
    context.json({ saved: true }),
  );

  return {
    app,
    oauth,
    clock,
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
    setSession: (value: { user: SessionUser } | null) => {
      session = value;
    },
    signedOutTimes: () => signedOut,
  };
}

type Harness = ReturnType<typeof harness>;
type TestApp = Harness["app"];

function authorizeUrl(input: {
  challenge: string;
  scopes?: string[];
  redirect?: string;
  clientId?: string;
  state?: string;
  omitChallenge?: boolean;
  omitS256?: boolean;
}): string {
  const url = new URL("http://127.0.0.1:3010/api/auth/oauth2/authorize");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId ?? CLIENT);
  url.searchParams.set("redirect_uri", input.redirect ?? REDIRECT);
  url.searchParams.set("scope", (input.scopes ?? ["people:read"]).join(" "));
  url.searchParams.set("state", input.state ?? "state-1");
  if (!input.omitChallenge)
    url.searchParams.set("code_challenge", input.challenge);
  if (!input.omitS256) url.searchParams.set("code_challenge_method", "S256");
  return url.href;
}

async function approve(app: TestApp, url: string): Promise<string> {
  const started = await app.request(url);
  expect(started.status).toBe(302);
  const consent = new URL(started.headers.get("location") ?? "");
  if (consent.pathname !== "/api/auth/oauth2/consent")
    throw new Error(`expected a consent request, got ${consent.href}`);
  const request = consent.searchParams.get("request");
  const page = await app.request(
    `${consent.pathname}?request=${encodeURIComponent(request ?? "")}`,
  );
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("Allow");
  const answer = await app.request("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      request: request ?? "",
      decision: "allow",
    }).toString(),
  });
  expect(answer.status).toBe(302);
  const callback = new URL(answer.headers.get("location") ?? "");
  expect(callback.origin + callback.pathname).toBe(REDIRECT);
  expect(callback.searchParams.get("error")).toBeNull();
  return callback.searchParams.get("code") ?? "";
}

async function codeFor(
  app: TestApp,
  scopes: string[] = ["people:read"],
  options: { state?: string } = {},
): Promise<{ code: string; verifier: string; challenge: string }> {
  const pair = pkce();
  const code = await approve(
    app,
    authorizeUrl({ challenge: pair.challenge, scopes, ...options }),
  );
  return { code, verifier: pair.verifier, challenge: pair.challenge };
}

async function consentPage(
  app: TestApp,
  clientId: string,
  acceptLanguage: string,
): Promise<string> {
  const pair = pkce();
  const started = await app.request(
    authorizeUrl({
      challenge: pair.challenge,
      clientId,
      scopes: ["people:read"],
    }),
    { headers: { "accept-language": acceptLanguage } },
  );
  expect(started.status).toBe(302);
  const consent = new URL(started.headers.get("location") ?? "");
  expect(consent.pathname).toBe("/api/auth/oauth2/consent");
  const page = await app.request(
    `${consent.pathname}?request=${encodeURIComponent(consent.searchParams.get("request") ?? "")}`,
    { headers: { "accept-language": acceptLanguage } },
  );
  expect(page.status).toBe(200);
  return page.text();
}

async function exchange(
  app: TestApp,
  input: {
    code: string;
    verifier: string;
    redirect?: string;
    clientId?: string;
  },
): Promise<Response> {
  return app.request("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: input.redirect ?? REDIRECT,
      client_id: input.clientId ?? CLIENT,
      code_verifier: input.verifier,
    }).toString(),
  });
}

async function refresh(
  app: TestApp,
  refreshToken: string,
  clientId = CLIENT,
): Promise<Response> {
  return app.request("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
    }).toString(),
  });
}

async function tokenFor(
  app: TestApp,
  scopes: string[],
): Promise<{ access: string; refresh?: string }> {
  const { code, verifier } = await codeFor(app, scopes);
  const response = await exchange(app, { code, verifier });
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    access_token: string;
    refresh_token?: string;
  };
  return { access: body.access_token, refresh: body.refresh_token };
}

function bearer(token: string, organization?: string): HeadersInit {
  return {
    authorization: `Bearer ${token}`,
    ...(organization ? { "OpenBot-Organization": organization } : {}),
  };
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

describe("the app authorization server", () => {
  test("metadata names the contract's endpoints and loopback-only PKCE", async () => {
    const { app } = harness();
    const response = await app.request(
      "http://127.0.0.1:3010/.well-known/oauth-authorization-server/api/auth",
    );
    expect(response.status).toBe(200);
    const body = await json(response);
    expect(body.issuer).toBe("http://127.0.0.1:3010/api/auth");
    expect(body.authorization_endpoint).toBe(
      "http://127.0.0.1:3010/api/auth/oauth2/authorize",
    );
    expect(body.token_endpoint).toBe(
      "http://127.0.0.1:3010/api/auth/oauth2/token",
    );
    expect(body.revocation_endpoint).toBe(
      "http://127.0.0.1:3010/api/auth/oauth2/revoke",
    );
    expect(body.code_challenge_methods_supported).toEqual(["S256"]);
    expect(body.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(body.grant_types_supported).toEqual([
      "authorization_code",
      "refresh_token",
    ]);
    expect(body.scopes_supported).toContain("offline_access");
    expect(body.scopes_supported).toContain("people:read");
    expect(body.scopes_supported).toContain("conversations:write");
  });

  test("an unknown client and a redirect that is not a loopback callback are refused without redirecting", async () => {
    const { app } = harness();
    const pair = pkce();
    for (const url of [
      authorizeUrl({ challenge: pair.challenge, clientId: "someone-else" }),
      authorizeUrl({
        challenge: pair.challenge,
        redirect: "http://localhost:4321/callback",
      }),
      authorizeUrl({
        challenge: pair.challenge,
        redirect: "https://127.0.0.1:4321/callback",
      }),
      authorizeUrl({
        challenge: pair.challenge,
        redirect: "http://127.0.0.1:4321/elsewhere",
      }),
      authorizeUrl({
        challenge: pair.challenge,
        redirect: "https://evil.example/callback",
      }),
    ]) {
      const response = await app.request(url);
      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
    }
  });

  test("loopback on any port is accepted, and a missing S256 challenge is sent back as an error", async () => {
    const { app } = harness();
    const pair = pkce();
    const accepted = await app.request(
      authorizeUrl({
        challenge: pair.challenge,
        redirect: "http://[::1]:5555/callback",
      }),
    );
    expect(accepted.status).toBe(302);
    expect(accepted.headers.get("location")).toContain(
      "/api/auth/oauth2/consent",
    );

    const refused = await app.request(
      authorizeUrl({ challenge: pair.challenge, omitChallenge: true }),
    );
    expect(refused.status).toBe(302);
    const callback = new URL(refused.headers.get("location") ?? "");
    expect(callback.searchParams.get("error")).toBe("invalid_request");
    expect(callback.searchParams.get("state")).toBe("state-1");
  });

  test("authorize needs a signed-in person with an admitted account", async () => {
    const { app, setSession } = harness();
    setSession(null);
    const pair = pkce();
    const response = await app.request(
      authorizeUrl({ challenge: pair.challenge }),
    );
    expect(response.status).toBe(302);
    const signIn = new URL(response.headers.get("location") ?? "");
    expect(signIn.pathname).toBe("/sign");
    expect(signIn.searchParams.get("returnTo")).toContain(
      "/api/auth/oauth2/authorize?",
    );

    setSession({ user: { id: "someone-removed", email: "gone@example.test" } });
    const refused = await app.request(
      authorizeUrl({ challenge: pair.challenge }),
    );
    expect(refused.status).toBe(403);
  });

  test("the setup window's provider hint reaches /sign only for google and microsoft", async () => {
    const { app, setSession } = harness();
    setSession(null);
    const pair = pkce();
    for (const [provider, expected] of [
      ["google", "google"],
      ["microsoft", "microsoft"],
      [undefined, null],
      ["okta", null],
      ["Google", null],
    ] as const) {
      const url = new URL(authorizeUrl({ challenge: pair.challenge }));
      if (provider) url.searchParams.set("provider", provider);
      const response = await app.request(url.href);
      expect(response.status).toBe(302);
      const signIn = new URL(response.headers.get("location") ?? "");
      expect(signIn.pathname).toBe("/sign");
      expect(signIn.searchParams.get("provider")).toBe(expected);
      // The hint never changes the authorization request the sign-in returns to.
      expect(signIn.searchParams.get("returnTo")).toContain(
        "/api/auth/oauth2/authorize?",
      );
    }
  });

  test("the consent page speaks pt-BR and en and names only Turno", async () => {
    const { app } = harness();
    const cases = [
      [
        "openbot-desktop-oauth",
        "pt-BR",
        "Conectar o Turno para Mac à sua conta",
        "Turno para Mac",
      ],
      [
        "openbot-mobile",
        "pt-BR",
        "Conectar o Turno para celular à sua conta",
        "Turno para celular",
      ],
      ["openbot-cli", "pt-BR", "Conectar o Turno CLI à sua conta", "Turno CLI"],
      [
        "openbot-desktop-oauth",
        "en-US",
        "Connect Turno for Mac to your account",
        "Turno for Mac",
      ],
    ] as const;
    for (const [clientId, language, title, name] of cases) {
      const page = await consentPage(app, clientId, language);
      expect(page).toContain(`<title>${title}</title>`);
      expect(page).toContain(name);
      expect(page).not.toMatch(/OpenBot|CopilotKit/);
      expect(page).toContain(language === "pt-BR" ? "Permitir" : "Allow");
    }
  });

  test("the consent page shows the account and a few plain groups, with the raw scopes folded away", async () => {
    const { app } = harness();
    const pair = pkce();
    const scopes = [...OAUTH_SCOPES];
    const started = await app.request(
      authorizeUrl({ challenge: pair.challenge, scopes }),
    );
    const consent = new URL(started.headers.get("location") ?? "");
    const page = await app.request(
      `${consent.pathname}?request=${encodeURIComponent(consent.searchParams.get("request") ?? "")}`,
      { headers: { "accept-language": "pt-BR" } },
    );
    const html = await page.text();
    // Who is signed in, and a way out of it.
    expect(html).toContain("person@example.test");
    expect(html).toContain(">Person<");
    expect(html).toContain("Não é você? Trocar de conta");
    expect(html).toContain('action="/api/auth/oauth2/switch"');
    // The 82 scopes read as 4 to 6 plain groups, each with an icon; the raw scopes are only in the fold.
    const groups = html.match(/<li><span class="icon"/g) ?? [];
    expect(groups.length).toBeGreaterThanOrEqual(4);
    expect(groups.length).toBeLessThanOrEqual(6);
    expect(html).not.toContain("Outros recursos");
    expect(html).toContain(`Ver as ${scopes.length} permissões técnicas`);
    const fold = html.split("<details>")[1] ?? "";
    for (const scope of scopes) expect(fold).toContain(`<code>${scope}</code>`);
    expect(html.split("<details>")[0]).not.toContain("<code>");
    // Both ways to answer, and the app's own icon, with nothing loaded from outside.
    expect(html).toContain('name="decision" value="allow"');
    expect(html).toContain('name="decision" value="deny"');
    expect(html).toContain('aria-label="Turno"');
    expect(html).toContain("prefers-color-scheme: dark");
    expect(html).not.toMatch(/<script|<link|src=|href=|@import|https?:/);
    expect(page.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
  });

  test("every scope the app asks for belongs to a plain group", () => {
    for (const scope of OAUTH_SCOPES) expect(groupOf(scope)).not.toBe("other");
  });

  test("Not you? signs the person out and sends them back to sign in on the same request", async () => {
    const harnessed = harness();
    const { app } = harnessed;
    const pair = pkce();
    const started = await app.request(
      authorizeUrl({ challenge: pair.challenge, scopes: ["people:read"] }),
    );
    const request =
      new URL(started.headers.get("location") ?? "").searchParams.get(
        "request",
      ) ?? "";
    const switched = await app.request("/api/auth/oauth2/switch", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ request }),
    });
    expect(switched.status).toBe(302);
    expect(harnessed.signedOutTimes()).toBe(1);
    expect(switched.headers.get("set-cookie")).toContain("Max-Age=0");
    const back = new URL(switched.headers.get("location") ?? "");
    expect(back.pathname).toBe("/sign");
    const again = new URL(
      back.searchParams.get("returnTo") ?? "",
      "http://127.0.0.1:3010",
    );
    expect(again.pathname).toBe("/api/auth/oauth2/authorize");
    expect(again.searchParams.get("client_id")).toBe(CLIENT);
    expect(again.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(again.searchParams.get("scope")).toBe("people:read");
    expect(again.searchParams.get("state")).toBe("state-1");
    expect(again.searchParams.get("code_challenge")).toBe(pair.challenge);
    // The old request is spent: it cannot be answered a second time.
    const stale = await app.request("/api/auth/oauth2/switch", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ request }),
    });
    expect(stale.status).toBe(400);
  });

  test("consent is asked once for an app and again only for a new scope", async () => {
    const { app } = harness();
    const pair = pkce();
    const first = await app.request(
      authorizeUrl({ challenge: pair.challenge, scopes: ["people:read"] }),
    );
    expect(first.status).toBe(302);
    expect(first.headers.get("location")).toContain("/consent?request=");

    const code = await approve(
      app,
      authorizeUrl({ challenge: pair.challenge, scopes: ["people:read"] }),
    );
    expect(code).not.toBe("");

    const second = await app.request(
      authorizeUrl({ challenge: pair.challenge, scopes: ["people:read"] }),
    );
    expect(second.status).toBe(302);
    const secondCallback = new URL(second.headers.get("location") ?? "");
    expect(secondCallback.pathname).toBe("/callback");
    expect(secondCallback.searchParams.get("code")).toBeTruthy();

    const third = await app.request(
      authorizeUrl({
        challenge: pair.challenge,
        scopes: ["people:read", "tasks:read"],
      }),
    );
    expect(third.status).toBe(302);
    expect(third.headers.get("location")).toContain("/consent?request=");
  });

  test("a wrong verifier answers invalid_grant and burns the code", async () => {
    const { app } = harness();
    const pair = pkce();
    const code = await approve(
      app,
      authorizeUrl({ challenge: pair.challenge }),
    );

    const wrong = await exchange(app, {
      code,
      verifier: `${pair.verifier}x`,
    });
    expect(wrong.status).toBe(400);
    expect((await json(wrong)).error).toBe("invalid_grant");

    const retry = await exchange(app, { code, verifier: pair.verifier });
    expect(retry.status).toBe(400);
    expect((await json(retry)).error).toBe("invalid_grant");
  });

  test("a code is exchanged once for an access token and a rotating refresh token", async () => {
    const { app } = harness();
    const { code, verifier } = await codeFor(app, [
      "people:read",
      "offline_access",
    ]);
    const first = await exchange(app, { code, verifier });
    expect(first.status).toBe(200);
    const granted = (await first.json()) as {
      access_token: string;
      refresh_token: string;
      token_type: string;
      expires_in: number;
      scope: string;
    };
    expect(granted.access_token.startsWith("oba_")).toBe(true);
    expect(granted.refresh_token.startsWith("obr_")).toBe(true);
    expect(granted.token_type).toBe("Bearer");
    expect(granted.expires_in).toBe(OAUTH_ACCESS_TOKEN_TTL_SECONDS);
    expect(granted.scope).toBe("people:read offline_access");

    const reuse = await exchange(app, { code, verifier });
    expect(reuse.status).toBe(400);
    expect((await json(reuse)).error).toBe("invalid_grant");

    const rotated = await refresh(app, granted.refresh_token);
    expect(rotated.status).toBe(200);
    const second = (await rotated.json()) as {
      access_token: string;
      refresh_token: string;
    };
    expect(second.refresh_token).not.toBe(granted.refresh_token);
    expect(second.access_token).not.toBe(granted.access_token);
    expect(
      (await app.request("/api/me", { headers: bearer(second.access_token) }))
        .status,
    ).toBe(200);

    const oldAgain = await refresh(app, granted.refresh_token);
    expect(oldAgain.status).toBe(400);
    expect((await json(oldAgain)).error).toBe("invalid_grant");
  });

  test("without offline_access no refresh token is issued", async () => {
    const { app } = harness();
    const { code, verifier } = await codeFor(app, ["people:read"]);
    const response = await exchange(app, { code, verifier });
    expect(response.status).toBe(200);
    const granted = (await response.json()) as {
      access_token: string;
      refresh_token?: string;
    };
    expect(granted.refresh_token).toBeUndefined();
    const attempted = await refresh(app, granted.access_token);
    expect(attempted.status).toBe(400);
    expect((await json(attempted)).error).toBe("invalid_grant");
  });

  test("revocation ends an access or refresh token and answers 200 for anything", async () => {
    const { app } = harness();
    const { access, refresh: refreshToken } = await tokenFor(app, [
      "people:read",
      "offline_access",
    ]);
    expect(
      (await app.request("/api/me", { headers: bearer(access) })).status,
    ).toBe(200);

    const revoked = await app.request("/api/auth/oauth2/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: access }).toString(),
    });
    expect(revoked.status).toBe(200);
    expect(
      (await app.request("/api/me", { headers: bearer(access) })).status,
    ).toBe(401);

    const unknown = await app.request("/api/auth/oauth2/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: "oba_nothing" }).toString(),
    });
    expect(unknown.status).toBe(200);

    await app.request("/api/auth/oauth2/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken ?? "" }).toString(),
    });
    expect((await refresh(app, refreshToken ?? "")).status).toBe(400);
  });

  test("a bearer is the person's session on every API route", async () => {
    const { app } = harness();
    const { access } = await tokenFor(app, ["tasks:read"]);

    for (const path of [
      "/api/me",
      "/api/tasks",
      "/api/runtime/info",
      "/api/attachments/file-1",
      "/api/v2/me",
    ]) {
      const response = await app.request(path, { headers: bearer(access) });
      expect(response.status).toBe(200);
    }

    // No token, no session: the ordinary guard still refuses.
    expect((await app.request("/api/tasks")).status).toBe(401);

    // A token that carries only the refresh grant's scope is not a way in.
    const { access: offlineOnly } = await tokenFor(app, ["offline_access"]);
    expect(
      (await app.request("/api/tasks", { headers: bearer(offlineOnly) }))
        .status,
    ).toBe(403);
  });

  test("account actions are refused even with a valid app token", async () => {
    const { app } = harness();
    const { access } = await tokenFor(app, ["people:read", "tasks:read"]);

    for (const [method, path] of [
      ["GET", "/api/auth/get-session"],
      ["POST", "/api/auth/change-password"],
      ["POST", "/api/me/model-settings"],
      ["PUT", "/api/me/model-settings"],
      ["POST", "/api/secrets"],
      ["POST", "/api/mobile/pairing"],
      ["POST", "/api/admin/credentials"],
    ] as const) {
      const response = await app.request(path, {
        method,
        headers: bearer(access),
      });
      expect(response.status).toBe(403);
      expect((await json(response)).error).toBe("insufficient_scope");
    }

    // The harmless reads on those same prefixes still pass.
    expect(
      (await app.request("/api/me/model-settings", { headers: bearer(access) }))
        .status,
    ).toBe(200);
    expect(
      (await app.request("/api/secrets", { headers: bearer(access) })).status,
    ).toBe(200);
  });

  test("authorize, token and revoke are throttled per caller", async () => {
    const { app } = harness({
      rateLimit: (endpoint) => endpoint !== "authorize",
    });
    const pair = pkce();
    const authorize = await app.request(
      authorizeUrl({ challenge: pair.challenge }),
    );
    expect(authorize.status).toBe(429);

    const token = await app.request("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: "x",
        redirect_uri: REDIRECT,
        client_id: CLIENT,
        code_verifier: pair.verifier,
      }).toString(),
    });
    expect(token.status).not.toBe(429);

    const { app: throttled } = harness({
      rateLimit: (endpoint) => endpoint !== "token",
    });
    const refusedToken = await throttled.request("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "grant_type=authorization_code",
    });
    expect(refusedToken.status).toBe(429);
    expect((await json(refusedToken)).error).toBe("temporarily_unavailable");
  });

  test("the organization comes from the address or the header, and a non-member gets not found", async () => {
    const { app } = harness();
    // A sign-in to a server: this test is about organisations, not about the identity-only grant
    // that #391 added, which deliberately reaches no organisation's routes.
    const { access } = await tokenFor(app, ["conversations:read"]);

    const own = await app.request("/api/me", { headers: bearer(access) });
    expect(own.status).toBe(200);
    expect((await json(own)).organizationId).toBe("org-a");

    const named = await app.request("/api/me", {
      headers: bearer(access, "org-a"),
    });
    expect(named.status).toBe(200);
    expect((await json(named)).organizationId).toBe("org-a");

    const stranger = await app.request("/api/me", {
      headers: bearer(access, "org-b"),
    });
    expect(stranger.status).toBe(404);
    expect((await json(stranger)).error).toBe("Organization not found.");

    const inPath = await app.request("/api/v2/organizations/org-a/deployment", {
      headers: bearer(access),
    });
    expect(inPath.status).toBe(200);
    expect((await json(inPath)).organizationId).toBe("org-a");

    const pathStranger = await app.request(
      "/api/v2/organizations/org-b/deployment",
      { headers: bearer(access) },
    );
    expect(pathStranger.status).toBe(404);
  });

  test("an access token and a code stop working after their own lifetime", async () => {
    const { app, advance } = harness();
    const { access, refresh: refreshToken } = await tokenFor(app, [
      "people:read",
      "offline_access",
    ]);
    advance((OAUTH_ACCESS_TOKEN_TTL_SECONDS + 1) * 1000);
    expect(
      (await app.request("/api/me", { headers: bearer(access) })).status,
    ).toBe(401);
    // The refresh token outlives the access token.
    expect((await refresh(app, refreshToken ?? "")).status).toBe(200);

    const pair = pkce();
    const code = await approve(
      app,
      authorizeUrl({ challenge: pair.challenge, scopes: ["tasks:read"] }),
    );
    advance(6 * 60 * 1000);
    const expired = await exchange(app, { code, verifier: pair.verifier });
    expect(expired.status).toBe(400);
    expect((await json(expired)).error).toBe("invalid_grant");
  });

  test("the token endpoint refuses a body that is not form encoded", async () => {
    const { app } = harness();
    const response = await app.request("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grant_type: "authorization_code" }),
    });
    expect(response.status).toBe(400);
    expect((await json(response)).error).toBe("invalid_request");
  });

  test("the runtime and the relayed socket resolve the same bearer", async () => {
    const { app, oauth } = harness();
    const { access } = await tokenFor(app, ["conversations:write"]);
    const request = new Request("http://127.0.0.1:3010/api/runtime/agent/run", {
      method: "POST",
      headers: bearer(access),
    });
    expect(await oauth.resolveRequestActor(request)).toEqual({
      id: PERSON.id,
      name: PERSON.name,
      role: "user",
    });

    const read = (await tokenFor(app, ["conversations:read"])).access;
    const socket = new Request(
      "http://127.0.0.1:3010/api/intelligence/client/websocket",
      { headers: bearer(read) },
    );
    expect(await oauth.resolveRequestActor(socket)).toEqual({
      id: PERSON.id,
      name: PERSON.name,
      role: "user",
    });

    const elsewhere = new Request("http://127.0.0.1:3010/api/tasks", {
      headers: bearer(read),
    });
    expect(await oauth.resolveRequestActor(elsewhere)).toEqual({
      id: PERSON.id,
      name: PERSON.name,
      role: "user",
    });

    const accountAction = new Request(
      "http://127.0.0.1:3010/api/auth/get-session",
      { headers: bearer(read) },
    );
    expect(await oauth.resolveRequestActor(accountAction)).toBeNull();
  });
});

// #391, security review point 5. The Mac's account sign-in asks for the person's identity and a
// long life, never the whole workspace. The server has to hold that line: the same token must read
// `/api/me` and nothing else, or a token leaked from the account screen would be a full session.
describe("a token minted for the account's identity alone", () => {
  test("reads the person's own /api/me and no other route", async () => {
    const { app } = harness();
    const token = (await tokenFor(app, ["people:read", "offline_access"]))
      .access;

    const me = await app.request("/api/me", { headers: bearer(token) });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      user: { id: PERSON.id, email: PERSON.email },
    });

    for (const [method, path] of [
      ["GET", "/api/tasks"],
      ["GET", "/api/secrets"],
      ["POST", "/api/secrets"],
      ["GET", "/api/runtime/info"],
      ["POST", "/api/runtime/agent/run"],
      ["GET", "/api/v2/me"],
      ["GET", "/api/v2/organizations/org-a/deployment"],
      ["GET", "/api/attachments/a-1"],
    ] as const) {
      const answer = await app.request(path, {
        method,
        headers: { ...bearer(token), "content-type": "application/json" },
        body: method === "POST" ? "{}" : undefined,
      });
      expect(answer.status).toBe(403);
      expect(answer.headers.get("www-authenticate")).toContain(
        'error="insufficient_scope"',
      );
    }

    // `/api/me` is a read. A write there is not the identity it was minted for either.
    const write = await app.request("/api/me", {
      method: "POST",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: "{}",
    });
    expect(write.status).toBe(403);
  });

  test("a sign-in to a server keeps the whole workspace, as before", async () => {
    const { app } = harness();
    // Every scope the server publishes, which is what a sign-in to a server asks for.
    const token = (await tokenFor(app, [...OAUTH_SCOPES])).access;
    for (const path of ["/api/me", "/api/tasks", "/api/v2/me"]) {
      const answer = await app.request(path, { headers: bearer(token) });
      expect(answer.status, path).toBe(200);
    }
  });
});

/**
 * #448: a guest is an identity and not a member.
 *
 * The account has no role — that is what "identity-only" means here — and the server must let it
 * sign in, tell it who it is, and hand it nothing else. This is the security boundary the whole
 * issue is about, so the tests are about what a guest CANNOT reach as much as what it can.
 */
describe("a guest account, with no role", () => {
  const GUEST = {
    id: "guest-1",
    email: "guest@example.test",
    name: "Guest",
  };
  const guestHarness = (verified = true) => {
    let now = Date.UTC(2026, 10, 18, 12, 0, 0);
    const clock = () => new Date(now);
    const store = memoryStore(clock);
    let session: {
      user: {
        id: string;
        email: string;
        name?: string | null;
        role?: "admin" | "user";
      };
    } | null = { user: GUEST };
    const oauth = createOAuthProvider({
      store,
      getSession: async () => session,
      loadActor: async () => null, // no role: loadActor refuses them, as it does for real
      loadIdentity: async (id) => (id === GUEST.id ? GUEST : null),
      isVerified: async (id) => id === GUEST.id && verified,
      isRevoked: async () => false,
      guests: true,
      organizations: {
        ownFor: async () => null,
        isMember: async () => false,
      },
      baseUrl: "http://127.0.0.1:3010",
      productName: "Turno",
      now: clock,
    });
    const auth = {
      handler: () => new Response(null, { status: 501 }),
      // The cookie path: the same session the OAuth endpoints read, so /api/me can be asked with
      // no bearer at all.
      api: { getSession: async () => session },
    } as unknown as AuthService;
    const roles: RoleRepository = { rolesForUser: async () => [] };
    const requireUser = createRequireUser(auth, roles);
    const requireIdentity = createRequireIdentity(auth, roles);
    const app = new Hono<{
      Variables: import("../src/auth/guards").AppVariables;
    }>();
    app.use("/api/*", oauth.middleware);
    app.route("/api/auth/oauth2", oauth.routes);
    app.get("/api/me", requireIdentity, (context) => {
      const actor = context.var.actor;
      const identity = context.var.identity;
      const person = actor ?? identity;
      if (!person)
        return context.json({ error: "Authentication required." }, 401);
      return context.json({ user: actor ? { ...actor } : { ...identity } });
    });
    app.get("/api/tasks", requireUser, (context) =>
      context.json({ tasks: [], user: context.var.actor }),
    );
    app.get("/api/secrets", requireUser, (context) =>
      context.json({ secrets: [] }),
    );
    app.get("/api/v2/me", requireUser, (context) =>
      context.json({ organizationId: context.var.organizationId ?? null }),
    );
    app.get("/api/runtime/info", requireUser, (context) =>
      context.json({ info: true }),
    );
    return {
      app,
      setSession: (value: typeof session) => {
        session = value;
      },
      advance: (milliseconds: number) => {
        now += milliseconds;
      },
    };
  };

  test("signs in, gets an identity token, and /api/me names it without a role", async () => {
    const { app } = guestHarness();
    const { access } = await tokenFor(app, ["people:read", "offline_access"]);

    const me = await app.request("/api/me", { headers: bearer(access) });
    expect(me.status).toBe(200);
    const body = (await me.json()) as { user: Record<string, unknown> };
    expect(body.user).toEqual({
      id: GUEST.id,
      email: GUEST.email,
      name: GUEST.name,
    });
    // No role is fabricated: an identity is not an actor.
    expect("role" in body.user).toBe(false);
  });

  test("reaches nothing else with that token", async () => {
    const { app } = guestHarness();
    const { access } = await tokenFor(app, ["people:read", "offline_access"]);
    for (const path of [
      "/api/tasks",
      "/api/secrets",
      "/api/v2/me",
      "/api/runtime/info",
    ]) {
      const answer = await app.request(path, { headers: bearer(access) });
      expect(answer.status, path).toBe(403);
      expect(answer.headers.get("www-authenticate")).toContain(
        'error="insufficient_scope"',
      );
    }
  });

  test("cannot ask authorize for a workspace scope, and is told on the loopback", async () => {
    const { app } = guestHarness();
    /*
     * `loadActor` is null for a guest, so a workspace scope is refused at /authorize. The refusal is
     * an OAuth error on the app's own redirect (#448, point 7) rather than a page: the client is
     * holding a loopback listener, and a page is something nobody reads.
     */
    const page = await app.request(
      authorizeUrl({
        challenge: pkce().challenge,
        scopes: ["conversations:read"],
      }),
    );
    expect(page.status).toBe(302);
    const target = new URL(page.headers.get("location") ?? "");
    expect(target.origin + target.pathname).toBe(REDIRECT);
    expect(target.searchParams.get("error")).toBe("insufficient_scope");
    expect(target.searchParams.get("state")).toBe("state-1");
  });

  test("an unconfirmed address is refused the identity grant", async () => {
    const { app } = guestHarness(false);
    const page = await app.request(
      authorizeUrl({ challenge: pkce().challenge, scopes: ["people:read"] }),
    );
    /*
     * A page here, not a redirect: the person is in a browser session on the consent path, and the
     * description tells them what to do next. Only a workspace scope — a request the app made and is
     * waiting for — is answered on its loopback (#448, point 7).
     */
    expect(page.status).toBe(403);
    expect(await page.text()).toContain("Confirm your email");
  });

  test("a confirmed guest with no session cannot authorize", async () => {
    const { app, setSession } = guestHarness();
    setSession(null);
    const page = await app.request(
      authorizeUrl({ challenge: pkce().challenge, scopes: ["people:read"] }),
    );
    // Sent to the sign-in page with the request as the return path, as before.
    expect(page.status).toBe(302);
    expect(page.headers.get("location")).toContain("/sign?returnTo=");
  });

  test("the cookie session reads /api/me with no role and no other route", async () => {
    const { app } = guestHarness();
    const me = await app.request("/api/me");
    expect(me.status).toBe(200);
    const body = (await me.json()) as { user: Record<string, unknown> };
    expect(body.user).toMatchObject({ id: GUEST.id, email: GUEST.email });
    expect("role" in body.user).toBe(false);

    const tasks = await app.request("/api/tasks");
    expect(tasks.status).toBe(403);
  });
});

/**
 * #448, review point 2: being removed ends the app's tokens too.
 *
 * This was a defect on the base, proved without this issue's diff: removing somebody ended their
 * cookie and left the bearer reading the workspace, and the refresh went on minting fresh tokens.
 * The removal was therefore temporary, which is the worst way for it to be wrong.
 */
describe("a removed person's app tokens (#448, review point 2)", () => {
  test("the bearer stops working on the next request", async () => {
    let revoked = false;
    const app = harness({ isRevoked: () => revoked }).app;
    const { access } = await tokenFor(app, ["conversations:read"]);
    expect(
      (await app.request("/api/tasks", { headers: bearer(access) })).status,
    ).toBe(200);

    revoked = true;
    const after = await app.request("/api/tasks", { headers: bearer(access) });
    expect(after.status).toBe(401);
    expect(after.headers.get("www-authenticate")).toContain(
      'error="invalid_token"',
    );
  });

  test("the refresh does not mint a new token", async () => {
    let revoked = false;
    const app = harness({ isRevoked: () => revoked }).app;
    // A refresh token is only minted for `offline_access`, as the app asks for it.
    const { refresh: token } = await tokenFor(app, [
      "conversations:read",
      "offline_access",
    ]);
    expect(token).toBeDefined();

    revoked = true;
    const answer = await refresh(app, token ?? "");
    // `invalid_grant`: the grant is gone, not merely forbidden. The app must sign in again.
    expect(answer.status).toBe(400);
    expect(((await answer.json()) as { error: string }).error).toBe(
      "invalid_grant",
    );
  });

  test("a guest's identity token stops working too", async () => {
    let revoked = false;
    const app = harness({ isRevoked: () => revoked }).app;
    const { access } = await tokenFor(app, ["people:read", "offline_access"]);
    expect(
      (await app.request("/api/me", { headers: bearer(access) })).status,
    ).toBe(200);

    revoked = true;
    expect(
      (await app.request("/api/me", { headers: bearer(access) })).status,
    ).toBe(401);
  });
});

/**
 * #448, review point 4: without the flag, none of this exists.
 *
 * A deployment that has no guest accounts must answer a role-less session exactly as it did before:
 * no identity token, and `/api/me` refused. The flag is the switch, not a description.
 */
describe("without guest accounts (#448, review point 4)", () => {
  test("a role-less session is refused the identity grant", async () => {
    /*
     * The provider is built WITHOUT `guests`, which is a deployment that has no guest accounts. The
     * session is a real one — the person signed in — and has no role: exactly the shape that, with
     * the flag, would get an identity token. Without it, the answer is the base's.
     */
    const provider = createOAuthProvider({
      store: memoryStore(() => new Date()),
      getSession: async () => ({
        user: { id: "someone", email: "someone@example.test" },
      }),
      loadActor: async () => null,
      loadIdentity: async () => ({
        id: "someone",
        email: "someone@example.test",
        name: "Someone",
      }),
      isVerified: async () => true,
      isRevoked: async () => false,
      organizations: { ownFor: async () => null, isMember: async () => false },
      baseUrl: "http://127.0.0.1:3010",
      productName: "Turno",
      // A burst is the test, as in the main harness.
      rateLimit: () => true,
    });
    const app = new Hono<{
      Variables: import("../src/auth/guards").AppVariables;
    }>();
    app.route("/api/auth/oauth2", provider.routes);
    const page = await app.request(
      authorizeUrl({ challenge: pkce().challenge, scopes: ["people:read"] }),
      undefined,
      { redirect: "manual" },
    );
    // The same answer the base gives a role-less session: it cannot connect an app.
    expect(page.status, page.headers.get("location") ?? "").toBe(403);
    expect(await page.text()).toContain("cannot connect an app");
  });
});

/**
 * #448, review point 6: a member's unconfirmed address is not a lockout.
 *
 * Somebody an administrator created has a role and `emailVerified: false` (that is what
 * `createPerson` writes). Requiring a confirmed address for the identity grant would put them
 * outside their own app until #449 adds real verification — which is a different issue's work and
 * not a reason to break them here. The address is the claim only for somebody with no role, whose
 * account IS the address.
 */
describe("a member whose address is not confirmed (#448, review point 6)", () => {
  test("still gets an identity token, because a member was admitted by an administrator", async () => {
    const app = createOAuthProvider({
      store: memoryStore(() => new Date()),
      getSession: async () => ({
        user: { id: PERSON.id, email: PERSON.email, name: PERSON.name },
      }),
      // A role: this person is a member, so `loadActor` answers.
      loadActor: async (id) => (id === PERSON.id ? PERSON : null),
      loadIdentity: async (id) => (id === PERSON.id ? PERSON : null),
      // The address was never confirmed.
      isVerified: async () => false,
      isRevoked: async () => false,
      guests: true,
      organizations: { ownFor: async () => null, isMember: async () => false },
      baseUrl: "http://127.0.0.1:3010",
      productName: "Turno",
      rateLimit: () => true,
    });
    const holder = new Hono<{
      Variables: import("../src/auth/guards").AppVariables;
    }>();
    holder.route("/api/auth/oauth2", app.routes);
    const pair = pkce();
    const started = await holder.request(
      authorizeUrl({ challenge: pair.challenge, scopes: ["people:read"] }),
    );
    // Not refused: it reaches consent, which is where a granted request goes.
    expect(started.status).toBe(302);
    expect(started.headers.get("location")).toContain("/consent");
  });
});
