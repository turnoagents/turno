import { describe, expect, test } from "bun:test";
import { encryptSecret } from "../src/credentials";
import {
  type GithubTokenDeps,
  GithubUseError,
  githubTokenFor,
} from "../src/identity/github-token-use";
import {
  GithubRefreshError,
  type GithubUserToken,
  githubRefreshExpired,
  githubTokenNeedsRefresh,
  parseGithubUserToken,
  refreshGithubUserToken,
  serializeGithubUserToken,
} from "../src/identity/github-user-token";
import type { IdentityLink } from "../src/identity/types";

const KEY = Buffer.from(
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "hex",
).toString("base64");
const now = new Date("2026-11-14T12:00:00.000Z");

function token(overrides: Partial<GithubUserToken> = {}): GithubUserToken {
  return {
    accessToken: "ghu_access",
    refreshToken: "ghr_refresh",
    expiresAt: new Date(now.getTime() + 8 * 60 * 60_000).toISOString(),
    refreshTokenExpiresAt: new Date(
      now.getTime() + 180 * 24 * 60 * 60_000,
    ).toISOString(),
    ...overrides,
  };
}

/** A fetch that records what it was sent and answers with `body`. */
function answering(body: unknown, status = 200) {
  const calls: Array<{ url: string; body: string }> = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: String(init?.body ?? "") });
    return Response.json(body, { status });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("the token a link stores", () => {
  test("reads back what it wrote, and refuses anything else", () => {
    const stored = serializeGithubUserToken(token());
    expect(parseGithubUserToken(stored)).toEqual(token());
    expect(parseGithubUserToken("not json")).toBeNull();
    expect(
      parseGithubUserToken(JSON.stringify({ accessToken: "" })),
    ).toBeNull();
    // A pair with no refresh token is a real state: GitHub may issue tokens that never expire.
    expect(
      parseGithubUserToken(
        JSON.stringify({ accessToken: "ghu_x", refreshToken: null }),
      ),
    ).toEqual({
      accessToken: "ghu_x",
      refreshToken: null,
      expiresAt: null,
      refreshTokenExpiresAt: null,
    });
  });

  test("a token is refreshed inside the margin, not before", () => {
    const expiresIn = (minutes: number) =>
      token({
        expiresAt: new Date(now.getTime() + minutes * 60_000).toISOString(),
      });
    expect(githubTokenNeedsRefresh(expiresIn(11), now.getTime())).toBe(false);
    expect(githubTokenNeedsRefresh(expiresIn(9), now.getTime())).toBe(true);
    expect(githubTokenNeedsRefresh(expiresIn(-1), now.getTime())).toBe(true);
    // No stated expiry: nothing to go by, so the token is used as it is.
    expect(
      githubTokenNeedsRefresh(token({ expiresAt: null }), now.getTime()),
    ).toBe(false);
  });

  test("an expired refresh token is a sign-in, not a refresh", () => {
    expect(
      githubRefreshExpired(
        token({
          refreshTokenExpiresAt: new Date(now.getTime() - 1).toISOString(),
        }),
        now.getTime(),
      ),
    ).toBe(true);
    expect(githubRefreshExpired(token(), now.getTime())).toBe(false);
  });
});

describe("renewing a user token", () => {
  test("keeps the refresh token when GitHub does not send a new one", async () => {
    const { impl, calls } = answering({
      access_token: "ghu_new",
      expires_in: 28_800,
      token_type: "bearer",
    });
    const next = await refreshGithubUserToken(
      { clientId: "app-id", clientSecret: "app-secret", token: token() },
      impl,
      now,
    );
    // This is the field a careless implementation drops, and the next refresh then fails.
    expect(next.refreshToken).toBe("ghr_refresh");
    expect(next.accessToken).toBe("ghu_new");
    expect(next.expiresAt).toBe(
      new Date(now.getTime() + 28_800_000).toISOString(),
    );
    expect(next.refreshTokenExpiresAt).toBe(token().refreshTokenExpiresAt);
    const sent = JSON.parse(calls[0]!.body);
    expect(sent).toMatchObject({
      client_id: "app-id",
      client_secret: "app-secret",
      grant_type: "refresh_token",
      refresh_token: "ghr_refresh",
    });
  });

  test("takes a rotated refresh token when GitHub sends one", async () => {
    const { impl } = answering({
      access_token: "ghu_new",
      refresh_token: "ghr_new",
      expires_in: 28_800,
      refresh_token_expires_in: 15_552_000,
    });
    const next = await refreshGithubUserToken(
      { clientId: "app-id", clientSecret: "app-secret", token: token() },
      impl,
      now,
    );
    expect(next.refreshToken).toBe("ghr_new");
    expect(next.refreshTokenExpiresAt).toBe(
      new Date(now.getTime() + 15_552_000_000).toISOString(),
    );
  });

  test("a rejection in a 200 body, a bad status and an unreadable answer all refuse", async () => {
    for (const [body, status] of [
      [{ error: "bad_refresh_token" }, 200],
      [{ access_token: "ghu_new" }, 401],
      [{ access_token: "" }, 200],
    ] as const) {
      const { impl } = answering(body, status);
      await expect(
        refreshGithubUserToken(
          { clientId: "app-id", clientSecret: "app-secret", token: token() },
          impl,
          now,
        ),
      ).rejects.toBeInstanceOf(GithubRefreshError);
    }
  });

  test("no refresh token and a spent one are refused without touching the network", async () => {
    let called = false;
    const impl = (async () => {
      called = true;
      return Response.json({});
    }) as unknown as typeof fetch;
    await expect(
      refreshGithubUserToken(
        {
          clientId: "app-id",
          clientSecret: "app-secret",
          token: token({ refreshToken: null }),
        },
        impl,
        now,
      ),
    ).rejects.toBeInstanceOf(GithubRefreshError);
    await expect(
      refreshGithubUserToken(
        {
          clientId: "app-id",
          clientSecret: "app-secret",
          token: token({
            refreshTokenExpiresAt: new Date(now.getTime() - 1).toISOString(),
          }),
        },
        impl,
        now,
      ),
    ).rejects.toBeInstanceOf(GithubRefreshError);
    expect(called).toBe(false);
  });
});

