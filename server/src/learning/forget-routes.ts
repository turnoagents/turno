/**
 * "Forget what you learned about me" (§ LEARN-LOOP, #115, fatia 1).
 *
 * The screen comes later; this is the route and the service it calls. What it deletes is what was
 * LEARNED: the evidence of this person's decisions, the skills proposed from it and the usage
 * telemetry of those skills. What it does NOT delete is a skill the person wrote themselves — that is
 * theirs, not something learned about them — and the answer says so, so a client does not have to
 * guess once the screen exists.
 *
 * It is owner-scoped by construction: the id is the caller's own, from the session, and there is no
 * parameter that could point it at somebody else.
 */
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { LearningSignals } from "../learning/signals";

export type LearningForgetter = Pick<LearningSignals, "forgetPerson"> & {
  /** Proposed skills and their usage, for the same person. Absent until fatias 2 and 4 exist. */
  forgetProposals?: (ownerUserId: string) => Promise<number>;
  forgetUsage?: (ownerUserId: string) => Promise<number>;
};

export function createLearningForgetRoutes(deps: {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  learning: LearningForgetter;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser);
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });

  /**
   * Everything learned from this person, gone. Always answers the counts, because "how much was there"
   * is the honest half of "nothing was there".
   */
  routes.delete("/me", async (c) => {
    const owner = c.var.actor.id;
    const signals = await deps.learning.forgetPerson(owner);
    const proposals = deps.learning.forgetProposals
      ? await deps.learning.forgetProposals(owner)
      : 0;
    const usage = deps.learning.forgetUsage
      ? await deps.learning.forgetUsage(owner)
      : 0;
    return c.json({
      forgotten: { signals, proposals, usage },
      // Said in the answer so the screen can say it once it exists.
      kept: "skills you wrote yourself",
    });
  });

  return routes;
}
