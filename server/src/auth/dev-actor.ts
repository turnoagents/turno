import type { MiddlewareHandler } from "hono";
import type { InstallConfig, SingleUserAccess } from "../config";
import type { Database } from "../db/client";
import { users } from "../db/schema";
import { installRefusal } from "../install-token";
import { surfaceOf, trustedRemoteActor } from "../remote/surface";
import { callerOf, singleUserRefusal } from "../request-trust";
import type { AppVariables, AuthenticatedActor } from "./guards";

/**
 * A signed-in person, without signing in.
 *
 * A deployment with no identity provider is one administrator and no sign-in, so `bun run dev`
 * reaches the product without registering an OAuth client first. Nobody should have to set up Entra
 * to look at a Bot. `.env.example` ships that line switched on, so a clone still runs with no
 * configuration at all.
 *
 * The lock is the flag and nothing else. It used to be `NODE_ENV`, which is exactly backwards:
 * `NODE_ENV` is unset by default, so the one case it had to catch was the one it let through. A
 * container run on a VM with a hand-written env file and no provider served every visitor on the
 * internet as an administrator, and said nothing, because it looked like it was working. Now the
 * deployment refuses to start unless somebody wrote down that they meant it.
 *
 * The actor is an administrator so admin surfaces can be reached too, and its id is fixed so
 * Intelligence threads and memory stay attached to the same person across restarts.
 */

export const DEV_ACTOR: AuthenticatedActor = {
  id: "dev-local-user",
  email: "dev@openbot.local",
  role: "admin",
};

type UserWriter = Pick<Database, "insert">;

export async function initializeDevActorUser(
  database: UserWriter,
  enabled: boolean,
): Promise<boolean> {
  if (!enabled) return false;

  const name = DEV_ACTOR.name ?? DEV_ACTOR.email;
  await database
    .insert(users)
    .values({
      id: DEV_ACTOR.id,
      email: DEV_ACTOR.email,
      name,
      emailVerified: false,
    })
    .onConflictDoUpdate({
      target: users.id,
      set: {
        email: DEV_ACTOR.email,
        updatedAt: new Date(),
      },
    });

  return true;
}

/**
 * Whether this deployment admits everybody as one administrator.
 *
 * Only ever true when no identity provider is configured: a provider always wins, so a deployment
 * cannot half sign people in.
 *
 * @param hasProvider whether any identity provider is configured
 */
export function singleUserEnabled(
  environment: Record<string, string | undefined>,
  hasProvider: boolean,
): boolean {
  if (hasProvider) return false;

  // Said explicitly, which is the only way to run with no sign-in at all. Not a default, and not
  // inferred from anything: every signal that could stand in for "this is only my laptop" is absent
  // by default on a server too, which is what made the previous NODE_ENV check useless.
  const asked =
    environment.OPENBOT_SINGLE_USER?.trim() === "true" ||
    // The name this had before. Still honoured so an existing .env keeps working.
    environment.OPENBOT_DEV_NO_AUTH?.trim() === "true";
  if (asked) return true;

  throw new Error(
    "No identity provider is configured. Set GOOGLE_OAUTH_*, MICROSOFT_OAUTH_* or OKTA_OAUTH_* with BETTER_AUTH_SECRET and BETTER_AUTH_URL, or set OPENBOT_SINGLE_USER=true to run with one administrator and no sign-in. Refusing to start rather than serving a deployment where every visitor is an administrator.",
  );
}

/**
 * A guard that admits as {@link DEV_ACTOR} every request this machine's own person could have made: from
 * this machine where the server runs on it, addressed to one of its own names (`singleUserRefusal`).
 * Only ever mounted when singleUserEnabled().
 *
 * `access` is the deployment's (`config.singleUserAccess`). Absent, the strictest: this machine only.
 */
export function createDevRequireUser(
  access?: SingleUserAccess,
  install?: InstallConfig,
): MiddlewareHandler<{
  Variables: AppVariables;
}> {
  return async (context, next) => {
    /*
     * 3002 is remote by construction (#302): the bridge gate already resolved the person and the
     * device, and single-user must never admit a remote request. Without the actor, 401.
     */
    const remote = trustedRemoteActor(context.req.raw);
    if (remote) {
      context.set("actor", remote);
      return next();
    }
    if (surfaceOf(context) === "remote")
      return context.json(
        {
          error:
            "Pair this phone with your computer, and approve it there, before using Turno.",
          code: "device_not_approved",
        },
        401,
      );
    const refused = singleUserRefusal(
      context.req.raw,
      callerOf(context),
      access,
    );
    if (refused) return context.json({ error: refused }, 403);
    /*
     * ONE BROWSER RETURN CANNOT PRESENT THE INSTALL SECRET (#425 review). The Arcade consent opens
     * in the person's own browser, which has no app cookie, and comes back to
     * `/api/plugins/arcade/verify`: the app door would refuse it before the route can check the
     * pending attempt that is the proof this return belongs to somebody who started it from the
     * app. `singleUserRefusal` above still runs — only this machine — and the route itself checks a
     * live, one-use attempt for the local actor before touching the vendor. Every other route keeps
     * the gate, including the POST that starts the flow.
     */
    const path = new URL(context.req.url).pathname;
    if (path !== "/api/plugins/arcade/verify") {
      const installRefused = installRefusal(access, install, context.req.raw);
      if (installRefused) return context.json({ error: installRefused }, 403);
    }
    context.set("actor", DEV_ACTOR);
    await next();
  };
}
