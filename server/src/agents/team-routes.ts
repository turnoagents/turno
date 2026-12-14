import { type Context, Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import { type AgentTeamStore, type TeamInput, TeamRefusedError } from "./teams";

export function createAgentTeamRoutes(
  store: AgentTeamStore,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.get("/", requireUser, async (c) =>
    c.json({ teams: await store.list(c.var.actor.id) }),
  );
  async function input(
    c: Context<{ Variables: AppVariables }>,
  ): Promise<TeamInput | null> {
    const value = await c.req.json().catch(() => null);
    if (
      !value ||
      typeof value !== "object" ||
      typeof value.name !== "string" ||
      typeof value.leaderBotId !== "string" ||
      !Array.isArray(value.memberBotIds) ||
      !value.memberBotIds.every((id: unknown) => typeof id === "string")
    )
      return null;
    return {
      name: value.name,
      leaderBotId: value.leaderBotId,
      memberBotIds: value.memberBotIds,
    };
  }
  routes.post("/", requireUser, async (c) => {
    const body = await input(c);
    if (!body)
      return c.json({ error: "Provide a name, a leader and members." }, 400);
    try {
      return c.json({ team: await store.create(c.var.actor.id, body) }, 201);
    } catch (error) {
      if (error instanceof TeamRefusedError)
        return c.json({ error: error.message }, 400);
      throw error;
    }
  });
  routes.put("/:id", requireUser, async (c) => {
    const body = await input(c);
    if (!body)
      return c.json({ error: "Provide a name, a leader and members." }, 400);
    try {
      const team = await store.update(c.var.actor.id, c.req.param("id"), body);
      return team
        ? c.json({ team })
        : c.json({ error: "Team not found." }, 404);
    } catch (error) {
      if (error instanceof TeamRefusedError)
        return c.json({ error: error.message }, 400);
      throw error;
    }
  });
  routes.delete("/:id", requireUser, async (c) =>
    (await store.remove(c.var.actor.id, c.req.param("id")))
      ? c.json({ deleted: true })
      : c.json({ error: "Team not found." }, 404),
  );
  return routes;
}
