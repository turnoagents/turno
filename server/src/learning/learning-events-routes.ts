/**
 * The feed of what a conversation's runs taught the Bot: `memory.saved`, `memory.updated`,
 * `skill.proposed` and `skill.created`, in the order they were recorded. Only the person who owns
 * the conversation reads it; anyone else gets the same 404 as a conversation that does not exist,
 * so the feed does not confirm which ids are real.
 *
 * Paged by `seq`: pass the `nextAfter` of one page as `after` to read the next.
 */
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import type { LearningStore } from "./learning-store";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export function createLearningEventRoutes(options: {
  store: LearningStore;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get(
    "/:threadId/learning-events",
    options.requireUser,
    async (context) => {
      const threadId = context.req.param("threadId") ?? "";
      const owned = await options.store.conversationIsOwnedBy(
        threadId,
        context.var.actor.id,
      );
      if (!owned)
        return context.json({ error: "Couldn't find that conversation." }, 404);

      const afterText = context.req.query("after") ?? "0";
      const limitText = context.req.query("limit") ?? String(DEFAULT_LIMIT);
      const after = Number(afterText);
      const limit = Number(limitText);
      if (!/^\d+$/.test(afterText) || !Number.isSafeInteger(after))
        return context.json({ error: "after must be a whole number." }, 400);
      if (!/^\d+$/.test(limitText) || limit < 1 || limit > MAX_LIMIT)
        return context.json(
          { error: `limit must be between 1 and ${MAX_LIMIT}.` },
          400,
        );

      // One more than the page, to know whether there is a next page without a second query.
      const rows = await options.store.listEvents({
        threadId,
        after,
        limit: limit + 1,
      });
      const page = rows.slice(0, limit);
      const hasMore = rows.length > limit;
      return context.json({
        events: page,
        nextAfter: hasMore ? (page.at(-1)?.seq ?? null) : null,
      });
    },
  );

  return routes;
}
