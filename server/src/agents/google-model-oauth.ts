import { createHash, randomBytes } from "node:crypto";
import {
  type CredentialSecretReader,
  type CredentialStore,
  decryptSecret,
  encryptSecret,
} from "../credentials";

/**
 * "Sign in with Google" for the deployment's model account, on the web.
 *
 * The desktop app already has this flow in Rust (`desktop/src-tauri/src/provider_oauth.rs`): a
 * loopback listener, PKCE, and the refresh token in a private file. A server cannot listen on the
 * person's loopback, so the web flow is the other shape Google documents: a Web application client,
 * an HTTPS callback on this deployment, and the refresh token in the credential vault. The two
 * clients belong to the same project, consent screen and scopes; only the callback differs.
 *
 * WHAT IS STORED. The encrypted value is the token set as JSON: access token, refresh token, expiry,
 * scope and quota project. Nothing else. The client secret stays in the deployment's environment,
 * never in the row and never in a response.
 *
 * WHAT A CALLER SEES. `start` answers a URL to open and a poll interval; `poll` answers one of the
 * states the first-run screen already knows (`pending`, `connected`, `expired`, `cancelled`,
 * `denied`, `failed`). `connected` and `disconnect` are the account status and the off switch.
 * `accessToken` is for the runtime: it refreshes before expiry and writes the rotated pair back.
 *
 * The pending flow lives in this process. A deployment with several replicas sends the callback to
 * whichever replica is behind the load balancer, so a pending sign-in is only reliable with one
 * replica; the state is bound to the person who started it and expires in fifteen minutes.
 */

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const SCOPES =
  "https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/generative-language.retriever";
const KEY_ID = "google-model-oauth";
const PROVIDER = "google";
const FLOW_MINUTES = 15;
const REFRESH_MARGIN_MS = 120_000;

export type GoogleModelOAuthState =
  | "pending"
  | "connected"
  | "expired"
  | "cancelled"
  | "denied"
  | "failed";

type Tokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope: string;
  quotaProject: string;
};

type Pending = {
  actorUserId: string;
  verifier: string;
  deadline: number;
  state: GoogleModelOAuthState;
};

export type GoogleModelOAuthOptions = {
  store: Pick<
    CredentialStore,
    "create" | "updateSecret" | "revoke" | "findLiveByKey"
  > &
    CredentialSecretReader;
  encryptionKey: string;
  clientId: string;
  clientSecret: string;
  quotaProject: string;
  redirectUrl: string;
  /** Where a finished sign-in returns the browser. The page origin, not the API's. */
  appUrl: string;
  fetch?: typeof fetch;
  now?: () => number;
};

export type GoogleModelOAuth = {
  start(actorUserId: string): Promise<{
    userCode: string;
    verificationUrl: string;
    pollInterval: number;
  }>;
  poll(actorUserId: string): Promise<{ state: GoogleModelOAuthState }>;
  cancel(actorUserId: string): Promise<{ state: "cancelled" }>;
  connected(): Promise<{ connected: boolean }>;
  disconnect(actorUserId: string): Promise<{ connected: false }>;
  /** The callback the browser lands on. Public by design: the state is the credential. */
  callback(input: {
    state: string | undefined;
    code: string | undefined;
    error: string | undefined;
  }): Promise<{ redirectTo: string }>;
  /** A fresh access token, for the run path. Null when nobody connected an account. */
  accessToken(): Promise<string | null>;
};

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function randomToken(): string {
  return base64Url(randomBytes(32));
}

