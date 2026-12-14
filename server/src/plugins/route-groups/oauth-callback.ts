import { reasonWithoutStatement } from "../../db/query-failure";
import { catalogueEntry } from "../catalogue";
import {
  isGoogleOAuthApp,
  partitionGoogleGrantedApps,
} from "../google-builtin";
import {
  type ConnectState,
  connectedAccountsUrlFor,
  readConnectState,
  redeemAuthorizationCode,
  redirectUriFor,
} from "../oauth";
import { ownerAppsAllowed, ownerGrantRefusal } from "../owner-grants";
import {
  issuerMatches,
  type RemoteTokenSet,
  redeemRemoteCode,
} from "../remote-oauth";
import {
  privateServerHiddenFrom,
  privateServerHiddenFromBot,
} from "../visibility";
import type { PluginRouteContext } from "./context";

/**
 * Apply the read-only grants chosen before OAuth sign-in once the connection actually exists.
 *
 * Re-verifies every security boundary at callback time (never trusting the sealed state alone):
 * - Shared apps never grant agents through this flow.
 * - Private custom servers stay hidden from non-owners and from Bots not owned by the server's owner.
 * - The actor's current role is re-checked fail-closed (admin only when verified).
 * - Only tools classified as reads are granted; writes stay on the agent's page.
 * - Each target agent is re-checked against ownership and visibility right now.
 */
async function applyConnectGrants({
  store,
  connect,
  composio,
  state,
}: Pick<PluginRouteContext, "store" | "connect" | "composio"> & {
  state: ConnectState;
}): Promise<void> {
  const requested = state.grantAgents;
  if (!requested || requested.length === 0) return;

  const row = await store.serverAddress(state.serverId);
  if (!row || row.accountMode === "shared") return;

  const serverTarget = {
    source: row.provenance,
    visibility: row.visibility,
    ownerUserId: row.ownerUserId,
  };
  if (privateServerHiddenFrom(serverTarget, state.userId)) return;

  let isAdmin = false;
  if (connect?.personRole) {
    const role = await connect.personRole(state.userId);
    if (role === null) return;
    isAdmin = role === "admin";
  }

  const readRefs = (await store.appTools(state.serverId))
    .filter((tool) => tool.read && !tool.destructive)
    .map((tool) => tool.ref);
  if (readRefs.length === 0) return;

  if (!isAdmin && !(await ownerAppsAllowed(state.userId))) return;

  const unique = [...new Set(requested)];
  for (const agentId of unique) {
    const target = await store.agentGrantTarget(agentId);
    if (!target) continue;
    if (privateServerHiddenFromBot(serverTarget, target.ownerUserId)) continue;
    if (isAdmin) {
      if (
        target.visibility === "private" &&
        target.ownerUserId !== null &&
        target.ownerUserId !== state.userId
      ) {
        continue;
      }
      await store.grantTools(state.serverId, readRefs, agentId, state.userId);
      continue;
    }
    if (target.ownerUserId !== state.userId) continue;
    const inspected = await store.inspectApp({
      app: state.serverId,
      agentId,
      userId: state.userId,
      composioConfigured: Boolean(composio),
    });
    if (!inspected) continue;
    if (
      (await ownerGrantRefusal(store, state.userId, agentId, inspected)) !==
      null
    ) {
      continue;
    }
    for (const ref of readRefs) {
      await store.grant("mcp", ref, agentId, state.userId, "owner");
    }
  }
}

