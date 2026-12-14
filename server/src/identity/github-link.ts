import { randomUUID } from "node:crypto";
import { type AuditStore, recordAuditEvent } from "../audit";
import { type CredentialStore, encryptSecret } from "../credentials";
import { logLinkAuditFailure } from "./audit-failure";
import type { GithubTokens } from "./github-oauth";
import { GITHUB_DOTCOM_REALM } from "./providers";
import type { IdentityStore } from "./store";

/**
 * The one write that turns freshly obtained GitHub tokens into a person's link.
 *
 * Shared by the browser consent callback and the device-flow poll (#571): both end with the same
 * credential row, the same `identity_links` row and the same audit event, and a second copy of that
 * sequence is a second place for the revoke-on-failure rule to be forgotten.
 *
 * The token pair is stored encrypted under the credential provider the rest of the deployment
 * already reads (`github-user-token`), so `githubTokenFor`, the GitHub tool, `gh` and the folders
 * keep working without knowing which flow produced it.
 */
export type GithubLinkStore = {
  credentials: Pick<CredentialStore, "create" | "revoke">;
  identity: Pick<IdentityStore, "linkVerified">;
  encryptionKey: string;
  auditStore?: AuditStore;
  /** Lets a caller keep its own stage diagnostics when a write fails. */
  onStage?: (stage: "store" | "link") => void;
  /** The caller's own log for a revoke that fails; the callback names the stage "revoke". */
  onRevokeFailure?: (error: unknown) => void;
};

export async function storeGithubLink(
  deps: GithubLinkStore,
  input: {
    userId: string;
    user: { id: number; login: string };
    tokens: GithubTokens;
  },
): Promise<{ link: Awaited<ReturnType<IdentityStore["linkVerified"]>> }> {
  deps.onStage?.("store");
  const stored = await deps.credentials.create({
    kind: "connector",
    provider: "github-user-token",
    keyId: `${input.userId}:${input.user.id}:${randomUUID()}`,
    metadata: { login: input.user.login },
    encryptedValue: await encryptSecret(
      deps.encryptionKey,
      JSON.stringify(input.tokens),
    ),
  });

  deps.onStage?.("link");
  let link: Awaited<ReturnType<IdentityStore["linkVerified"]>>;
  try {
    link = await deps.identity.linkVerified(
      {
        provider: "github",
        realm: GITHUB_DOTCOM_REALM,
        subject: String(input.user.id),
      },
      input.userId,
      {
        method: "oauth",
        handle: input.user.login,
        credentialId: stored.id,
      },
    );
  } catch (error) {
    // Only the token this attempt stored; an existing link's token was never touched.
    await deps.credentials.revoke(stored.id).catch((revokeError: unknown) => {
      if (deps.onRevokeFailure) {
        deps.onRevokeFailure(revokeError);
        return;
      }
      console.error(
        JSON.stringify({
          type: "identity-github-link-revoke-failed",
          reason: revokeError instanceof Error ? revokeError.name : "unknown",
        }),
      );
    });
    throw error;
  }

  if (deps.auditStore) {
    // The link and its token are live from here on. A failed audit write is logged and does not
    // turn the successful link into a failure.
    await recordAuditEvent(deps.auditStore, {
      eventType: "identity.linked",
      targetType: "identity_link",
      targetId: link.id,
      actorUserId: input.userId,
      payload: { actor: input.userId, provider: "github" },
    }).catch((error) => logLinkAuditFailure("github", error));
  }

  return { link };
}
