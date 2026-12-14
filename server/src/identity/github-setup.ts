import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";

/**
 * Where GitHub sends the browser after somebody INSTALLS or UPDATES the app.
 *
 * WHY ITS OWN PATH, AND WHY NO SESSION. The other return, the sign-in callback, requires the same
 * session that started it (a link started by one person must not attach another person's account).
 * An installation has no such state to protect: it changes nothing of ours, it is GitHub saying
 * "the app is on this account now". The person may well install it from a browser that never signed
 * in here, or from another device, and answering that with a 401 is what a person reads as "it
 * failed" — which is exactly what happened when the installation answer landed on the sign-in
 * callback: the install had worked, and the screen said it had not.
 *
 * A GET that only redirects. Nothing is written, nothing is read back, so there is nothing for a
 * session to authorise: `installation_id` and `setup_action` are not even looked at beyond choosing
 * which sentence the page shows.
 *
 * The Setup URL registered on the GitHub App is this path (see docs/configuration.md), with
 * "Redirect on update" on, so both `setup_action=install` and `setup_action=update` land here.
 */
export function githubSetupRoutes(deps: {
  /** The browser app's address; the person continues there. */
  appUrl: string | undefined;
}): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", async (context, next) => {
    context.header("cache-control", "no-store");
    await next();
  });

  routes.get("/", (context) => {
    const base = `${(deps.appUrl ?? "").replace(/\/+$/, "")}/connections/github?linked=`;
    const updated = context.req.query("setup_action") === "update";
    return context.redirect(
      `${base}${updated ? "github-updated" : "github-installed"}`,
      302,
    );
  });

  return routes;
}
