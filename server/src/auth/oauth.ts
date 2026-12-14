import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { callerOf } from "../request-trust";
import {
  type ConsentAccount,
  type ConsentLocale,
  consentHtml,
  escapeHtml,
} from "./consent-page";
import type { AppVariables, AuthenticatedActor } from "./guards";
import type { OAuthStore } from "./oauth-store";

/**
 * The authorization server a desktop, mobile or command-line app signs in to.
 *
 * It is OAuth 2.1 authorization code with PKCE, and nothing else: three public clients that are
 * registered here rather than discovered, S256 challenges only, codes that burn on first use, and
 * refresh tokens that rotate. The contract is `appOAuth` in `api/openapi/common.yaml` of OpenBot
 * 1.1.0; the comments below name the one place each rule is enforced.
 *
 * This is deliberately smaller than a general OAuth provider. The app is fixed, the client list is
 * fixed, and the only thing a token may reach is listed in `requiredScope`. A plugin that can mint
 * clients, run OIDC and answer introspection would add tables and endpoints nobody asked for; what
 * matters here is that every rule the desktop app relies on fails closed.
 */

export const OAUTH_CLIENT_IDS = [
  "openbot-desktop-oauth",
  "openbot-mobile",
  "openbot-cli",
] as const;

export type OAuthClientId = (typeof OAUTH_CLIENT_IDS)[number];

const CLIENT_KINDS: Record<OAuthClientId, "desktop" | "mobile" | "cli"> = {
  "openbot-desktop-oauth": "desktop",
  "openbot-mobile": "mobile",
  "openbot-cli": "cli",
};

/**
 * The scopes in the contract, plus `offline_access`. The app asks for every scope the metadata
 * lists and needs a refresh token, so the metadata has to advertise it; it is not a permission over
 * the workspace, only over the token's lifetime.
 */
export const OAUTH_SCOPES = [
  "conversations:read",
  "conversations:write",
  "tasks:read",
  "tasks:write",
  "bots:read",
  "bots:write",
  "team-bots:read",
  "team-bots:write",
  "computers:read",
  "computers:write",
  "reactions:read",
  "audit-events:read",
  "people:read",
  "people:write",
  "linked-accounts:read",
  "linked-accounts:write",
  "identity-providers:read",
  "identity-providers:write",
  "settings:read",
  "settings:write",
  "capabilities:read",
  "capabilities:write",
  "network-policies:read",
  "network-policies:write",
  "model-usage:read",
  "computer-actions:read",
  "setup-checklist:read",
  "credentials:read",
  "credentials:write",
  "model-catalogue:read",
  "model-choices:read",
  "model-choices:write",
  "apps:read",
  "apps:write",
  "connections:read",
  "connections:write",
  "bot-grants:read",
  "bot-grants:write",
  "app-access-requests:read",
  "app-access-requests:write",
  "components:read",
  "components:write",
  "skills:read",
  "skills:write",
  "devices:read",
  "devices:write",
  "destinations:read",
  "destinations:write",
  "deliveries:read",
  "notification-settings:read",
  "notification-settings:write",
  "routines:read",
  "routines:write",
  "check-ins:read",
  "check-ins:write",
  "goals:read",
  "goals:write",
  "organizations:read",
  "organizations:write",
  "approvals:read",
  "approvals:write",
  "approval-rules:read",
  "approval-rules:write",
  "boundaries:read",
  "boundaries:write",
  "shared-use:read",
  "shared-use:write",
  "host-access:read",
  "host-access:write",
  "sign-in-requests:read",
  "sign-in-requests:write",
  "saved-logins:read",
  "saved-logins:write",
  "recorder:read",
  "recorder:write",
  "learning:read",
  "learning:write",
  "memories:read",
  "memories:write",
  "bot-agents:read",
  "bot-agents:write",
  "offline_access",
] as const;

const SCOPE_SET = new Set<string>(OAUTH_SCOPES);

export const OAUTH_ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;
const CONSENT_REQUEST_TTL_MS = 10 * 60 * 1000;
const CONSENT_TTL_MS = 10 * 365 * 24 * 60 * 60 * 1000;

export type OAuthPerson = AuthenticatedActor;

/**
 * A person the server knows, whether or not this deployment gives them a role (#448).
 *
 * The identity grant names a guest and nothing else: no role, no organization, no scope beyond
 * `/api/me`. A separate type from `OAuthPerson` so that a route which needs a workspace session
 * cannot be handed one of these by mistake — the compiler keeps the two apart where a comment
 * would not.
 */
export type OAuthIdentity = Omit<AuthenticatedActor, "role">;

export type OAuthOrganizationDirectory = {
  /** The organization a person works in when a request names none. */
  ownFor: (userId: string) => Promise<string | null>;
  /** Whether this person is a member of the organization a request names. */
  isMember: (userId: string, organizationId: string) => Promise<boolean>;
};

/**
 * A self-hosted OpenBot has one organization, so everybody signed in is in it. A cloud deployment
 * replaces this with its own membership directory; nothing else in the authorization server knows
 * how memberships are stored.
 */
export function singleOrganizationDirectory(
  organizationId = "default",
): OAuthOrganizationDirectory {
  return {
    ownFor: async () => organizationId,
    isMember: async (_userId, named) => named === organizationId,
  };
}

export type OAuthSessionUser = {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  role?: "admin" | "user";
};