describe("the token one person's Bot calls GitHub with", () => {
  function fixture(overrides: {
    link?: Partial<IdentityLink> | null;
    stored?: GithubUserToken | null;
    now?: Date;
  }) {
    const writes: string[] = [];
    const state = {
      encrypted: overrides.stored ? "" : null,
    };
    const link = (overrides.link === undefined
      ? { status: "active", credentialId: "cred-1", handle: "ada" }
      : overrides.link) as unknown as IdentityLink | null;
    const deps = {
      linkFor: async () => link,
      credentials: {
        readSecret: async () => {
          if (!link?.credentialId || !overrides.stored) return null;
          if (overrides.stored === null) return null;
          if (!state.encrypted)
            state.encrypted = await encryptSecret(
              KEY,
              serializeGithubUserToken(overrides.stored),
            );
          return { encryptedValue: state.encrypted, revokedAt: null };
        },
        updateSecret: async (_id: string, encrypted: string) => {
          state.encrypted = encrypted;
          writes.push(encrypted);
        },
      },
      encryptionKey: KEY,
      clientId: "app-id",
      clientSecret: "app-secret",
      now: () => overrides.now ?? now,
    } as unknown as GithubTokenDeps;
    return { deps, writes, state };
  }

  test("uses the token as it stands when it is not near expiry", async () => {
    const f = fixture({ stored: token() });
    const use = await githubTokenFor(f.deps, "ada");
    expect(use).toEqual({
      accessToken: "ghu_access",
      login: "ada",
      refreshed: false,
    });
    expect(f.writes).toEqual([]);
  });

  test("renews it and writes the rotated pair back to the same credential", async () => {
    const near = token({
      expiresAt: new Date(now.getTime() + 60_000).toISOString(),
    });
    const f = fixture({ stored: near });
    // The fixture's readSecret must answer the encrypted form, so write it first.
    f.state.encrypted = await encryptSecret(
      KEY,
      serializeGithubUserToken(near),
    );
    f.deps.fetchImpl = answering({
      access_token: "ghu_rotated",
      expires_in: 28_800,
    }).impl;
    const use = await githubTokenFor(f.deps, "ada");
    expect(use.accessToken).toBe("ghu_rotated");
    expect(use.refreshed).toBe(true);
    // One write, to the credential the link names, and it decrypts to the new token.
    expect(f.writes).toHaveLength(1);
    const written = parseGithubUserToken(
      await (await import("../src/credentials")).decryptSecret(
        KEY,
        f.writes[0]!,
      ),
    );
    expect(written?.accessToken).toBe("ghu_rotated");
    expect(written?.refreshToken).toBe("ghr_refresh");
  });

  test("no link, a revoked credential and a refused refresh all mean sign in again", async () => {
    await expect(
      githubTokenFor(fixture({ link: null }).deps, "ada"),
    ).rejects.toBeInstanceOf(GithubUseError);
    await expect(
      githubTokenFor(
        fixture({ link: { status: "needs_reconnect" } }).deps,
        "ada",
      ),
    ).rejects.toBeInstanceOf(GithubUseError);
    await expect(
      githubTokenFor(
        fixture({ link: { status: "active", credentialId: null } }).deps,
        "ada",
      ),
    ).rejects.toBeInstanceOf(GithubUseError);

    const near = token({
      expiresAt: new Date(now.getTime() + 60_000).toISOString(),
    });
    const f = fixture({ stored: near });
    f.state.encrypted = await encryptSecret(
      KEY,
      serializeGithubUserToken(near),
    );
    f.deps.fetchImpl = answering({ error: "bad_refresh_token" }).impl;
    await expect(githubTokenFor(f.deps, "ada")).rejects.toBeInstanceOf(
      GithubUseError,
    );
    // A refused refresh writes nothing.
    expect(f.writes).toEqual([]);
  });
});