/** Where a vendor sends a person back after consent. */
export function mountOAuthCallbackRoute({
  routes,
  store,
  connect,
  composio,
}: PluginRouteContext) {
  /**
   * Where the vendor sends somebody back.
   *
   * Deliberately not behind `requireUser`. The person arrives on a redirect from another company's
   * server, and whose connection this is comes from the sealed state rather than from whatever
   * session the browser happens to be carrying — which is what stops a callback delivered to the
   * wrong browser from attaching one person's Google account to another person's row.
   *
   * Having no session is what makes the access check below necessary. Every other route asks the
   * question by being behind a guard; this one has to ask it out loud.
   *
   * Every failure ends the same way: back at Settings with a word about what happened, and nothing
   * written. There is no useful distinction here for the person between a forged state and an expired
   * one, and spelling out which is which tells anybody probing this endpoint how far they got.
   */
  routes.get("/oauth/callback", async (context) => {
    const failed = connectedAccountsUrlFor(connect?.appUrl, {
      failed: true,
    });
    if (!connect?.publicUrl) return context.redirect(failed);

    /*
     * EVERY WAY OUT OF THIS HANDLER IS A REDIRECT, AND THE `try` IS WHAT MAKES THAT TRUE.
     *
     * CRITERION. No request to this endpoint ends without a `Location`.
     *
     * REASON. The header above says every failure ends the same way, and that was true of
     * every failure this handler ASKED for and of none of the failures its questions could
     * raise. `personHasAccess` reaches the people store and `oauthClientFor` reaches the
     * vault, and either of them throwing put somebody who had just consented at another
     * company on a bodyless 500 with no `Location` at all — no page, no notice, nothing to
     * press, and a browser left on this API's origin, which locally serves no pages at all.
     * It is the exact answer this route exists to make impossible: `redeemAuthorizationCode`
     * guards its own `fetch` against it in as many words, and the vault write below was given
     * a `catch` for it — one call at a time, which is the shape that keeps leaving one out.
     *
     * SO IT IS THE WHOLE BODY RATHER THAN EACH CALL. A blanket `catch` is a promise about the
     * route; a per-call one is a promise about the calls somebody remembered. Nothing is
     * written before the vault, so a failure anywhere above it leaves the same nothing behind
     * as an unreadable state does, and the person is told the same sentence either way.
     *
     * THE PERSON LEARNS NOTHING NEW FROM IT, deliberately, for the reason the header gives:
     * there is no useful distinction here between a forged state and a store that would not
     * answer, and spelling out which is which tells anybody probing this endpoint how far they
     * got. The console is where the difference survives, and it carries the error stringified
     * and nothing else — not the state, which names a person, and not the code, which is one
     * redemption away from a refresh token.
     */
    try {
      const code = context.req.query("code");
      const state = await readConnectState(
        context.req.query("state") ?? "",
        connect.encryptionKey,
      );
      if (!code || !state) return context.redirect(failed);

      /*
       * Is the person in the state still somebody here?
       *
       * Asked here, before the code is redeemed and before anything is written, because a state is
       * good for ten minutes and access can end inside them. Removing somebody deny-lists their
       * address, deletes their sessions and retires the credentials they had already granted — and
       * none of that reaches a consent already in flight at the vendor. Without this, that consent
       * comes back and writes a fresh, live refresh token belonging to somebody who no longer has
       * access, which nothing downstream will ever revoke because nothing knows it was created.
       *
       * The same anonymous failure as an unreadable state. Whether an address is deny-listed is not a
       * fact this endpoint owes an unauthenticated caller.
       */
      if (!(await connect.personHasAccess(state.userId))) {
        return context.redirect(failed);
      }

      /*
       * A SERVER ADDED BY URL THAT SIGNS EACH PERSON IN. The token endpoint, the resource and the
       * issuer come off the row, which took them from the server's own OAuth challenge when it was
       * added. The `iss` the consent came back with must be that issuer where the server sends one
       * (RFC 9207); the MCP SDK redeems the code with the verifier sealed in the state.
       */
      const remote = catalogueEntry(state.serverId)
        ? null
        : await store.remoteSignIn(state.serverId);
      if (remote) {
        if (!issuerMatches(remote.config, context.req.query("iss"))) {
          console.error(
            JSON.stringify({
              type: "remote-oauth-issuer-mismatch",
              serverId: state.serverId,
              note: "A consent came back naming a different authorization server than the one it was sent to, so the code was not redeemed.",
            }),
          );
          return context.redirect(failed);
        }
        const remoteClient = await store.oauthClientFor(state.serverId);
        if (!remoteClient) return context.redirect(failed);
        let tokens: RemoteTokenSet;
        try {
          tokens = await redeemRemoteCode({
            config: remote.config,
            client: remoteClient,
            code,
            verifier: state.verifier,
            redirectUri: redirectUriFor(connect.publicUrl),
          });
        } catch (error) {
          console.error(
            JSON.stringify({
              type: "remote-oauth-code-not-redeemed",
              serverId: state.serverId,
              note: "A person consented and the server would not redeem the code. They were sent back with a failure.",
              error: error instanceof Error ? error.message.slice(0, 400) : "",
            }),
          );
          return context.redirect(failed);
        }
        try {
          await store.recordRemoteConnection({
            serverId: state.serverId,
            userId: state.userId,
            tokens,
            scope: remote.config.scope ?? "",
          });
        } catch (error) {
          console.error(
            JSON.stringify({
              type: "oauth-connection-not-recorded",
              serverId: state.serverId,
              note: "A person consented and the grant could not be stored. They were sent back with a failure and will have to connect again.",
              error: reasonWithoutStatement(error),
            }),
          );
          return context.redirect(failed);
        }
        try {
          await store.discoverToolsOnConnect(state.serverId, state.userId);
        } catch (error) {
          console.error(
            JSON.stringify({
              type: "oauth-connection-tools-not-listed",
              serverId: state.serverId,
              note: "A person connected and their account was recorded, but asking the server what it offers failed. Refresh tools on its page asks again.",
              error: reasonWithoutStatement(error),
            }),
          );
        }
        try {
          await applyConnectGrants({ store, connect, composio, state });
        } catch (error) {
          console.error(
            JSON.stringify({
              type: "oauth-connection-grants-failed",
              serverId: state.serverId,
              note: "A person connected and their account was recorded, but applying the selected agent read grants failed.",
              error: reasonWithoutStatement(error),
            }),
          );
        }
        return context.redirect(
          connectedAccountsUrlFor(
            connect.appUrl,
            { serverId: state.serverId },
            state.returnTo,
          ),
        );
      }

      const entry = catalogueEntry(state.serverId);
      if (entry?.auth.kind !== "user-oauth") return context.redirect(failed);

      const client = await store.oauthClientFor(state.serverId);
      if (!client) return context.redirect(failed);

      const grant = await redeemAuthorizationCode({
        tokenUrl: entry.auth.tokenUrl,
        tokenAuthMethod: entry.auth.tokenAuthMethod,
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        code,
        redirectUri: redirectUriFor(connect.publicUrl),
        verifier: state.verifier,
      });
      if (!grant) return context.redirect(failed);

      /*
       * The last thing that can fail, answered the same way as everything before it.
       *
       * A vault that will not take the grant is this deployment's problem, not the person's, and they
       * have already done their part at the vendor. Unhandled, this threw past the handler and gave
       * them the bare 500 that every other failure on this route was written to avoid, on the one
       * path where they had most reason to think it had worked.
       *
       * Told, because unlike the refusals above this one is nobody's fault but ours, and the person's
       * sentence deliberately says nothing about which failure it was. The refresh token is not
       * logged: it is the one thing here worth stealing, and the row it belonged to was never written.
       */
      const { granted, denied } = isGoogleOAuthApp(state.serverId)
        ? partitionGoogleGrantedApps(state.serverId, grant.scope)
        : { granted: [state.serverId], denied: [] };
      if (granted.length === 0) {
        const deniedParam =
          denied.length > 0
            ? `&deniedScopes=${encodeURIComponent(denied.join(","))}`
            : "";
        return context.redirect(`${failed}${deniedParam}`);
      }

      for (const appId of granted) {
        if (
          appId !== state.serverId &&
          typeof store.serverAddress === "function" &&
          typeof store.addServer === "function"
        ) {
          const existingRow = await store.serverAddress(appId);
          if (!existingRow) {
            await store
              .addServer({ key: appId, by: state.userId })
              .catch(() => null);
          }
        }
        try {
          await store.recordConnection({
            serverId: appId,
            userId: state.userId,
            refreshToken: grant.refreshToken,
            scope: grant.scope,
            ...(grant.accountEmail ? { accountEmail: grant.accountEmail } : {}),
          });
        } catch (error) {
          console.error(
            JSON.stringify({
              type: "oauth-connection-not-recorded",
              serverId: appId,
              note: "A person consented and the grant could not be stored. They were sent back to Settings with a failure and will have to connect again.",
              /*
               * READ THROUGH {@link reasonWithoutStatement}: drizzle's own message for a failed
               * insert into "credentials" carries the bound parameters, which include the
               * encrypted refresh token. The helper keeps only the driver's complaint.
               */
              error: reasonWithoutStatement(error),
            }),
          );
          return context.redirect(failed);
        }

        try {
          await store.discoverToolsOnConnect(appId, state.userId);
        } catch (error) {
          console.error(
            JSON.stringify({
              type: "oauth-connection-tools-not-listed",
              serverId: appId,
              note: "A person connected and their account was recorded, but asking the app what it offers failed. Refresh tools on the app's page asks again.",
              error: reasonWithoutStatement(error),
            }),
          );
        }
        try {
          await applyConnectGrants({
            store,
            connect,
            composio,
            state: { ...state, serverId: appId },
          });
        } catch (error) {
          console.error(
            JSON.stringify({
              type: "oauth-connection-grants-failed",
              serverId: appId,
              note: "A person connected and their account was recorded, but applying the selected agent read grants failed.",
              error: reasonWithoutStatement(error),
            }),
          );
        }
      }

      const landingServerId = granted.includes(state.serverId)
        ? state.serverId
        : (granted[0] ?? state.serverId);
      const landing = connectedAccountsUrlFor(
        connect.appUrl,
        { serverId: landingServerId },
        // From the sealed state, so the destination is one this deployment chose, not the browser.
        state.returnTo,
      );
      const deniedSuffix =
        denied.length > 0
          ? `${landing.includes("?") ? "&" : "?"}deniedScopes=${encodeURIComponent(denied.join(","))}`
          : "";
      return context.redirect(`${landing}${deniedSuffix}`);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "oauth-callback-failed",
          note: "A person came back from a consent screen and a check on this route raised instead of answering. They were sent back to Settings with a failure, nothing was written, and they will have to connect again.",
          // The outer catch of the branch above, so it stands over the same write and needs the
          // same door. See the note on `oauth-connection-not-recorded`.
          error: reasonWithoutStatement(error),
        }),
      );
      return context.redirect(failed);
    }
  });
}