export type OAuthProviderOptions = {
  store: OAuthStore;
  /** Reads the Better Auth session cookie, the same one the web app uses. */
  getSession: (
    headers: Headers,
  ) => Promise<{ user: OAuthSessionUser } | null | undefined>;
  /**
   * Ends the person's web session and returns the response that clears its cookies. It is what
   * "Not you? Switch account" on the consent page uses; without it the page does not offer that.
   */
  signOut?: (headers: Headers) => Promise<Response | null | undefined>;
  /** A token's owner, read fresh so a removed role or person stops the token working. */
  loadActor: (userId: string) => Promise<OAuthPerson | null>;
  /**
   * The person themselves, whether or not this deployment gives them a workspace role (#448).
   *
   * `loadActor` answers null for an account with no role, which is right for a session on the
   * workspace and wrong for the identity grant: a guest is a person the server knows and the app
   * may name, and that is the whole of their account. Omitted falls back to `loadActor`, so a
   * deployment that has not thought about guests keeps refusing them.
   */
  loadIdentity?: (userId: string) => Promise<OAuthIdentity | null>;
  /**
   * Whether this account's address is confirmed (#448, point 5).
   *
   * An identity here is a confirmed address: the invitation link, or a provider's own verified
   * e-mail. Without it there is no identity to hand an app, because anybody could have typed the
   * address. Omitted means "not confirmed", which is the safe answer: the identity grant is refused
   * and nothing else changes.
   */
  isVerified?: (userId: string) => Promise<boolean>;
  /**
   * Whether this address has been removed (#448, review point 2).
   *
   * A REMOVED PERSON KEEPS NOTHING, and the token is where that was leaking: the cookie was ended by
   * the removal, and the app's bearer went on reading the workspace and the refresh went on minting
   * new tokens. Being removed is checked on every read, so there is no window between the removal
   * and the next request.
   */
  isRevoked?: (email: string) => Promise<boolean>;
  /**
   * Whether this deployment has guest accounts at all (#448, review point 4).
   *
   * Off, a person with no role is refused the authorization exactly as before: no identity grant,
   * because there is nothing for it to be. On, the grant is the whole point of the flag. The
   * condition is read on the request rather than fixed at boot, so a test can drive both.
   */
  guests?: boolean;
  organizations: OAuthOrganizationDirectory;
  /** The deployment's origin, with no path: where endpoints and the issuer are written from. */
  baseUrl: string;
  /** The name a person reads on the consent page; the Turno package sets it at boot. */
  productName?: string;
  /** Injected so a test can expire a code or a token without sleeping. */
  now?: () => Date;
  /**
   * Per-IP throttle for the three public endpoints. The caller is the TCP peer `http-server.ts`
   * recorded, never a forwarding header; omitted in a unit test, where a burst is the test.
   */
  rateLimit?: (
    endpoint: "authorize" | "token" | "revoke",
    caller: string,
  ) => boolean;
};

export type OAuthProvider = {
  routes: Hono<{ Variables: AppVariables }>;
  /** Reads an `oba_` bearer on the routes the contract allows, and refuses it everywhere else. */
  middleware: MiddlewareHandler<{ Variables: AppVariables }>;
  metadata: (
    context: Context<{ Variables: AppVariables }>,
  ) => Response | Promise<Response>;
  /** The same check for the runtime and the relayed socket, which resolve a person by hand. */
  resolveRequestActor: (request: Request) => Promise<{
    id: string;
    name: string;
    role: "admin" | "user";
  } | null>;
};

const codeGrantSchema = z.object({
  kind: z.literal("code"),
  userId: z.string().min(1),
  clientId: z.string().min(1),
  scopes: z.array(z.string()),
  redirectUri: z.string().min(1),
  challenge: z.string().min(1),
});

const tokenGrantSchema = z.object({
  kind: z.enum(["access", "refresh"]),
  userId: z.string().min(1),
  clientId: z.string().min(1),
  scopes: z.array(z.string()),
  familyId: z.string().min(1),
});

const consentSchema = z.object({
  kind: z.literal("consent"),
  scopes: z.array(z.string()),
});

const pendingSchema = z.object({
  kind: z.literal("pending"),
  userId: z.string().min(1),
  clientId: z.enum(OAUTH_CLIENT_IDS),
  scopes: z.array(z.string()),
  redirectUri: z.string().min(1),
  challenge: z.string().min(1),
  state: z.string().nullable(),
});

type CodeGrant = z.infer<typeof codeGrantSchema>;
type TokenGrant = z.infer<typeof tokenGrantSchema>;
type PendingGrant = z.infer<typeof pendingSchema>;

type BearerVerdict =
  | { kind: "none" }
  | {
      kind: "actor";
      actor: OAuthPerson;
      scopes: string[];
      organizationId: string | null;
    }
  /*
   * THE PERSON, WITHOUT A WORKSPACE ROLE (#448). Deliberately not an `actor`: an actor is somebody
   * every API route may treat as a member, and giving a guest a fabricated `user` role would make
   * them one everywhere the guard looks. This verdict reaches exactly one route — its own
   * `/api/me` — and the middleware answers it there and never calls `next`.
   */
  | { kind: "identity"; person: OAuthIdentity; scopes: string[] }
  | {
      kind: "refused";
      status: 401 | 403 | 404;
      error: string;
      scope?: string;
    };

const ACCESS_TOKEN_PREFIX = "oba_";
const REFRESH_TOKEN_PREFIX = "obr_";
const BEARER = /^Bearer\s+(.+)$/i;

function randomSecret(): string {
  return randomBytes(32).toString("base64url");
}

function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function codeKey(code: string): string {
  return `oauth:code:${hashSecret(code)}`;
}

function accessKey(token: string): string {
  return `oauth:access:${hashSecret(token)}`;
}

function refreshKey(token: string): string {
  return `oauth:refresh:${hashSecret(token)}`;
}

function consentKey(userId: string, clientId: string): string {
  return `oauth:consent:${hashSecret(`${userId}\n${clientId}`)}`;
}

function pendingKey(id: string): string {
  return `oauth:pending:${hashSecret(id)}`;
}

function clientName(
  clientId: string,
  locale: ConsentLocale,
  product: string,
): string {
  if (!isOAuthClientId(clientId))
    return locale === "pt-BR" ? "Um aplicativo" : "An app";
  const kind = CLIENT_KINDS[clientId];
  if (kind === "desktop")
    return `${product} ${locale === "pt-BR" ? "para Mac" : "for Mac"}`;
  if (kind === "mobile")
    return `${product} ${locale === "pt-BR" ? "para celular" : "for mobile"}`;
  return `${product} CLI`;
}

