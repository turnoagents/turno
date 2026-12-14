import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AppVariables } from "../auth/guards";
import type { DeliveryStore } from "./store";
import { DeliveryRefusedError } from "./types";
import { isAllowedWebPushEndpoint } from "./web-push";

/**
 * The browser's half of Web Push: the deployment's public key, and this person's subscription.
 *
 * The private key never leaves the server and the subscription is always the session's own: an
 * endpoint in the body belongs to whoever is signed in, never to whoever it names.
 */
export function createWebPushRoutes(deps: {
  /** Null when the deployment could not keep a VAPID pair; the route then says so instead of lying. */
  publicKey: string | null;
  store: Pick<
    DeliveryStore,
    "registerWebSubscription" | "removeWebSubscriptionByEndpoint"
  > &
    Partial<Pick<DeliveryStore, "webSubscriptions" | "removeWebSubscription">>;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  // The largest body a browser subscription can carry is a few hundred bytes; 8 KB is generous
  // without letting an anonymous-size body reach the parser.
  routes.use(
    "*",
    deps.requireUser,
    bodyLimit({
      maxSize: 8_192,
      onError: (context) =>
        context.json({ error: "That push request is too large." }, 413),
    }),
  );
  routes.onError((error, context) => {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return context.json({ error: "Supply a valid request." }, 400);
    if (
      error instanceof DeliveryRefusedError &&
      error.code === "push_endpoint_taken"
    )
      return context.json(
        {
          error: "This browser is already registered to another account.",
          code: "push_endpoint_taken",
        },
        409,
      );
    console.error(
      JSON.stringify({ type: "web-push-route-error", name: error.name }),
    );
    return context.json({ error: "Web Push is unavailable." }, 503);
  });

  const subscription = z.strictObject({
    endpoint: z.string().url().max(4096),
    expirationTime: z.number().nullable().optional(),
    keys: z.strictObject({
      p256dh: z.string().min(1).max(512),
      auth: z.string().min(1).max(512),
    }),
  });

  routes.get("/web/key", (context) => {
    if (!deps.publicKey)
      return context.json(
        { error: "Web Push is unavailable.", code: "web_push_unavailable" },
        503,
      );
    return context.json({ publicKey: deps.publicKey });
  });

  routes.post("/web/subscribe", async (context) => {
    if (!deps.publicKey)
      return context.json(
        { error: "Web Push is unavailable.", code: "web_push_unavailable" },
        503,
      );
    const input = z
      .strictObject({ subscription })
      .parse(await context.req.json());
    if (!isAllowedWebPushEndpoint(input.subscription.endpoint))
      return context.json(
        {
          error: "That push endpoint is not allowed.",
          code: "push_endpoint_not_allowed",
        },
        400,
      );
    const ownerUserId = context.var.actor.id;
    const row = await deps.store.registerWebSubscription({
      ownerUserId,
      endpoint: input.subscription.endpoint,
      p256dh: input.subscription.keys.p256dh,
      auth: input.subscription.keys.auth,
    });
    /*
     * One browser is enough for a person's notices; a stale profile can leave many. Keep the newest
     * twenty, deleting the oldest after the save. The row just saved is the newest and stays.
     */
    if (deps.store.webSubscriptions && deps.store.removeWebSubscription) {
      const rows = await deps.store.webSubscriptions(ownerUserId);
      const excess = rows.length - 20;
      if (excess > 0) {
        const oldest = [...rows]
          .sort(
            (left, right) =>
              left.createdAt.getTime() - right.createdAt.getTime() ||
              left.id.localeCompare(right.id),
          )
          .slice(0, excess);
        for (const stale of oldest)
          await deps.store.removeWebSubscription(ownerUserId, stale.id);
      }
    }
    return context.json({ id: row.id }, 201);
  });

  routes.delete("/web/subscribe", async (context) => {
    const input = z
      .strictObject({
        endpoint: z
          .string()
          .url()
          .max(4096)
          .refine((value) => value.startsWith("https://")),
      })
      .parse(await context.req.json());
    await deps.store.removeWebSubscriptionByEndpoint(
      context.var.actor.id,
      input.endpoint,
    );
    return context.body(null, 204);
  });

  return routes;
}
