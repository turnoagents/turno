import { Hono } from "hono";
import type { AuditStore } from "../audit";
import type { AppVariables } from "../auth/guards";
import type { CredentialStore } from "../credentials";
import { storeGithubLink } from "./github-link";
import {
  exchangeGithubCode,
  fetchGithubUser,
  GithubOAuthError,
  githubRedirectUri,
  openGithubState,
} from "./github-oauth";
import type { IdentityStore } from "./store";
import { IdentityConflictError } from "./types";

export type GithubCallbackDeps = {
  clientId: string;
  clientSecret: string;
  publicUrl: string;
  appUrl: string | undefined;
  encryptionKey: string;
  personIsActive(userId: string): Promise<boolean>;
  credentials: Pick<CredentialStore, "create" | "revoke">;
  identity: Pick<IdentityStore, "linkVerified">;
  auditStore?: AuditStore;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

function logRefused(reason: string): void {
  console.warn(
    JSON.stringify({ type: "identity-github-callback-refused", reason }),
  );
}

// Only GithubOAuthError messages are logged: they are fixed sentences. Any other error's message
// could carry vendor or database text, so it contributes its name alone.
function logFailed(stage: string, error: unknown): void {
  console.error(
    JSON.stringify({
      type: "identity-github-callback-failed",
      stage,
      reason: error instanceof Error ? error.name : "unknown",
      ...(error instanceof GithubOAuthError ? { message: error.message } : {}),
    }),
  );
}

/**
 * Finishes linking a GitHub account when GitHub sends the person back.
 *
 * Every exit this router reaches is a redirect to GitHub's page under Connections, `?linked=github`,
 * `?linked=github-taken` (the account is already linked to another person) or `?linked=failed`. A request with no session never gets here: requireUser answers it with a 401
 * first. Each failed exit logs one line saying which refusal or stage it was; nothing the vendor
 * or the request carried (code, tokens, secret, state, account or session ids) is logged or returned.
 */
export function githubCallbackRoutes(
  deps: GithubCallbackDeps,
): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();
  const base = `${(deps.appUrl ?? "").replace(/\/+$/, "")}/connections/github?linked=`;
  const now = deps.now ?? (() => new Date());

  routes.get("/", async (context) => {
    const failed = () => context.redirect(`${base}failed`, 302);
    let stage = "state";
    try {
      /*
       * GITHUB SENDS TWO DIFFERENT THINGS BACK HERE, and this route is the callback of both.
       *
       * A person signing in answers with `code` and `state`, which is the flow below. A person
       * INSTALLING the app answers with `setup_action=install` (or `update`) and an
       * `installation_id`, and no `code` at all. That second return used to read as `no-code` and
       * land on "Couldn't link your GitHub account": the installation had worked, and the screen
       * told the person it had failed. It is also the moment the repositories become reachable, so
       * it goes back to the same page with news of its own.
       */
      const setupAction = context.req.query("setup_action");
      if (
        setupAction === "install" ||
        setupAction === "update" ||
        (context.req.query("installation_id") && !context.req.query("code"))
      ) {
        return context.redirect(
          `${base}${setupAction === "update" ? "github-updated" : "github-installed"}`,
          302,
        );
      }
      const code = context.req.query("code");
      if (context.req.query("error")) {
        logRefused("declined");
        return failed();
      }
      if (!code) {
        logRefused("no-code");
        return failed();
      }

      const state = await openGithubState(
        context.req.query("state"),
        deps.encryptionKey,
        now(),
      );
      if (!state) {
        logRefused("state-invalid");
        return failed();
      }

      // The signed-in session must be the person who started the link; otherwise a link started by
      // one person could attach another person's GitHub account to this session (login CSRF).
      const sessionUserId = context.var.actor?.id;
      if (!sessionUserId || sessionUserId !== state.userId) {
        logRefused("session-mismatch");
        return failed();
      }

      stage = "person";
      if (!(await deps.personIsActive(state.userId))) {
        logRefused("inactive-person");
        return failed();
      }

      stage = "exchange";
      const tokens = await exchangeGithubCode(
        {
          clientId: deps.clientId,
          clientSecret: deps.clientSecret,
          code,
          redirectUri: githubRedirectUri(deps.publicUrl),
        },
        deps.fetchImpl,
        now(),
      );
      stage = "user";
      const user = await fetchGithubUser(tokens.accessToken, deps.fetchImpl);

      /*
       * THE ONE WRITE SHARED WITH THE DEVICE FLOW (#571). Every connection stores its token under a
       * key of its own, so it never collides with the token a reconnect replaces (one live
       * credential per key); the link names it by id, and linkVerified revokes the token the link
       * named before in the same transaction that repoints it.
       */
      try {
        await storeGithubLink(
          {
            credentials: deps.credentials,
            identity: deps.identity,
            encryptionKey: deps.encryptionKey,
            ...(deps.auditStore ? { auditStore: deps.auditStore } : {}),
            onStage: (next) => {
              stage = next;
            },
            onRevokeFailure: (error) => logFailed("revoke", error),
          },
          { userId: state.userId, user, tokens },
        );
      } catch (error) {
        // The account belongs to a different person. Say so, without saying whose: retrying can
        // never work, so `?linked=failed` ("try again") would mislead.
        if (error instanceof IdentityConflictError) {
          logFailed("link", error);
          return context.redirect(`${base}github-taken`, 302);
        }
        throw error;
      }
      return context.redirect(`${base}github`, 302);
    } catch (error) {
      logFailed(stage, error);
      return failed();
    }
  });

  return routes;
}