/**
 * Which language the consent page answers in: the browser's first preference between Portuguese
 * and English, and English when it names neither. There is no server i18n to reuse yet; this is the
 * one page the authorization server renders, so it carries its own two strings.
 */
function consentLocale(headers: Headers): ConsentLocale {
  const value = (headers.get("accept-language") ?? "").toLowerCase();
  const pt = value.indexOf("pt");
  const en = value.indexOf("en");
  return pt >= 0 && (en < 0 || pt < en) ? "pt-BR" : "en";
}

function isOAuthClientId(value: string): value is OAuthClientId {
  return (OAUTH_CLIENT_IDS as readonly string[]).includes(value);
}

/**
 * The only redirect addresses the contract admits: this computer's loopback interface, over HTTP,
 * on any port, at `/callback`. `localhost` is deliberately absent: it can be made to resolve
 * elsewhere, and the app listens on an address nothing off this computer can reach.
 */
function parseLoopbackCallback(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "http:" ||
    (url.hostname !== "127.0.0.1" && url.hostname !== "[::1]") ||
    url.pathname !== "/callback" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return null;
  return url;
}

function base64UrlSha256(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

function sameSecret(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseScope(value: string | null): string[] | null {
  if (value === null || value.trim() === "") return [];
  if (value.length > 4096) return null;
  const scopes = [...new Set(value.split(/\s+/).filter(Boolean))];
  if (scopes.some((scope) => !SCOPE_SET.has(scope))) return null;
  return scopes;
}

function bearerToken(header: string | null): string | null {
  const match = header ? BEARER.exec(header.trim()) : null;
  return match?.[1] ?? null;
}

function displayName(person: OAuthPerson): string {
  return person.name?.trim() || person.email || person.id;
}

/** A write, for the account routes where reading is harmless and writing is the account action. */
function writes(method: string): boolean {
  return method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
}

/**
 * The scopes a token minted for the person's identity alone may carry (#391). The Mac's account
 * sign-in asks for `people:read` and `offline_access`, and a token carrying only these reads the
 * person's own identity, never the workspace.
 */
const IDENTITY_ONLY_SCOPES = new Set<string>(["people:read", "offline_access"]);

/** The scope itself, as the consent page and the metadata name it. */
const IDENTITY_SCOPE = "people:read";

/**
 * What an identity-only token may reach: the person's own `/api/me`, and nothing else.
 *
 * This is the narrow grant the account sign-in gets. It is checked here, in the same place every
 * other bearer verdict is decided, so no route has to remember to check it: a route added later is
 * out of its reach by default rather than by omission.
 */
function identityOnlyPath(pathname: string): boolean {
  return pathname === "/api/me";
}

/** The account actions an app sign-in must never carry.
 *
 * The connected window is the web app, so the bearer is the person's session on every API route.
 * That is exactly why the few routes that change how the person gets in — their password, their
 * email, their sessions, the keys that stand for them — stay with the browser's own session. A
 * stolen access token must not be able to lock the person out or mint itself a longer life.
 *
 * `/api/auth/*` is Better Auth: delete-user, change-password, change-email, list/revoke sessions,
 * and the OAuth endpoints themselves. The rest are this tree's credential and pairing routes.
 */
function blockedBearerPath(pathname: string, method: string): boolean {
  if (pathname === "/api/auth" || pathname.startsWith("/api/auth/"))
    return true;
  if (!writes(method)) return false;
  return [
    /^\/api\/me\/model-settings(?:\/|$)/,
    /^\/api\/me\/model-accounts(?:\/|$)/,
    /^\/api\/me\/claude-code(?:\/|$)/,
    /^\/api\/me\/grok(?:\/|$)/,
    /^\/api\/secrets(?:\/|$)/,
    /^\/api\/secret-requests(?:\/|$)/,
    /^\/api\/mobile\/pairing(?:\/|$)/,
    /^\/api\/admin\/credentials(?:\/|$)/,
    /^\/api\/admin\/model-accounts(?:\/|$)/,
  ].some((pattern) => pattern.test(pathname));
}

/**
 * What a bearer may do on this address. A token issued by this server is the person's session on
 * every `/api` route except the account actions above; `null` is anything outside `/api`, which a
 * token never reaches.
 */
function bearerAccess(
  pathname: string,
  method: string,
): "session" | "blocked" | null {
  if (pathname !== "/api" && !pathname.startsWith("/api/")) return null;
  return blockedBearerPath(pathname, method) ? "blocked" : "session";
}

function organizationInPath(pathname: string): string | null {
  const match = /^\/api\/v2\/organizations\/([^/]+)(?:\/|$)/.exec(pathname);
  if (!match?.[1]) return null;
  try {
    const id = decodeURIComponent(match[1]);
    return id && id.length <= 128 ? id : null;
  } catch {
    return null;
  }
}

function jsonError(
  context: Context<{ Variables: AppVariables }>,
  status: number,
  error: string,
  description: string,
): Response {
  return context.json(
    { error, error_description: description },
    status as 400,
    { "cache-control": "no-store", pragma: "no-cache" },
  );
}

function tooManyRequests(
  context: Context<{ Variables: AppVariables }>,
): Response {
  return context.json(
    {
      error: "temporarily_unavailable",
      error_description: "Too many requests. Wait a minute and try again.",
    },
    429,
    { "cache-control": "no-store", "retry-after": "60" },
  );
}

function htmlPage(status: number, title: string, body: string): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title></head><body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "x-frame-options": "DENY",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      },
    },
  );
}

function errorPage(status: number, title: string, detail: string): Response {
  return htmlPage(status, title, `<p>${escapeHtml(detail)}</p>`);
}

