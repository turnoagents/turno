import { Hono, type MiddlewareHandler } from "hono";
import type {
  AutomationAction,
  AutomationFilter,
  AutomationTriggerType,
} from "../../../shared/automations";
import type { AppVariables } from "../auth/guards";
import { type AutomationEngine, buildTriggerCatalog } from "./engine";

export type AutomationRoutesDeps = {
  engine: AutomationEngine;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  connectedExternalTriggers: (
    actorId: string,
  ) => Promise<Set<string>> | Set<string>;
};

export function createAutomationRoutes(deps: AutomationRoutesDeps) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser);

  routes.get("/triggers", async (c) => {
    const connected = await deps.connectedExternalTriggers(c.var.actor.id);
    return c.json({ triggers: buildTriggerCatalog(connected) });
  });

  routes.get("/", async (c) => {
    const automations = await deps.engine.listAutomations(c.var.actor.id, {
      ownOnly: true,
    });
    const items = await Promise.all(
      automations.map(async (item) => ({
        ...item,
        stats: await deps.engine.getStatsToday(item.id),
      })),
    );
    return c.json({ automations: items });
  });

  routes.post("/", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      name?: string;
      projectId?: string | null;
      enabled?: boolean;
      triggerType?: AutomationTriggerType;
      filter?: AutomationFilter;
      actions?: AutomationAction[];
      boardId?: string | null;
    } | null;
    if (
      !body?.triggerType ||
      !Array.isArray(body.actions) ||
      body.actions.length === 0
    ) {
      return c.json(
        {
          error: "invalid_request",
          message: "Escolha um gatilho e pelo menos uma ação.",
        },
        400,
      );
    }
    try {
      const automation = await deps.engine.createAutomation(c.var.actor.id, {
        name: body.name ?? "Automação",
        projectId: body.projectId,
        enabled: body.enabled,
        triggerType: body.triggerType,
        filter: body.filter,
        actions: body.actions,
        boardId: body.boardId,
      });
      return c.json({ automation }, 201);
    } catch (error) {
      if (error instanceof Error && error.message === "forbidden_project") {
        return c.json(
          {
            error: "not_found",
            message: "Você não tem acesso a este projeto.",
          },
          404,
        );
      }
      return c.json({ error: "create_failed" }, 500);
    }
  });

  routes.patch("/:id", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      name?: string;
      enabled?: boolean;
      filter?: AutomationFilter;
      actions?: AutomationAction[];
    } | null;
    if (!body) return c.json({ error: "invalid_request" }, 400);
    try {
      const updated = await deps.engine.updateAutomation(
        c.var.actor.id,
        c.req.param("id"),
        body,
      );
      if (!updated) return c.json({ error: "not_found" }, 404);
      return c.json({ automation: updated });
    } catch (error) {
      if (error instanceof Error && error.message === "forbidden_project") {
        return c.json(
          {
            error: "not_found",
            message: "Você não tem acesso a este projeto.",
          },
          404,
        );
      }
      throw error;
    }
  });

  routes.delete("/:id", async (c) => {
    const ok = await deps.engine.deleteAutomation(
      c.var.actor.id,
      c.req.param("id"),
    );
    return ok ? c.json({ deleted: true }) : c.json({ error: "not_found" }, 404);
  });

  routes.get("/:id/runs", async (c) => {
    const id = c.req.param("id");
    const automation = await deps.engine.getAutomation(c.var.actor.id, id);
    if (!automation) return c.json({ error: "not_found" }, 404);
    const [runs, stats] = await Promise.all([
      deps.engine.getRuns(id),
      deps.engine.getStatsToday(id),
    ]);
    return c.json({ runs, stats });
  });

  return routes;
}
