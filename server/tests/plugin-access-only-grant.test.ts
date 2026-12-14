import { describe, expect, test } from "bun:test";
import {
  accessGrantExpired,
  decodeAccessOnlyGrant,
  encodeAccessOnlyGrant,
} from "../src/plugins/access-only-grant";
import { listTools, McpServerError } from "../src/plugins/mcp";
import { redeemAuthorizationCode } from "../src/plugins/oauth";

describe("access-only grants", () => {
  test("preserves old refresh tokens and rejects a damaged tagged grant", () => {
    expect(decodeAccessOnlyGrant("legacy-refresh-token")).toBeNull();
    expect(() =>
      decodeAccessOnlyGrant("openbot-access-only-v1:{broken"),
    ).toThrow();
    const grant = { accessToken: "test-access", expiresAt: 1000 };
    expect(decodeAccessOnlyGrant(encodeAccessOnlyGrant(grant))).toEqual(grant);
    expect(accessGrantExpired({ accessOnlyExpiresAt: 1000 }, 999)).toBe(false);
    expect(accessGrantExpired({ accessOnlyExpiresAt: 1000 }, 1000)).toBe(true);
    expect(accessGrantExpired({}, 1000)).toBe(false);
  });

  test("accepts an access token without a refresh token, with its expiry", async () => {
    const fetchBefore = globalThis.fetch;
    globalThis.fetch = (async () =>
      Response.json({
        access_token: "test-access",
        expires_in: 60,
        scope: "read",
      })) as typeof fetch;
    const before = Date.now();
    try {
      const grant = await redeemAuthorizationCode({
        tokenUrl: "https://vendor.example/token",
        clientId: "client",
        clientSecret: "",
        code: "code",
        redirectUri: "https://example.test/callback",
        verifier: "verifier",
      });
      expect(grant?.scope).toBe("read");
      const stored = decodeAccessOnlyGrant(grant?.refreshToken ?? "");
      expect(stored?.accessToken).toBe("test-access");
      expect(stored?.expiresAt).toBeGreaterThanOrEqual(before + 60_000);
      expect(stored?.expiresAt).toBeLessThanOrEqual(Date.now() + 60_000);
    } finally {
      globalThis.fetch = fetchBefore;
    }
  });

  test("a confidential client uses Basic without placing its secret in the body", async () => {
    const fetchBefore = globalThis.fetch;
    let request: RequestInit | undefined;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      request = init;
      return Response.json({ refresh_token: "refresh" });
    }) as typeof fetch;
    try {
      await redeemAuthorizationCode({
        tokenUrl: "https://vendor.example/token",
        clientId: "client",
        clientSecret: "secret",
        code: "code",
        redirectUri: "https://example.test/callback",
        verifier: "verifier",
        tokenAuthMethod: "client_secret_basic",
      });
      expect(new Headers(request?.headers).get("authorization")).toBe(
        `Basic ${Buffer.from("client:secret").toString("base64")}`,
      );
      expect(
        new URLSearchParams(String(request?.body)).has("client_secret"),
      ).toBe(false);
    } finally {
      globalThis.fetch = fetchBefore;
    }
  });

  test("an MCP 401 retains its status for reconnection handling", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("unauthorized", { status: 401 }),
    });
    try {
      let caught: unknown;
      try {
        await listTools({ url: `${server.url}mcp`, token: "test-access" });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(McpServerError);
      expect((caught as McpServerError).status).toBe(401);
    } finally {
      server.stop(true);
    }
  });
});