function challengeFor(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function parseTokens(value: string): Tokens {
  const parsed = JSON.parse(value) as Partial<Tokens>;
  if (
    typeof parsed.accessToken !== "string" ||
    typeof parsed.refreshToken !== "string" ||
    typeof parsed.expiresAt !== "number" ||
    typeof parsed.scope !== "string" ||
    typeof parsed.quotaProject !== "string"
  )
    throw new Error("The Google sign-in is unreadable. Sign in again.");
  return parsed as Tokens;
}

export function createGoogleModelOAuth(
  options: GoogleModelOAuthOptions,
): GoogleModelOAuth {
  const request = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const pending = new Map<string, Pending>();
  const byActor = new Map<string, string>();

  function finish(actorUserId: string): void {
    const state = byActor.get(actorUserId);
    if (state) pending.delete(state);
    byActor.delete(actorUserId);
  }

  async function read(): Promise<{ id: string; tokens: Tokens } | null> {
    const live = await options.store.findLiveByKey({
      kind: "model",
      provider: PROVIDER,
      keyId: KEY_ID,
    });
    if (!live) return null;
    const secret = await options.store.readSecret(live.id);
    if (!secret || secret.revokedAt) return null;
    const plaintext = await decryptSecret(
      options.encryptionKey,
      secret.encryptedValue,
    );
    return { id: live.id, tokens: parseTokens(plaintext) };
  }

  async function write(tokens: Tokens, previousId?: string): Promise<void> {
    const encryptedValue = await encryptSecret(
      options.encryptionKey,
      JSON.stringify(tokens),
    );
    const value = {
      kind: "model" as const,
      provider: PROVIDER,
      keyId: KEY_ID,
      metadata: {
        connectedAt: new Date(now()).toISOString(),
        scope: tokens.scope,
        quotaProject: tokens.quotaProject,
      },
      encryptedValue,
    };
    if (previousId) {
      await options.store.updateSecret(previousId, encryptedValue);
      return;
    }
    const live = await options.store.findLiveByKey({
      kind: "model",
      provider: PROVIDER,
      keyId: KEY_ID,
    });
    if (live) {
      await options.store.updateSecret(live.id, encryptedValue);
      return;
    }
    await options.store.create(value);
  }

  async function exchange(code: string, verifier: string) {
    const response = await request(TOKEN_URL, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: options.clientId,
        client_secret: options.clientSecret,
        redirect_uri: options.redirectUrl,
        code_verifier: verifier,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Google refused the sign-in.");
    }
    const body = (await response.json()) as {
      access_token?: unknown;
      refresh_token?: unknown;
      expires_in?: unknown;
      scope?: unknown;
    };
    if (
      typeof body.access_token !== "string" ||
      typeof body.refresh_token !== "string" ||
      typeof body.expires_in !== "number"
    )
      throw new Error("Google returned an incomplete sign-in.");
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      expiresAt: now() + Math.max(60, body.expires_in) * 1000,
      scope: typeof body.scope === "string" ? body.scope : SCOPES,
      quotaProject: options.quotaProject,
    } satisfies Tokens;
  }

  async function refresh(tokens: Tokens): Promise<Tokens> {
    const response = await request(TOKEN_URL, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokens.refreshToken,
        client_id: options.clientId,
        client_secret: options.clientSecret,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Google refused to refresh the sign-in.");
    }
    const body = (await response.json()) as {
      access_token?: unknown;
      refresh_token?: unknown;
      expires_in?: unknown;
    };
    if (
      typeof body.access_token !== "string" ||
      typeof body.expires_in !== "number"
    )
      throw new Error("Google returned an incomplete refresh.");
    return {
      ...tokens,
      accessToken: body.access_token,
      refreshToken:
        typeof body.refresh_token === "string"
          ? body.refresh_token
          : tokens.refreshToken,
      expiresAt: now() + Math.max(60, body.expires_in) * 1000,
    };
  }

  return {
    async start(actorUserId) {
      finish(actorUserId);
      const state = randomToken();
      const verifier = randomToken();
      const url = new URL(AUTH_URL);
      url.searchParams.set("client_id", options.clientId);
      url.searchParams.set("redirect_uri", options.redirectUrl);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", SCOPES);
      url.searchParams.set("access_type", "offline");
      // Consent every time, so a reconnect returns a refresh token rather than only an access token.
      url.searchParams.set("prompt", "consent");
      url.searchParams.set("include_granted_scopes", "true");
      url.searchParams.set("state", state);
      url.searchParams.set("code_challenge", challengeFor(verifier));
      url.searchParams.set("code_challenge_method", "S256");
      pending.set(state, {
        actorUserId,
        verifier,
        deadline: now() + FLOW_MINUTES * 60_000,
        state: "pending",
      });
      byActor.set(actorUserId, state);
      return {
        // Google's web flow has no code to type. The field stays in the contract the first-run
        // screen already speaks; the screen shows the link instead.
        userCode: "",
        verificationUrl: url.toString(),
        pollInterval: 2,
      };
    },

    async poll(actorUserId) {
      const state = byActor.get(actorUserId);
      const flow = state ? pending.get(state) : undefined;
      if (!flow) {
        const live = await read();
        return { state: live ? "connected" : "cancelled" };
      }
      if (flow.state === "pending" && now() >= flow.deadline) {
        pending.delete(state as string);
        byActor.delete(actorUserId);
        return { state: "expired" };
      }
      return { state: flow.state };
    },

    async cancel(actorUserId) {
      finish(actorUserId);
      return { state: "cancelled" };
    },

    async connected() {
      try {
        return { connected: (await read()) !== null };
      } catch {
        return { connected: false };
      }
    },

    async disconnect(_actorUserId) {
      const live = await read().catch(() => null);
      if (live) {
        // Withdraw the grant at Google too, so the row is not the only place it ends.
        await request(
          `${REVOKE_URL}?token=${encodeURIComponent(live.tokens.refreshToken)}`,
          {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            signal: AbortSignal.timeout(10_000),
          },
        ).catch(() => undefined);
        await options.store.revoke(live.id).catch(() => undefined);
      }
      return { connected: false };
    },

    async callback({ state, code, error }) {
      const back = new URL(options.appUrl);
      const flow = state ? pending.get(state) : undefined;
      if (!flow) {
        back.searchParams.set("google", "failed");
        return { redirectTo: back.toString() };
      }
      const actorUserId = flow.actorUserId;
      if (flow.state !== "pending" || now() >= flow.deadline) {
        finish(actorUserId);
        back.searchParams.set("google", "expired");
        return { redirectTo: back.toString() };
      }
      if (error) {
        flow.state = error === "access_denied" ? "denied" : "failed";
        pending.delete(state as string);
        byActor.delete(actorUserId);
        back.searchParams.set(
          "google",
          flow.state === "denied" ? "denied" : "failed",
        );
        return { redirectTo: back.toString() };
      }
      if (!code) {
        flow.state = "failed";
        pending.delete(state as string);
        byActor.delete(actorUserId);
        back.searchParams.set("google", "failed");
        return { redirectTo: back.toString() };
      }
      try {
        const tokens = await exchange(code, flow.verifier);
        await write(tokens);
        flow.state = "connected";
        pending.delete(state as string);
        byActor.delete(actorUserId);
        back.searchParams.set("google", "connected");
      } catch {
        flow.state = "failed";
        pending.delete(state as string);
        byActor.delete(actorUserId);
        back.searchParams.set("google", "failed");
      }
      return { redirectTo: back.toString() };
    },

    async accessToken() {
      const live = await read();
      if (!live) return null;
      if (live.tokens.expiresAt > now() + REFRESH_MARGIN_MS)
        return live.tokens.accessToken;
      const next = await refresh(live.tokens);
      await write(next, live.id);
      return next.accessToken;
    },
  };
}