function redirectError(
  callback: URL,
  error: string,
  description: string,
  state: string | null,
): Response {
  const target = new URL(callback.href);
  target.searchParams.set("error", error);
  target.searchParams.set("error_description", description);
  if (state) target.searchParams.set("state", state);
  return new Response(null, {
    status: 302,
    headers: { location: target.href, "cache-control": "no-store" },
  });
}

function redirectWithCode(
  callback: URL,
  code: string,
  state: string | null,
): Response {
  const target = new URL(callback.href);
  target.searchParams.set("code", code);
  if (state) target.searchParams.set("state", state);
  return new Response(null, {
    status: 302,
    headers: { location: target.href, "cache-control": "no-store" },
  });
}

function consentResponse(input: {
  requestId: string;
  client: string;
  scopes: string[];
  locale: ConsentLocale;
  account: ConsentAccount | null;
  canSwitch: boolean;
}): Response {
  return new Response(consentHtml(input), {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

function formValue(
  body: Record<string, string | File>,
  name: string,
): string | null {
  const value = body[name];
  return typeof value === "string" ? value : null;
}

export function createOAuthProvider(
  options: OAuthProviderOptions,
): OAuthProvider {
  const base = new URL(options.baseUrl).origin;
  const issuer = `${base}/api/auth`;
  const product = options.productName?.trim() || "Turno";
  const now = options.now ?? (() => new Date());
  const store = options.store;
  const withinLimit = (
    context: Context<{ Variables: AppVariables }>,
    endpoint: "authorize" | "token" | "revoke",
  ) =>
    options.rateLimit?.(
      endpoint,
      callerOf(context)?.address ?? "in-process",
    ) !== false;

  async function readConsent(
    userId: string,
    clientId: string,
  ): Promise<string[]> {
    const row = await store.get(consentKey(userId, clientId));
    const parsed = consentSchema.safeParse(row?.value);
    return parsed.success ? parsed.data.scopes : [];
  }

  async function allowScopes(
    userId: string,
    clientId: string,
    scopes: string[],
  ): Promise<void> {
    const existing = await readConsent(userId, clientId);
    const union = [...new Set([...existing, ...scopes])];
    await store.put(
      consentKey(userId, clientId),
      { kind: "consent", scopes: union },
      new Date(now().getTime() + CONSENT_TTL_MS),
    );
  }

  async function readPending(requestId: string): Promise<PendingGrant | null> {
    if (!requestId || requestId.length > 128) return null;
    const row = await store.get(pendingKey(requestId));
    const parsed = pendingSchema.safeParse(row?.value);
    if (!parsed.success || !parseLoopbackCallback(parsed.data.redirectUri))
      return null;
    return parsed.data;
  }

  async function issueCode(input: {
    userId: string;
    clientId: OAuthClientId;
    scopes: string[];
    redirectUri: string;
    challenge: string;
  }): Promise<string> {
    const code = randomSecret();
    const grant: CodeGrant = { kind: "code", ...input };
    await store.put(
      codeKey(code),
      grant,
      new Date(now().getTime() + CODE_TTL_MS),
    );
    return code;
  }

  async function issueTokens(input: {
    userId: string;
    clientId: OAuthClientId;
    scopes: string[];
    familyId: string;
  }): Promise<Record<string, unknown>> {
    const access = `${ACCESS_TOKEN_PREFIX}${randomSecret()}`;
    const expiresAt = new Date(
      now().getTime() + OAUTH_ACCESS_TOKEN_TTL_SECONDS * 1000,
    );
    const grant: TokenGrant = {
      kind: "access",
      userId: input.userId,
      clientId: input.clientId,
      scopes: input.scopes,
      familyId: input.familyId,
    };
    await store.put(accessKey(access), grant, expiresAt);

    let refresh: string | undefined;
    if (input.scopes.includes("offline_access")) {
      refresh = `${REFRESH_TOKEN_PREFIX}${randomSecret()}`;
      await store.put(
        refreshKey(refresh),
        { ...grant, kind: "refresh" },
        new Date(now().getTime() + REFRESH_TOKEN_TTL_MS),
      );
    }

    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
      ...(refresh ? { refresh_token: refresh } : {}),
      scope: input.scopes.join(" "),
    };
  }

  async function authenticate(
    token: string,
    pathname: string,
    method: string,
    organizationHeader: string | null,
  ): Promise<BearerVerdict> {
    const access = bearerAccess(pathname, method);
    if (!access || !token.startsWith(ACCESS_TOKEN_PREFIX))
      return { kind: "refused", status: 401, error: "invalid_token" };

    const row = await store.get(accessKey(token));
    const parsed = tokenGrantSchema.safeParse(row?.value);
    if (!parsed.success || parsed.data.kind !== "access")
      return { kind: "refused", status: 401, error: "invalid_token" };

    if (access === "blocked")
      return {
        kind: "refused",
        status: 403,
        error: "insufficient_scope",
        scope: "account actions need the web app",
      };
    /*
     * A token is a session because the app asked for its workspace scopes, not just for a longer
     * life. A token that only carries `offline_access` is a refresh grant, not a way in.
     */
    if (!parsed.data.scopes.some((scope) => scope !== "offline_access"))
      return {
        kind: "refused",
        status: 403,
        error: "insufficient_scope",
        scope: "the app workspace",
      };
    /*
     * A token minted for the person's identity ALONE (#391) is not a session on the workspace: the
     * Mac asks for `people:read` to show the account's name, and no more. It reads the person's own
     * identity and nothing else, so a token that a bug leaked from the account screen cannot reach
     * conversations, Bots, computers or credentials. Any workspace scope makes it a session again,
     * which is what every sign-in to a server asks for.
     */
    const workspaceScopes = parsed.data.scopes.filter(
      (scope) => !IDENTITY_ONLY_SCOPES.has(scope),
    );
    if (workspaceScopes.length === 0 && options.guests === true)
      return await identityVerdict(parsed.data.userId, pathname, method);

    const actor = await options.loadActor(parsed.data.userId);
    /*
     * A REMOVED PERSON IS NOT AN ACTOR (#448, review point 2). This is the bearer path, and it is
     * the one that outlived the removal: the cookie was ended, the app's token was not. Asked here,
     * on every request, so the next one after the removal already fails.
     */
    if (!actor || (await options.isRevoked?.(actor.email)))
      return { kind: "refused", status: 401, error: "invalid_token" };

    return await authorizeOrganization(
      actor,
      pathname,
      organizationHeader,
      parsed.data.scopes,
    );
  }

  /**
   * Whether this person may still be given a token at all (#448, review point 2).
   *
   * A person nobody can name is gone; a removed person is still a row and must stop being one for
   * this purpose. Both loaders answer `null` for the first, and `isRevoked` answers the second.
   */
  async function personMayHoldToken(userId: string): Promise<boolean> {
    const person =
      (await options.loadIdentity?.(userId)) ??
      (await options.loadActor(userId));
    if (!person) return false;
    return !(await options.isRevoked?.(person.email));
  }

  /**
   * The verdict for a token that carries the person's identity scopes and no workspace scope: it is
   * the person, and it can read their own `/api/me` and nothing else (#391). Everything else is
   * `insufficient_scope`. A function of its own only because it reads the actor by this provider's
   * loader, as `authorizeOrganization` does.
   */
  async function identityVerdict(
    userId: string,
    pathname: string,
    method: string,
  ): Promise<BearerVerdict> {
    if (
      !identityOnlyPath(pathname) ||
      (method !== "GET" && method !== "HEAD" && method !== "OPTIONS")
    )
      return {
        kind: "refused",
        status: 403,
        error: "insufficient_scope",
        scope: "the account's own identity",
      };
    /*
     * THE ADDRESS HAS TO BE CONFIRMED FOR SOMEBODY WITH NO ROLE (#448, points 5 and 6). A guest's
     * account IS the address, so an unconfirmed one is no identity. A member was admitted by an
     * administrator and their address is not the claim being made; requiring a click would put
     * every created person outside their own app, which is #449's problem and not this issue's.
     */
    if (
      !(await options.loadActor?.(userId)) &&
      !(await options.isVerified?.(userId))
    )
      return {
        kind: "refused",
        status: 403,
        error: "insufficient_scope",
        scope: "a confirmed email address",
      };
    /*
     * A ROLE IS NOT REQUIRED HERE, and it must not be: a guest has none, and this is the one thing
     * their account is for. The person is read by `loadIdentity`, and the verdict is `identity`, not
     * `actor` — the middleware answers `/api/me` from it and calls nothing else, so a fabricated
     * `user` role cannot leak into any route's guard.
     */
    const person =
      (await options.loadIdentity?.(userId)) ??
      (await options.loadActor(userId));
    // Removed means no identity either: a guest's account IS the address, so losing it loses both.
    if (!person || (await options.isRevoked?.(person.email)))
      return { kind: "refused", status: 401, error: "invalid_token" };
    return { kind: "identity", person, scopes: [IDENTITY_SCOPE] };
  }

  async function authorizeOrganization(
    actor: OAuthPerson,
    pathname: string,
    headerValue: string | null,
    scopes: string[],
  ): Promise<BearerVerdict> {
    const header = headerValue?.trim() || null;
    const namedInPath = organizationInPath(pathname);
    // A malformed organization in the address is not "no organization": it must not fall back to
    // the person's own and answer for a place they never named.
    if (!namedInPath && pathname.startsWith("/api/v2/organizations/"))
      return {
        kind: "refused",
        status: 404,
        error: "Organization not found.",
      };
    if (!namedInPath && header && header.length > 128)
      return {
        kind: "refused",
        status: 404,
        error: "Organization not found.",
      };
    const organizationId = namedInPath ?? header;
    if (organizationId) {
      const member = await options.organizations.isMember(
        actor.id,
        organizationId,
      );
      if (!member)
        return {
          kind: "refused",
          status: 404,
          error: "Organization not found.",
        };
      return { kind: "actor", actor, scopes, organizationId };
    }
    return {
      kind: "actor",
      actor,
      scopes,
      organizationId: await options.organizations.ownFor(actor.id),
    };
  }

  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/authorize", async (context) => {
    if (!withinLimit(context, "authorize"))
      return htmlPage(
        429,
        "Too many attempts",
        "<p>Wait a minute and try connecting the app again.</p>",
      );
    const url = new URL(context.req.url);
    const clientId = url.searchParams.get("client_id") ?? "";
    const redirectUri = url.searchParams.get("redirect_uri") ?? "";
    if (!isOAuthClientId(clientId))
      return errorPage(400, "Unknown app", "This app is not registered here.");
    const callback = parseLoopbackCallback(redirectUri);
    if (!callback)
      return errorPage(
        400,
        "Invalid redirect",
        "An app must return to http://127.0.0.1:<port>/callback or http://[::1]:<port>/callback.",
      );

    const state = url.searchParams.get("state");
    if (state && state.length > 1024)
      return redirectError(
        callback,
        "invalid_request",
        "The state is too long.",
        state,
      );
    if (url.searchParams.get("response_type") !== "code")
      return redirectError(
        callback,
        "unsupported_response_type",
        "Only the authorization code flow is supported.",
        state,
      );
    const challenge = url.searchParams.get("code_challenge") ?? "";
    if (
      url.searchParams.get("code_challenge_method") !== "S256" ||
      !/^[A-Za-z0-9_-]{43}$/.test(challenge)
    )
      return redirectError(
        callback,
        "invalid_request",
        "An app must use PKCE with an S256 challenge.",
        state,
      );
    const scopes = parseScope(url.searchParams.get("scope"));
    if (!scopes)
      return redirectError(
        callback,
        "invalid_scope",
        "One of the requested permissions is not known here.",
        state,
      );

    const session = await options.getSession(context.req.raw.headers);
    if (!session) {
      /*
       * The person came from the desktop's browser and has no session yet. Send them to the web
       * app's sign-in page with the authorization request as a relative path, so signing in
       * returns to this same request with its state, PKCE challenge and redirect intact. The value
       * is built from this request's own path and query; nothing from the caller chooses it.
       */
      const returnTo = `${url.pathname}${url.search}`;
      // The desktop's setup buttons ask for one provider by name; it is a hint for the sign-in
      // page, not an authorization parameter. Unknown values are dropped and the page decides.
      const asked = url.searchParams.get("provider");
      const hint =
        asked === "google" || asked === "microsoft" ? `&provider=${asked}` : "";
      return context.redirect(
        `${base}/sign?returnTo=${encodeURIComponent(returnTo)}${hint}`,
        302,
      );
    }
    /*
     * THE IDENTITY GRANT (#448, points 3 and 5). A token whose scopes are the person's identity
     * alone is minted for an account with a confirmed address, with or without a role: a guest
     * signs in to the app to see who they are and is put on their own computer, and that app never
     * touches a workspace. Anything carrying a workspace scope needs a role as it always did, so a
     * guest asking for one is refused here rather than handed a code every route refuses.
     */
    const workspaceScopes = scopes.filter(
      (scope) => !IDENTITY_ONLY_SCOPES.has(scope),
    );
    /*
     * WITHOUT THE FLAG THIS BRANCH DOES NOT EXIST (#448, review point 4). A deployment that does not
     * have guest accounts refuses a role-less session here as it always did, by falling through to
     * the actor check below; only one that does gives the identity grant.
     */
    if (workspaceScopes.length === 0 && options.guests === true) {
      /*
       * THE ADDRESS IS CHECKED FOR A GUEST, NOT FOR A MEMBER (#448, review point 6). A guest's
       * whole account is their address, so an unconfirmed one is no account. Somebody an
       * administrator admitted already has a role, and asking them for a click they never needed
       * would lock every created person out of their own Turno.
       */
      if (
        !(await options.loadActor?.(session.user.id)) &&
        !(await options.isVerified?.(session.user.id))
      )
        return errorPage(
          403,
          "Confirm your email first",
          "The link is in the email this account was created with. Open it, then try again.",
        );
      const guest =
        (await options.loadIdentity?.(session.user.id)) ??
        (await options.loadActor(session.user.id));
      if (!guest)
        return errorPage(
          403,
          "This account cannot connect an app",
          "Ask an administrator to check your access, then try again.",
        );
      const consented = await readConsent(guest.id, clientId);
      const missing = scopes.filter((scope) => !consented.includes(scope));
      if (missing.length > 0) {
        const requestId = randomSecret();
        const pending: PendingGrant = {
          kind: "pending",
          userId: guest.id,
          clientId,
          scopes,
          redirectUri: callback.href,
          challenge,
          state,
        };
        await store.put(
          pendingKey(requestId),
          pending,
          new Date(now().getTime() + CONSENT_REQUEST_TTL_MS),
        );
        return context.redirect(
          `${base}/api/auth/oauth2/consent?request=${encodeURIComponent(requestId)}`,
          302,
        );
      }
      const code = await issueCode({
        userId: guest.id,
        clientId,
        scopes,
        redirectUri: callback.href,
        challenge,
      });
      return redirectWithCode(callback, code, state);
    }

    // A session is not enough: the person must still be one this deployment admits with a role.
    // Otherwise an app could be handed a code for an account every API route then refuses.
    const actor = await options.loadActor(session.user.id);
    if (!actor) {
      /*
       * A GUEST ASKING FOR THE WORKSPACE IS TOLD IN THE APP (#448, review point 7). This page is
       * read by nobody when the request came from a client: the app is holding a loopback listener
       * waiting for a redirect that never comes, until it times out. `insufficient_scope` on that
       * loopback is what the OAuth contract says and what the app can show.
       *
       * ONLY WHERE GUESTS EXIST (#448, review point 4). Without the flag a role-less session was
       * never given anything, and the base answered it with this page; changing that shape would be
       * a behaviour change in a deployment that has no guests at all.
       */
      if (options.guests !== true)
        return errorPage(
          403,
          "This account cannot connect an app",
          "Ask an administrator to check your access, then try again.",
        );
      return redirectError(
        callback,
        "insufficient_scope",
        "This account is only a sign-in and has no access to the workspace.",
        state,
      );
    }

    const consented = await readConsent(actor.id, clientId);
    const missing = scopes.filter((scope) => !consented.includes(scope));
    if (missing.length > 0) {
      const requestId = randomSecret();
      const pending: PendingGrant = {
        kind: "pending",
        userId: actor.id,
        clientId,
        scopes,
        redirectUri: callback.href,
        challenge,
        state,
      };
      await store.put(
        pendingKey(requestId),
        pending,
        new Date(now().getTime() + CONSENT_REQUEST_TTL_MS),
      );
      return context.redirect(
        `${base}/api/auth/oauth2/consent?request=${encodeURIComponent(requestId)}`,
        302,
      );
    }

    const code = await issueCode({
      userId: actor.id,
      clientId,
      scopes,
      redirectUri: callback.href,
      challenge,
    });
    return redirectWithCode(callback, code, state);
  });

  routes.get("/consent", async (context) => {
    const requestId =
      new URL(context.req.url).searchParams.get("request") ?? "";
    const pending = await readPending(requestId);
    if (!pending)
      return errorPage(
        400,
        "This request has expired",
        "Start again from the app.",
      );
    const session = await options.getSession(context.req.raw.headers);
    if (!session || session.user.id !== pending.userId)
      return errorPage(
        401,
        "Sign in first",
        "Sign in as the person who started this request, then try again.",
      );

    const consented = await readConsent(session.user.id, pending.clientId);
    const missing = pending.scopes.filter(
      (scope) => !consented.includes(scope),
    );
    const callback = parseLoopbackCallback(pending.redirectUri);
    if (!callback)
      return errorPage(
        400,
        "Invalid redirect",
        "The app's return address is not a loopback callback.",
      );
    if (missing.length === 0) {
      const taken = await store.take(pendingKey(requestId));
      if (!taken)
        return errorPage(
          400,
          "This request has expired",
          "Start again from the app.",
        );
      const code = await issueCode({
        userId: pending.userId,
        clientId: pending.clientId,
        scopes: pending.scopes,
        redirectUri: callback.href,
        challenge: pending.challenge,
      });
      return redirectWithCode(callback, code, pending.state);
    }
    const locale = consentLocale(context.req.raw.headers);
    return consentResponse({
      requestId,
      client: clientName(pending.clientId, locale, product),
      scopes: missing,
      locale,
      account: {
        name: session.user.name ?? null,
        email: session.user.email,
      },
      canSwitch: Boolean(options.signOut),
    });
  });

  routes.post("/switch", async (context) => {
    const body = (await context.req.parseBody()) as Record<
      string,
      string | File
    >;
    const requestId = formValue(body, "request") ?? "";
    const pending = await readPending(requestId);
    const session = await options.getSession(context.req.raw.headers);
    if (
      !pending ||
      !session ||
      session.user.id !== pending.userId ||
      !options.signOut
    )
      return errorPage(
        400,
        "This request has expired",
        "Start again from the app.",
      );
    if (!parseLoopbackCallback(pending.redirectUri))
      return errorPage(
        400,
        "Invalid redirect",
        "The app's return address is not a loopback callback.",
      );
    await store.take(pendingKey(requestId));
    const ended = await options.signOut(context.req.raw.headers);
    // The same authorization request, started over: the person signs in as somebody else, and the
    // sign-in page returns here with the state, challenge and redirect the app sent.
    const again = new URL(`${base}/api/auth/oauth2/authorize`);
    again.searchParams.set("response_type", "code");
    again.searchParams.set("client_id", pending.clientId);
    again.searchParams.set("redirect_uri", pending.redirectUri);
    again.searchParams.set("scope", pending.scopes.join(" "));
    again.searchParams.set("code_challenge", pending.challenge);
    again.searchParams.set("code_challenge_method", "S256");
    if (pending.state) again.searchParams.set("state", pending.state);
    const headers = new Headers({
      location: `${base}/sign?returnTo=${encodeURIComponent(`${again.pathname}${again.search}`)}`,
      "cache-control": "no-store",
    });
    for (const cookie of ended?.headers.getSetCookie() ?? [])
      headers.append("set-cookie", cookie);
    return new Response(null, { status: 302, headers });
  });

  routes.post("/consent", async (context) => {
    const body = (await context.req.parseBody()) as Record<
      string,
      string | File
    >;
    const requestId = formValue(body, "request") ?? "";
    const pending = await readPending(requestId);
    if (!pending)
      return errorPage(
        400,
        "This request has expired",
        "Start again from the app.",
      );
    const session = await options.getSession(context.req.raw.headers);
    if (!session || session.user.id !== pending.userId)
      return errorPage(
        401,
        "Sign in first",
        "Sign in as the person who started this request, then try again.",
      );
    const callback = parseLoopbackCallback(pending.redirectUri);
    if (!callback)
      return errorPage(
        400,
        "Invalid redirect",
        "The app's return address is not a loopback callback.",
      );

    const taken = await store.take(pendingKey(requestId));
    if (!taken)
      return errorPage(
        400,
        "This request has expired",
        "Start again from the app.",
      );

    if (formValue(body, "decision") !== "allow")
      return redirectError(
        callback,
        "access_denied",
        "The person did not allow this app.",
        pending.state,
      );

    await allowScopes(session.user.id, pending.clientId, pending.scopes);
    const code = await issueCode({
      userId: pending.userId,
      clientId: pending.clientId,
      scopes: pending.scopes,
      redirectUri: callback.href,
      challenge: pending.challenge,
    });
    return redirectWithCode(callback, code, pending.state);
  });

  routes.post("/token", async (context) => {
    if (!withinLimit(context, "token")) return tooManyRequests(context);
    const contentType = context.req.header("content-type") ?? "";
    if (
      !contentType.toLowerCase().startsWith("application/x-www-form-urlencoded")
    )
      return jsonError(
        context,
        400,
        "invalid_request",
        "The token endpoint takes a form-encoded body.",
      );
    const body = (await context.req.parseBody()) as Record<
      string,
      string | File
    >;
    const grantType = formValue(body, "grant_type");
    const clientId = formValue(body, "client_id") ?? "";
    if (!isOAuthClientId(clientId))
      return jsonError(context, 400, "invalid_client", "Unknown client.");

    if (grantType === "authorization_code") {
      const code = formValue(body, "code") ?? "";
      const redirectUri = formValue(body, "redirect_uri") ?? "";
      const verifier = formValue(body, "code_verifier") ?? "";
      if (!code || !redirectUri || !verifier)
        return jsonError(
          context,
          400,
          "invalid_request",
          "The code, redirect_uri and code_verifier are required.",
        );

      // Taken before the verifier is checked: a wrong verifier burns the code too, so guessing
      // cannot be retried against the same authorization.
      const row = await store.take(codeKey(code));
      const parsed = codeGrantSchema.safeParse(row?.value);
      if (!parsed.success || parsed.data.kind !== "code")
        return jsonError(
          context,
          400,
          "invalid_grant",
          "This code is not valid.",
        );
      if (
        parsed.data.clientId !== clientId ||
        parsed.data.redirectUri !== redirectUri
      )
        return jsonError(
          context,
          400,
          "invalid_grant",
          "This code was not issued to this client and address.",
        );
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier))
        return jsonError(
          context,
          400,
          "invalid_grant",
          "The code verifier is malformed.",
        );
      if (!sameSecret(base64UrlSha256(verifier), parsed.data.challenge))
        return jsonError(
          context,
          400,
          "invalid_grant",
          "The code verifier does not match the challenge.",
        );

      /*
       * THE PERSON IS READ AGAIN BEFORE A TOKEN IS MINTED (#448, review point 2). A code is short
       * lived, but "short" is not "never": a code issued a minute before a removal must not become
       * a token after it. This is the same question the bearer asks on every request.
       */
      if (!(await personMayHoldToken(parsed.data.userId)))
        return jsonError(
          context,
          400,
          "invalid_grant",
          "This code belongs to an account that is no longer admitted.",
        );

      return context.json(
        await issueTokens({
          userId: parsed.data.userId,
          clientId,
          scopes: parsed.data.scopes,
          familyId: randomSecret(),
        }),
        200,
        { "cache-control": "no-store", pragma: "no-cache" },
      );
    }

    if (grantType === "refresh_token") {
      const refresh = formValue(body, "refresh_token") ?? "";
      if (!refresh)
        return jsonError(
          context,
          400,
          "invalid_request",
          "The refresh_token is required.",
        );

      // Rotation: this statement removes the token, so the next use of the old one finds nothing.
      const row = await store.take(refreshKey(refresh));
      const parsed = tokenGrantSchema.safeParse(row?.value);
      if (
        !parsed.success ||
        parsed.data.kind !== "refresh" ||
        parsed.data.clientId !== clientId
      )
        return jsonError(
          context,
          400,
          "invalid_grant",
          "This refresh token is not valid.",
        );

      /*
       * A REFRESH RECARREGES THE PERSON (#448, review point 2). Without this a removed person's
       * refresh kept minting brand-new access tokens for as long as it lived, which made the
       * removal temporary. Reading the person here means the next refresh after a removal fails,
       * and the answer is `invalid_grant`: the grant is gone, not merely forbidden.
       */
      if (!(await personMayHoldToken(parsed.data.userId)))
        return jsonError(
          context,
          400,
          "invalid_grant",
          "This refresh token belongs to an account that is no longer admitted.",
        );

      return context.json(
        await issueTokens({
          userId: parsed.data.userId,
          clientId,
          scopes: parsed.data.scopes,
          familyId: parsed.data.familyId,
        }),
        200,
        { "cache-control": "no-store", pragma: "no-cache" },
      );
    }

    return jsonError(
      context,
      400,
      "unsupported_grant_type",
      "Only authorization_code and refresh_token are supported.",
    );
  });

  routes.post("/revoke", async (context) => {
    if (!withinLimit(context, "revoke")) return tooManyRequests(context);
    const contentType = context.req.header("content-type") ?? "";
    if (
      !contentType.toLowerCase().startsWith("application/x-www-form-urlencoded")
    )
      return jsonError(
        context,
        400,
        "invalid_request",
        "The revocation endpoint takes a form-encoded body.",
      );
    const body = (await context.req.parseBody()) as Record<
      string,
      string | File
    >;
    const token = formValue(body, "token") ?? "";
    if (!token)
      return jsonError(
        context,
        400,
        "invalid_request",
        "The token is required.",
      );
    await store.remove(accessKey(token));
    await store.remove(refreshKey(token));
    // RFC 7009: an unknown or already revoked token is a success, never a hint that it existed.
    return new Response(null, {
      status: 200,
      headers: { "cache-control": "no-store", pragma: "no-cache" },
    });
  });

  const middleware: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    const pathname = new URL(context.req.url).pathname;
    const token = bearerToken(context.req.header("authorization") ?? null);
    if (!token?.startsWith(ACCESS_TOKEN_PREFIX)) return next();

    const verdict = await authenticate(
      token,
      pathname,
      context.req.method,
      context.req.header("openbot-organization") ?? null,
    );
    if (verdict.kind === "none") return next();
    if (verdict.kind === "refused") {
      if (verdict.status === 404)
        return context.json({ error: verdict.error }, 404);
      return context.json({ error: verdict.error }, verdict.status, {
        "www-authenticate":
          verdict.status === 403
            ? `Bearer error="insufficient_scope", scope="${verdict.scope ?? ""}"`
            : 'Bearer error="invalid_token"',
      });
    }
    /*
     * THE IDENTITY GRANT ANSWERS ONE ROUTE AND STOPS (#448). `/api/me` is written as
     * `{user:{id,email,name}}` here, from the person the token was minted for, and `next` is never
     * called: no later middleware, no route, and nothing added to this tree later can be reached
     * with a guest's bearer, because none of them is ever entered.
     */
    if (verdict.kind === "identity")
      return context.json({
        user: {
          id: verdict.person.id,
          email: verdict.person.email,
          name: verdict.person.name ?? null,
        },
      });

    context.set("oauthActor", verdict.actor);
    context.set("oauthScopes", verdict.scopes);
    if (verdict.organizationId)
      context.set("organizationId", verdict.organizationId);
    await next();
  };

  async function resolveRequestActor(request: Request): Promise<{
    id: string;
    name: string;
    role: "admin" | "user";
  } | null> {
    const token = bearerToken(request.headers.get("authorization"));
    if (!token?.startsWith(ACCESS_TOKEN_PREFIX)) return null;
    const pathname = new URL(request.url).pathname;
    const verdict = await authenticate(
      token,
      pathname,
      request.method,
      request.headers.get("openbot-organization"),
    );
    if (verdict.kind !== "actor") return null;
    return {
      id: verdict.actor.id,
      name: displayName(verdict.actor),
      role: verdict.actor.role,
    };
  }

  return {
    routes,
    middleware,
    resolveRequestActor,
    metadata: () =>
      Response.json(
        {
          issuer,
          authorization_endpoint: `${base}/api/auth/oauth2/authorize`,
          token_endpoint: `${base}/api/auth/oauth2/token`,
          revocation_endpoint: `${base}/api/auth/oauth2/revoke`,
          scopes_supported: [...OAUTH_SCOPES],
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          token_endpoint_auth_methods_supported: ["none"],
          revocation_endpoint_auth_methods_supported: ["none"],
          code_challenge_methods_supported: ["S256"],
        },
        { headers: { "cache-control": "no-store" } },
      ),
  };
}
