import {
  type CredentialSecretReader,
  type CredentialStore,
  decryptSecret,
  encryptSecret,
} from "../credentials";
import {
  GithubRefreshError,
  githubTokenNeedsRefresh,
  parseGithubUserToken,
  refreshGithubUserToken,
  serializeGithubUserToken,
} from "./github-user-token";
import type { IdentityLink } from "./types";

/**
 * The live GitHub user token of one person's link, refreshed when it is nearly spent.
 *
 * The vault holds the token pair encrypted; this module is the only place that opens it for use.
 * The rotation is written back through `updateSecret`, which replaces the row's ciphertext in place
 * rather than adding a row, so the link keeps naming one credential and the disconnect still revokes
 * exactly that one.
 *
 * A person with no link, a link with no credential, a credential whose envelope does not open and a
 * refresh GitHub rejected all end the same way: `GithubUseError`, which the caller answers by asking
 * the person to sign in again. That is deliberate — a Bot must never hold a token the person did not
 * grant, and aiming a request at GitHub with a spent token would surface as a confusing vendor error.
 */

export class GithubUseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GithubUseError";
  }
}

/** Only these two reads are needed, and naming them keeps this testable without a database. */
export type GithubTokenDeps = {
  linkFor: (userId: string) => Promise<IdentityLink | null>;
  credentials: Pick<CredentialStore, "updateSecret"> & CredentialSecretReader;
  encryptionKey: string;
  clientId: string;
  /** Null or absent for a device-flow app; GitHub needs no secret to refresh those tokens. */
  clientSecret?: string | null;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

export type GithubTokenUse = {
  /** The token to send, and whether it was rotated in this call. */
  accessToken: string;
  login: string | null;
  refreshed: boolean;
};

/**
 * The access token for one person, refreshed first when it is within the margin of its expiry.
 *
 * Runs per call rather than on a timer: a deployment may hold hundreds of links and the vast
 * majority are never used, so a sweep would refresh tokens nobody asked for and spend the rate
 * limit the read itself needs.
 */
export async function githubTokenFor(
  deps: GithubTokenDeps,
  userId: string,
): Promise<GithubTokenUse> {
  const link = await deps.linkFor(userId);
  if (!link) throw new GithubUseError("This person has not connected GitHub.");
  if (link.status !== "active")
    throw new GithubUseError(
      "This person's GitHub connection needs a new sign-in.",
    );
  if (!link.credentialId)
    throw new GithubUseError("This person's GitHub connection holds no token.");

  const stored = await deps.credentials.readSecret(link.credentialId);
  if (!stored || stored.revokedAt)
    throw new GithubUseError("This person's GitHub connection was revoked.");
  let plaintext: string;
  try {
    plaintext = await decryptSecret(deps.encryptionKey, stored.encryptedValue);
  } catch {
    throw new GithubUseError("This person's GitHub connection is unreadable.");
  }
  const token = parseGithubUserToken(plaintext);
  if (!token)
    throw new GithubUseError("This person's GitHub connection is unreadable.");

  const now = deps.now?.() ?? new Date();
  if (!githubTokenNeedsRefresh(token, now.getTime()))
    return {
      accessToken: token.accessToken,
      login: link.handle,
      refreshed: false,
    };

  let rotated: Awaited<ReturnType<typeof refreshGithubUserToken>>;
  try {
    rotated = await refreshGithubUserToken(
      { clientId: deps.clientId, clientSecret: deps.clientSecret, token },
      deps.fetchImpl ?? fetch,
      now,
    );
  } catch (error) {
    // The vendor's answer is never passed through: it can carry the token or the client secret.
    if (error instanceof GithubRefreshError)
      throw new GithubUseError("GitHub would not renew this connection.");
    throw error;
  }
  await deps.credentials.updateSecret(
    link.credentialId,
    await encryptSecret(deps.encryptionKey, serializeGithubUserToken(rotated)),
  );
  return {
    accessToken: rotated.accessToken,
    login: link.handle,
    refreshed: true,
  };
}
