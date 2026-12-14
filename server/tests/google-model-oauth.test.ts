import { describe, expect, test } from "bun:test";
import {
  createGoogleModelOAuth,
  type GoogleModelOAuthOptions,
} from "../src/agents/google-model-oauth";

/**
 * The web Google sign-in, without Google.
 *
 * The service is given a credential store and a fetch, so the flow, the encryption, the refresh and
 * the states can be read here without a database or a network. What is asserted is the contract the
 * first-run screen speaks: a URL to open, a state to poll, and a token set no response ever returns.
 */

const encryptionKey = Buffer.alloc(32, 7).toString("base64");

function store() {
  const rows = new Map<
    string,
    { encryptedValue: string; revokedAt: Date | null }
  >();
  const keys = new Map<string, string>();
  let next = 0;
  return {
    rows,
    async create(value: { keyId: string; encryptedValue: string }) {
      const id = `credential-${next++}`;
      rows.set(id, { encryptedValue: value.encryptedValue, revokedAt: null });
      keys.set(value.keyId, id);
      return { id, revokedAt: null };
    },
    async updateSecret(id: string, encryptedValue: string) {
      const row = rows.get(id);
      if (!row || row.revokedAt) throw new Error("not live");
      row.encryptedValue = encryptedValue;
    },
    async revoke(id: string) {
      const row = rows.get(id);
      if (!row) throw new Error("missing");
      row.revokedAt = new Date();
      return row.revokedAt;
    },
    async findLiveByKey() {
      for (const [id, row] of rows) if (!row.revokedAt) return { id };
      return null;
    },
    async readSecret(id: string) {
      return rows.get(id) ?? null;
    },
  };
}

function service(
  options: {
    store?: ReturnType<typeof store>;
    fetch?: typeof fetch;
    now?: () => number;
  } = {},
) {
  const credentials = options.store ?? store();
  const calls: { url: string; body: URLSearchParams }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      body: new URLSearchParams(String(init?.body ?? "")),
    });
    if (url.includes("/revoke")) return new Response("", { status: 200 });
    return Response.json({
      access_token: "access-token",
      refresh_token: "refresh-token",
      expires_in: 3600,
      scope: "scope",
      token_type: "Bearer",
    });
  };
  const oauth = createGoogleModelOAuth({
    store: credentials,
    encryptionKey,
    clientId: "web-client",
    clientSecret: "client-secret",
    quotaProject: "turno-project",
    redirectUrl:
      "https://turno.example/api/admin/model-accounts/google/callback",
    appUrl: "https://turno.example",
    fetch: options.fetch ?? fetchImpl,
    now: options.now,
  } satisfies GoogleModelOAuthOptions);
  return { oauth, credentials, calls };
}

describe("Google model sign-in", () => {
  test("start answers Google's consent URL with PKCE and offline access", async () => {
    const { oauth } = service();
    const started = await oauth.start("admin-1");
    const url = new URL(started.verificationUrl);
    expect(started.userCode).toBe("");
    expect(started.pollInterval).toBe(2);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("client_id")).toBe("web-client");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://turno.example/api/admin/model-accounts/google/callback",
    );
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toHaveLength(43);
    expect(url.searchParams.get("scope")).toContain("cloud-platform");
    expect(url.searchParams.get("state")).toBeTruthy();
  });

  test("the callback stores an encrypted token set and the person reads connected", async () => {
    const { oauth, credentials, calls } = service();
    const started = await oauth.start("admin-1");
    const state = new URL(started.verificationUrl).searchParams.get("state")!;

    expect(await oauth.poll("admin-1")).toEqual({ state: "pending" });
    const result = await oauth.callback({
      state,
      code: "code-1",
      error: undefined,
    });

    expect(result.redirectTo).toBe("https://turno.example/?google=connected");
    expect(calls[0]?.body.get("code_verifier")).toBeTruthy();
    expect(calls[0]?.body.get("client_secret")).toBe("client-secret");
    expect(await oauth.connected()).toEqual({ connected: true });
    expect(await oauth.poll("admin-1")).toEqual({ state: "connected" });

    const stored = [...credentials.rows.values()][0]!;
    expect(stored.encryptedValue).not.toContain("refresh-token");
    expect(stored.encryptedValue).not.toContain("access-token");
  });

  test("denying at Google is a state, not a connected account", async () => {
    const { oauth } = service();
    const started = await oauth.start("admin-1");
    const state = new URL(started.verificationUrl).searchParams.get("state")!;

    const result = await oauth.callback({
      state,
      code: undefined,
      error: "access_denied",
    });

    expect(result.redirectTo).toBe("https://turno.example/?google=denied");
    expect(await oauth.connected()).toEqual({ connected: false });
    expect(await oauth.poll("admin-1")).toEqual({ state: "cancelled" });
  });

  test("a pending sign-in expires after fifteen minutes", async () => {
    let clock = 1_000_000;
    const { oauth } = service({ now: () => clock });
    await oauth.start("admin-1");
    clock += 15 * 60_000;
    expect(await oauth.poll("admin-1")).toEqual({ state: "expired" });
  });

  test("cancel drops the pending flow", async () => {
    const { oauth } = service();
    await oauth.start("admin-1");
    expect(await oauth.cancel("admin-1")).toEqual({ state: "cancelled" });
    expect(await oauth.poll("admin-1")).toEqual({ state: "cancelled" });
  });

  test("an expired access token is refreshed and written back", async () => {
    let clock = 1_000_000;
    const { oauth, credentials, calls } = service({ now: () => clock });
    const started = await oauth.start("admin-1");
    const state = new URL(started.verificationUrl).searchParams.get("state")!;
    await oauth.callback({ state, code: "code-1", error: undefined });

    expect(await oauth.accessToken()).toBe("access-token");
    expect(calls).toHaveLength(1);

    clock += 3_600_000;
    expect(await oauth.accessToken()).toBe("access-token");
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body.get("grant_type")).toBe("refresh_token");
    expect(calls[1]?.body.get("refresh_token")).toBe("refresh-token");
    expect([...credentials.rows.values()][0]?.encryptedValue).toBeTruthy();
  });

  test("disconnect revokes the row and the Google grant", async () => {
    const { oauth, credentials, calls } = service();
    const started = await oauth.start("admin-1");
    const state = new URL(started.verificationUrl).searchParams.get("state")!;
    await oauth.callback({ state, code: "code-1", error: undefined });

    expect(await oauth.disconnect("admin-1")).toEqual({ connected: false });
    expect(await oauth.connected()).toEqual({ connected: false });
    expect(calls.some((call) => call.url.includes("/revoke"))).toBe(true);
    expect([...credentials.rows.values()][0]?.revokedAt).toBeInstanceOf(Date);
  });
});
