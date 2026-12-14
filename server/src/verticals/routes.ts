import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { Verticals } from "./index";

/**
 * Read-only surface for a vertical's screen. There is deliberately no write route here: the only
 * way a follow-up is created is the approved action the approval service carries out.
 *
 * `GET /api/verticals/:verticalId/leads` answers:
 *
 *   {
 *     "vertical": "revenda",
 *     "generatedAt": "2026-11-11T12:00:00.000Z",
 *     "leads": [{
 *       "id", "name", "vehicle", "channel", "lastContactAt",
 *       "daysSinceContact", "inactive",
 *       "lastFollowup": { "message", "approvedBy", "approvedByName", "approvedAt" } | null
 *     }]
 *   }
 *
 * `approvedBy` is the person who decided; null means the execution could not name them and the
 * approval trail remains the authority.
 */
export function createVerticalRoutes(
  verticals: Verticals,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);

  routes.get("/:verticalId/leads", async (context) => {
    const view = await verticals.read(context.req.param("verticalId"));
    return view
      ? context.json(view)
      : context.json({ error: "Unknown vertical." }, 404);
  });

  return routes;
}
