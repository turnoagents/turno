import { Hono } from "hono";
import type { AuditStore } from "../audit";
import type { AppVariables } from "../auth/guards";
import type { CredentialStore } from "../credentials";
import {
  GithubDeviceError,
  openGithubDeviceFlow,
  pollGithubDeviceFlow,
  sealGithubDeviceFlow,
  startGithubDeviceFlow,
} from "./github-device";
import { storeGithubLink } from "./github-link";
import { fetchGithubUser, GithubOAuthError } from "./github-oauth";
import type { IdentityStore } from "./store";
import { IdentityConflictError } from "./types";

/**
 * GitHub's device flow, from the server the person's app talks to (#571).
 *
 * WHY THE SERVER AND NOT THE APP. The Mac can hold the public client id but must not hold a client
 * secret; more importantly, the tokens belong in the same encrypted credential table the web flow
 * already uses, so `githubTokenFor`, the GitHub tool, `gh` and the approved folders keep reading
 * one place. The browser only sees the user code, the github.com address and a sealed flow id.
 *
 * NO SECRET, NO REDIRECT. `startGithubDeviceFlow` and `pollGithubDeviceFlow` use only the public
 * client id; the refresh path omits the secret for these tokens (GitHub documents that exception).
 */
export type GithubDeviceRouteDeps = {
  clientId: string;
  encryptionKey: string;
  credentials: Pick<CredentialStore, "create" | "revoke">;
  identity: Pick<IdentityStore, "linkVerified">;
  auditStore?: AuditStore;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

export function githubDeviceRoutes(
  deps: GithubDeviceRouteDeps,
): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();
  const now = deps.now ?? (() => new Date());

  routes.post("/", async (context) => {
    const actorId = context.var.actor?.id;
    if (!actorId) return context.json({ error: "Not signed in." }, 401);
    let started: Awaited<ReturnType<typeof startGithubDeviceFlow>>;
    try {
      started = await startGithubDeviceFlow(
        { clientId: deps.clientId },
        deps.fetchImpl,
      );
    } catch (error) {
      if (error instanceof GithubDeviceError) {
        return context.json({ error: error.message, code: error.code }, 502);
      }
      throw error;
    }
    const issued = now();
    const flowId = await sealGithubDeviceFlow(
      {
        userId: actorId,
        deviceCode: started.deviceCode,
        interval: started.interval,
        expiresAt: new Date(
          issued.getTime() + started.expiresIn * 1000,
        ).toISOString(),
      },
      deps.encryptionKey,
    );
    return context.json({
      device: {
        userCode: started.userCode,
        verificationUri: started.verificationUri,
        expiresIn: started.expiresIn,
        interval: started.interval,
        flowId,
      },
    });
  });

  routes.get("/:flowId", async (context) => {
    const actorId = context.var.actor?.id;
    if (!actorId) return context.json({ error: "Not signed in." }, 401);
    const flow = await openGithubDeviceFlow(
      context.req.param("flowId"),
      deps.encryptionKey,
      now(),
    );
    // A flow that expired, was tampered with, or belongs to somebody else is the same answer: the
    // browser has to start again. No device code or token is ever logged or returned.
    if (!flow || flow.userId !== actorId)
      return context.json({ status: "expired" });

    let polled: Awaited<ReturnType<typeof pollGithubDeviceFlow>>;
    try {
      polled = await pollGithubDeviceFlow(
        { clientId: deps.clientId, deviceCode: flow.deviceCode },
        deps.fetchImpl,
        now(),
      );
    } catch (error) {
      if (error instanceof GithubDeviceError) {
        return context.json({ error: error.message, code: error.code }, 502);
      }
      throw error;
    }
    if (polled.status !== "connected") return context.json(polled);

    let user: Awaited<ReturnType<typeof fetchGithubUser>>;
    try {
      user = await fetchGithubUser(polled.tokens.accessToken, deps.fetchImpl);
    } catch (error) {
      if (error instanceof GithubOAuthError)
        return context.json(
          { error: "GitHub could not identify the account." },
          502,
        );
      throw error;
    }

    try {
      await storeGithubLink(
        {
          credentials: deps.credentials,
          identity: deps.identity,
          encryptionKey: deps.encryptionKey,
          ...(deps.auditStore ? { auditStore: deps.auditStore } : {}),
        },
        { userId: actorId, user, tokens: polled.tokens },
      );
    } catch (error) {
      if (error instanceof IdentityConflictError)
        return context.json(
          {
            status: "taken",
            error: "This GitHub account is linked to another person.",
          },
          409,
        );
      throw error;
    }
    return context.json({ status: "connected", login: user.login });
  });

  return routes;
}
