import { z } from "zod";
import { OAUTH_REQUEST_TIMEOUT_MS } from "../timeouts";

/**
 * The user-to-server token of the deployment's GitHub App, kept fresh.
 *
 * WHAT THIS TOKEN IS FOR. A GitHub App can act as the app (an installation token: GitHub draws the
 * account as `<app>[bot]`) or as the person who signed in to it (a user-to-server token: GitHub
 * draws `<app>` beside the person's own avatar, and every issue, comment and commit reads as the
 * person's). The brief for this feature is the second one — "with TurnoGit" beside the person —
 * so the token stored at link time is the one that matters, and it expires.
 *
 * A user-to-server access token lasts eight hours, and GitHub hands out a refresh token with it.
 * Refreshing needs the app's client id and secret, which this deployment holds, and the refresh
 * token, which is the person's: the two are used together and neither leaves this process. The
 * refresh response may or may not carry a new refresh token, so the old one is kept when it does
 * not — GitHub documents both answers, and a refresh token wrongly discarded signs the person out at
 * their next access-token expiry.
 *
 * WRITTEN HERE, NOT TAKEN FROM ANYONE. The two public references this feature was compared against
 * (`nightly-labs/openbot` and `NousResearch/hermes-agent`) were read for their design only: the
 * former is PolyForm Noncommercial, which no part of this commercial deployment may copy from, and
 * the latter does its GitHub work through the `gh` CLI rather than an App token. What is below is
 * GitHub's documented endpoint, in this repository's own shape.
 *
 * NOTHING HERE WRITES TO THE VAULT. The caller stores the rotated pair in one write
 * (`updateSecret`), so a failed save cannot leave a rotated token that nobody kept.
 */

const TOKEN_URL = "https://github.com/login/oauth/access_token";

/** A token with less time left than this is refreshed before it is used. */
export const GITHUB_REFRESH_MARGIN_MS = 10 * 60_000;

export class GithubRefreshError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GithubRefreshError";
  }
}

/** What the link stored at sign-in: the token pair, and when the access token stops working. */
export type GithubUserToken = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  refreshTokenExpiresAt: string | null;
};

const storedSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).nullable().default(null),
  expiresAt: z.iso.datetime().nullable().default(null),
  refreshTokenExpiresAt: z.iso.datetime().nullable().default(null),
});

/**
 * The token pair a link's credential holds, or null when it is not one this module wrote.
 *
 * A malformed value is null rather than an error: a credential written by an older build, or by
 * anything else under this provider name, must make the caller ask the person to sign in again, not
 * fail the request that happened to read it first.
 */
export function parseGithubUserToken(
  plaintext: string,
): GithubUserToken | null {
  let json: unknown;
  try {
    json = JSON.parse(plaintext);
  } catch {
    return null;
  }
  const parsed = storedSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

export function serializeGithubUserToken(token: GithubUserToken): string {
  return JSON.stringify({
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
    expiresAt: token.expiresAt,
    refreshTokenExpiresAt: token.refreshTokenExpiresAt,
  });
}

/** Whether the access token has less than the margin left, or no stated expiry at all. */
export function githubTokenNeedsRefresh(
  token: GithubUserToken,
  now: number,
): boolean {
  if (!token.expiresAt) return false;
  const expires = Date.parse(token.expiresAt);
  if (Number.isNaN(expires)) return true;
  return expires - now <= GITHUB_REFRESH_MARGIN_MS;
}

/** Whether the refresh token itself has expired, and the person has to sign in again. */
export function githubRefreshExpired(
  token: GithubUserToken,
  now: number,
): boolean {
  if (!token.refreshTokenExpiresAt) return false;
  const expires = Date.parse(token.refreshTokenExpiresAt);
  return Number.isNaN(expires) || expires <= now;
}

const refreshedSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive().optional(),
  refresh_token_expires_in: z.number().positive().optional(),
});

export type RefreshGithubTokenInput = {
  clientId: string;
  /**
   * The app's secret, for a token whose flow needed one. Absent for a device-flow token: GitHub's
   * refresh endpoint documents the secret as required only when the token did not come from the
   * device flow (#571).
   */
  clientSecret?: string | null;
  token: GithubUserToken;
};

/**
 * Trade a refresh token for a new access token, keeping every field GitHub does not resend.
 *
 * Refuses when the refresh token itself is spent, when GitHub answers with an error in the body (it
 * reports a rejected refresh as 200 and an `error` field), and when the answer is not the shape the
 * documented endpoint returns.
 */
export async function refreshGithubUserToken(
  input: RefreshGithubTokenInput,
  fetchImpl: typeof fetch = fetch,
  now = new Date(),
): Promise<GithubUserToken> {
  if (!input.token.refreshToken)
    throw new GithubRefreshError("This link has no refresh token.");
  if (githubRefreshExpired(input.token, now.getTime()))
    throw new GithubRefreshError("The refresh token has expired.");

  let response: Response;
  try {
    response = await fetchImpl(TOKEN_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_id: input.clientId,
        ...(input.clientSecret ? { client_secret: input.clientSecret } : {}),
        grant_type: "refresh_token",
        refresh_token: input.token.refreshToken,
      }),
      // The request carries the client secret (when the flow had one) and the refresh token; a
      // redirect is a refusal.
      redirect: "manual",
      signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new GithubRefreshError("GitHub could not be reached");
  }
  if (!response.ok) {
    // Never the body: it can echo the token back.
    throw new GithubRefreshError("GitHub refused the refresh");
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new GithubRefreshError("GitHub returned an unreadable response");
  }
  const parsed = refreshedSchema.safeParse(body);
  if (!parsed.success)
    throw new GithubRefreshError("GitHub did not return an access token");

  const seconds = (value: number | undefined) =>
    value === undefined
      ? null
      : new Date(now.getTime() + value * 1000).toISOString();
  return {
    accessToken: parsed.data.access_token,
    // GitHub does not always rotate the refresh token; keeping the old one is what lets the next
    // refresh work.
    refreshToken: parsed.data.refresh_token ?? input.token.refreshToken,
    expiresAt: seconds(parsed.data.expires_in),
    refreshTokenExpiresAt:
      seconds(parsed.data.refresh_token_expires_in) ??
      input.token.refreshTokenExpiresAt,
  };
}
