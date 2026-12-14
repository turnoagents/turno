import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import { resolveInstallOrigin } from "./install-origin";
import {
  type AccountServerStore,
  ClaimGoneError,
  ClaimLimitError,
  ClaimProgressError,
  isClaimProgressStep,
  ServerAddressError,
  sanitizeClaimFailureMessage,
} from "./store";

/**
 * The account's servers and the one-time claim that lets a new one join (#392, #103).
 *
 * TWO AUDIENCES, ONE PREFIX. `/api/servers/claims`, `/api/servers/claims/:claim` and `/api/servers`
 * are the person's own, behind the session like the rest of `/api/*`. `POST /api/servers/claim` and
 * `POST /api/servers/claim/progress` are public, because the caller is the server being installed:
 * it has no account yet, and the claim is its whole authorization.
 *
 * NOTHING HERE EVER RETURNS A SECRET TWICE. The claim's text and the server's token appear in the
 * answer that makes them and nowhere else; the store keeps only their hashes.
 */
export function createAccountServerRoutes(
  store: AccountServerStore,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  /**
   * The public address this deployment is reached at (#392, #103, security). The install command
   * names it, and it runs as root on the other computer, so it cannot come from a forged header or
   * a loopback request. Read `install-origin.ts`.
   */
  options: {
    appUrl?: string | undefined;
    publicUrl?: string | undefined;
    trustedProxyCidrs?: string;
  } = {},
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  const failure = (
    context: Parameters<MiddlewareHandler>[0],
    error: unknown,
  ) => {
    if (error instanceof ClaimGoneError)
      return context.json({ error: "claim_gone", message: error.message }, 410);
    if (error instanceof ClaimLimitError)
      return context.json(
        {
          error: "claim_limit",
          message: error.message,
          retryAfterSeconds: 900,
        },
        429,
      );
    if (error instanceof ServerAddressError)
      return context.json(
        { error: "invalid_address", message: error.message },
        400,
      );
    if (error instanceof ClaimProgressError)
      return context.json(
        { error: "invalid_progress", message: error.message },
        400,
      );
    throw error;
  };

  /*
   * Claim-creation budget (5 open commands) is enforced per owner account in `store.createClaim`
   * (#815). Progress reports (`POST /claim/progress`), status polling (`GET /claims/:claim`), and
   * registration (`POST /claim`) are authorized by the high-entropy one-time claim token and never
   * spend the 5-claim budget or lock out other clients behind a reverse proxy when
   * `TRUSTED_PROXY_CIDRS` is empty.
   */

  /* ---------- the person's side ---------- */

  routes.post("/claims", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      name?: unknown;
    } | null;
    const origin = resolveInstallOrigin({
      appUrl: options.appUrl,
      publicUrl: options.publicUrl,
      requestUrl: context.req.url,
    });
    try {
      const claim = await store.createClaim(context.var.actor.id, body ?? {}, {
        origin,
      });
      return context.json(claim, 201);
    } catch (error) {
      return failure(context, error);
    }
  });

  routes.get("/claims/:claim", requireUser, async (context) => {
    const state = await store.claimState(
      context.var.actor.id,
      context.req.param("claim"),
    );
    // Another person's claim answers exactly like one that does not exist.
    if (!state) return context.json({ error: "claim_not_found" }, 404);
    return context.json(state);
  });

  routes.get("/", requireUser, async (context) =>
    context.json({ servers: await store.list(context.var.actor.id) }),
  );

  /*
   * Revoking a server (#405, S-06). Only its owner; everybody else gets the 404 an unknown id gets,
   * so the answer never says whether somebody else's server exists. The row carries the token's
   * hash, so deleting it is what makes the old secret stop working at the heartbeat.
   */
  routes.delete("/:id", requireUser, async (context) => {
    const removed = await store.remove(
      context.var.actor.id,
      context.req.param("id"),
    );
    if (!removed) return context.json({ error: "server_not_found" }, 404);
    return context.body(null, 204);
  });

  /* ---------- the server's side, public ---------- */

  routes.post("/claim/progress", async (context) => {
    const body = (await context.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const state = body?.state;
    if (state !== undefined && state !== "installing" && state !== "failed") {
      return context.json(
        {
          error: "invalid_progress",
          message: 'State must be "installing" or "failed".',
        },
        400,
      );
    }
    if (state !== "failed" && !isClaimProgressStep(body?.step)) {
      return context.json(
        {
          error: "invalid_progress",
          message: 'Step must be "received", "installing", or "linking".',
        },
        400,
      );
    }
    const payload =
      state === "failed"
        ? {
            ...(body ?? {}),
            message: sanitizeClaimFailureMessage(body?.message),
          }
        : (body ?? {});
    try {
      const progress = await store.reportProgress(payload);
      return context.json(progress, 200);
    } catch (error) {
      return failure(context, error);
    }
  });

  routes.post("/claim", async (context) => {
    const body = (await context.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    try {
      const registered = await store.register(body ?? {});
      return context.json(registered, 201);
    } catch (error) {
      return failure(context, error);
    }
  });

  routes.post("/:id/heartbeat", async (context) => {
    const header = context.req.header("authorization") ?? "";
    const presented = header.startsWith("Bearer ")
      ? header.slice("Bearer ".length).trim()
      : "";
    if (!presented) return context.json({ error: "unauthorized" }, 401);
    const lastSeenAt = await store.heartbeat(
      context.req.param("id"),
      presented,
    );
    if (!lastSeenAt) return context.json({ error: "server_not_found" }, 404);
    return context.json({ ok: true, lastSeenAt });
  });

  return routes;
}
