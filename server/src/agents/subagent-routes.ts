import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../auth/guards";
import { PERSON_INITIATOR } from "../audit";
import type { createSubagents } from "./subagent";
import { type SubagentRunStore, toSubagentRunSummary } from "./subagent-store";

export function createSubagentRoutes(deps: {
  store: SubagentRunStore;
  subagents: Pick<ReturnType<typeof createSubagents>, "continueRun">;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser, bodyLimit({ maxSize: 8_192 }));

  routes.get("/", async (context) => {
    const parentThreadId = context.req.query("parentThreadId")?.trim();
    if (!parentThreadId) {
      return context.json(
        { error: "Query parameter parentThreadId is required." },
        400,
      );
    }
    const runs = await deps.store.listForParent(
      context.var.actor.id,
      parentThreadId,
    );
    return context.json({ runs: runs.map(toSubagentRunSummary) });
  });

  routes.post("/:id/continue", async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      parentThreadId?: unknown;
      instruction?: unknown;
    } | null;
    const parentThreadId =
      typeof body?.parentThreadId === "string"
        ? body.parentThreadId.trim()
        : "";
    if (!parentThreadId) {
      return context.json({ error: "parentThreadId is required." }, 400);
    }
    const instruction =
      typeof body?.instruction === "string"
        ? body.instruction.trim()
        : undefined;
    const existing = await deps.store.get(
      context.var.actor.id,
      parentThreadId,
      context.req.param("id"),
    );
    if (!existing) {
      return context.json({ error: "Subagent run not found." }, 404);
    }
    if (existing.status === "completed") {
      return context.json(
        {
          error: "This subagent already finished.",
          run: toSubagentRunSummary(existing),
        },
        409,
      );
    }
    const result = await deps.subagents.continueRun({
      ownerUserId: context.var.actor.id,
      parentThreadId,
      subagentRunId: existing.id,
      initiator: PERSON_INITIATOR,
      instruction,
    });
    const updated = await deps.store.get(
      context.var.actor.id,
      parentThreadId,
      existing.id,
    );
    return context.json({
      result,
      run: updated ? toSubagentRunSummary(updated) : null,
    });
  });

  return routes;
}
