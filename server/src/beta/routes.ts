import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { BetaStore } from "./store";

/**
 * Marks the beta welcome dialog as shown for the signed-in person.
 *
 * No body: the timestamp is the server's, and a second call keeps the first. The app calls it once
 * after drawing the dialog; the state is then in `/api/me` for every device.
 */
export function createBetaRoutes(options: {
  store: BetaStore;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", options.requireUser);
  routes.use("*", async (context, next) => {
    context.header("Cache-Control", "no-store");
    await next();
  });
  routes.post("/", async (context) =>
    context.json({
      betaWelcomeSeenAt: await options.store.markWelcomeSeen(
        context.var.actor.id,
      ),
    }),
  );
  return routes;
}
