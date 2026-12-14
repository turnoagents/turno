/**
 * A role-less guest's app token (`oba_`), minted by the real OAuth provider (#448, #480).
 *
 * The provider is the one the server builds, over an in-memory store, and the token is minted the way
 * an app mints one: the consent screen, the allow, then the code exchange. The guest has no role, so
 * the provider grants the identity scope only (`people:read`). Its `resolveRequestActor` is the function
 * the runtime's identity gets for an `oba_` bearer (`index.ts`, `resolveOAuth`).
 */
import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { createOAuthProvider, type OAuthProvider } from "../../src/auth/oauth";
import type { OAuthStore } from "../../src/auth/oauth-store";

const GUEST = {
  id: "guest-app-1",
  email: "guest-app@example.test",
  name: "Guest",
};
const BASE = "http://127.0.0.1:3010";
const REDIRECT = "http://127.0.0.1:4321/callback";
const CLIENT = "openbot-desktop-oauth";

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

/** Mints `people:read` for the guest and returns the token with the provider's resolver. */
export async function guestAppToken(): Promise<{
  token: string;
  resolveRequestActor: OAuthProvider["resolveRequestActor"];
}> {
  const clock = () => new Date();
  const provider = createOAuthProvider({
    store: memoryStore(clock),
    getSession: async () => ({ user: GUEST }),
    signOut: async () => new Response(null),
    loadActor: async () => null, // no role: the workspace is closed to this person
    loadIdentity: async (id) => (id === GUEST.id ? GUEST : null),
    isVerified: async (id) => id === GUEST.id,
    isRevoked: async () => false,
    guests: true,
    organizations: {
      ownFor: async () => null,
      isMember: async () => false,
    },
    baseUrl: BASE,
    productName: "Turno",
    now: clock,
  });
  const app = new Hono();
  app.route("/api/auth/oauth2", provider.routes);

  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const authorize = new URL(`${BASE}/api/auth/oauth2/authorize`);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("client_id", CLIENT);
  authorize.searchParams.set("redirect_uri", REDIRECT);
  authorize.searchParams.set("scope", "people:read");
  authorize.searchParams.set("state", "state-guest-app");
  authorize.searchParams.set("code_challenge", challenge);
  authorize.searchParams.set("code_challenge_method", "S256");

  const started = await app.request(authorize.href);
  if (started.status !== 302) throw new Error(`authorize: ${started.status}`);
  const consent = new URL(started.headers.get("location") ?? "");
  const request = consent.searchParams.get("request") ?? "";
  const page = await app.request(
    `${consent.pathname}?request=${encodeURIComponent(request)}`,
  );
  if (page.status !== 200) throw new Error(`consent page: ${page.status}`);

  const answer = await app.request("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ request, decision: "allow" }).toString(),
  });
  if (answer.status !== 302) throw new Error(`consent: ${answer.status}`);
  const code = new URL(answer.headers.get("location") ?? "").searchParams.get(
    "code",
  );
  if (!code) throw new Error("consent answered without a code");

  const exchanged = await app.request("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id: CLIENT,
      code_verifier: verifier,
    }).toString(),
  });
  if (exchanged.status !== 200) throw new Error(`token: ${exchanged.status}`);
  const body = (await exchanged.json()) as { access_token?: string };
  if (!body.access_token?.startsWith("oba_"))
    throw new Error("the provider did not issue an oba_ token");
  return {
    token: body.access_token,
    resolveRequestActor: provider.resolveRequestActor,
  };
}
