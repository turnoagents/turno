import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../auth/guards";
import { type DraftEditLearner, isDraftType } from "../learning/draft-edits";
import { PluginRefusedError } from "../plugins/store";
import type { MemoryIngestion } from "./ingestion";
import type { MemoryStore } from "./store";
import {
  MemoryConflictError,
  MemoryNotFoundError,
  MemoryRefusedError,
  MemoryUnavailableError,
} from "./types";

/** The undo answer a screen shows: `message` in pt-BR, `messageEn` in English, `error` for old clients. */
const UNDO_CONFLICT_MESSAGES: Record<
  "already_forgotten" | "newer_merge_exists" | "memory_modified",
  { message: string; messageEn: string }
> = {
  already_forgotten: {
    message: "Esta memória já foi esquecida; a junção não pode ser desfeita.",
    messageEn: "This memory was already forgotten; the merge cannot be undone.",
  },
  newer_merge_exists: {
    message:
      "Existe uma junção mais recente nesta memória. Desfaça a mais recente primeiro.",
    messageEn:
      "A newer merge exists on this memory. Undo the latest merge first.",
  },
  memory_modified: {
    message:
      "Esta memória foi editada depois da junção e não pode ser desfeita automaticamente.",
    messageEn:
      "This memory was edited after the merge and cannot be undone automatically.",
  },
};

export function createMemoryRoutes(
  store: MemoryStore,
  ingestion: MemoryIngestion,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  draftEdits?: DraftEditLearner,
  canUseBot?: (actor: AppVariables["actor"], botId: string) => Promise<boolean>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser, bodyLimit({ maxSize: 16_384 }));
  routes.onError((error, context) => {
    if (error instanceof MemoryNotFoundError)
      return context.json({ error: error.message }, 404);
    if (error instanceof MemoryConflictError)
      return context.json({ error: error.message }, 409);
    // A connector's policy refusing the read is an answer to give the person, as it is on the
    // plugin routes, and the same sentence `sync` saves on the source.
    if (
      error instanceof MemoryRefusedError ||
      error instanceof PluginRefusedError
    )
      return context.json({ error: error.message }, 400);
    if (error instanceof MemoryUnavailableError)
      return context.json({ error: error.message }, 503);
    console.error(
      JSON.stringify({
        type: "memory-route-error",
        error: error.name,
        context: { route: context.req.path },
        timestamp: new Date().toISOString(),
      }),
    );
    return context.json({ error: "Memory is unavailable. Try again." }, 503);
  });
  routes.get("/", async (context) => {
    const owner = context.var.actor.id;
    return context.json({
      memories: await store.list(owner),
      ...(await store.usage(owner)),
    });
  });
  routes.get("/usage/:agentId", async (context) =>
    context.json(
      await store.agentUsage(
        context.var.actor.id,
        context.req.param("agentId"),
      ),
    ),
  );
  routes.get("/merges", async (context) => {
    const agentId = context.req.query("agentId")?.trim() || undefined;
    return context.json({
      merges: await store.listMerges(context.var.actor.id, agentId),
    });
  });
  routes.get("/consolidations", async (context) => {
    const agentId = context.req.query("agentId")?.trim() || undefined;
    return context.json({
      runs: await store.listConsolidationRuns(context.var.actor.id, agentId),
    });
  });
  routes.post("/consolidate/:agentId", async (context) => {
    const agentId = context.req.param("agentId");
    const allowed = canUseBot
      ? await canUseBot(context.var.actor, agentId)
      : typeof ingestion?.canUseBot === "function"
        ? await ingestion.canUseBot(context.var.actor.id, agentId)
        : true;
    if (!allowed) {
      throw new MemoryNotFoundError();
    }
    // Consolidation limits and cost ceiling are server-owned; never accept them from the request body.
    return context.json(
      await store.consolidateAgent(context.var.actor.id, agentId, {
        force: true,
      }),
    );
  });
  routes.post("/merges/:mergeId/undo", async (context) => {
    const result = await store.undoMerge(
      context.var.actor.id,
      context.req.param("mergeId"),
    );
    if ("kind" in result && result.kind === "conflict") {
      const localized = UNDO_CONFLICT_MESSAGES[result.reason];
      return context.json(
        {
          error: result.error,
          reason: result.reason,
          ...(localized ?? {}),
        },
        409,
      );
    }
    return context.json(result);
  });
  routes.post("/", async (context) =>
    context.json(
      {
        memory: await store.create(
          context.var.actor.id,
          await body(context.req.raw),
        ),
      },
      201,
    ),
  );
  routes.post("/draft-edits", async (context) => {
    const input = await body(context.req.raw);
    if (!input || typeof input !== "object") {
      throw new MemoryRefusedError("Supply a draft edit payload.");
    }
    const record = input as Record<string, unknown>;
    if (!isDraftType(record.draftType)) {
      throw new MemoryRefusedError("Supply a valid draft type.");
    }
    if (
      typeof record.agentDraft !== "string" ||
      typeof record.humanFinal !== "string"
    ) {
      throw new MemoryRefusedError(
        "Supply both agentDraft and humanFinal text.",
      );
    }
    if (!draftEdits) {
      return context.json({
        learned: 0,
        notes: [],
        skippedReason: "model_unavailable",
      });
    }
    const result = await draftEdits.learnFromEdit({
      ownerUserId: context.var.actor.id,
      agentId: typeof record.agentId === "string" ? record.agentId : null,
      draftType: record.draftType,
      agentDraft: record.agentDraft,
      humanFinal: record.humanFinal,
    });
    return context.json(result);
  });
  routes.get("/sources", async (context) =>
    context.json({ sources: await store.sources(context.var.actor.id) }),
  );
  routes.get("/sources/available/:botId", async (context) =>
    context.json({
      tools: await ingestion.availableSources(
        context.var.actor.id,
        context.req.param("botId"),
      ),
    }),
  );
  routes.post("/sources", async (context) =>
    context.json(
      await ingestion.createSource(
        context.var.actor.id,
        await body(context.req.raw),
      ),
      201,
    ),
  );
  routes.patch("/sources/:id", async (context) => {
    const input = await body(context.req.raw);
    if (
      !input ||
      typeof input !== "object" ||
      !("enabled" in input) ||
      typeof input.enabled !== "boolean"
    )
      throw new MemoryRefusedError("Choose whether this source is enabled.");
    return context.json({
      source: await store.setSourceEnabled(
        context.var.actor.id,
        context.req.param("id"),
        input.enabled,
      ),
    });
  });
  routes.post("/sources/:id/sync", async (context) =>
    context.json(
      await ingestion.sync(context.var.actor.id, context.req.param("id")),
    ),
  );
  routes.delete("/sources/:id", async (context) => {
    await store.removeSource(context.var.actor.id, context.req.param("id"));
    return context.body(null, 204);
  });
  routes.patch("/:id", async (context) =>
    context.json({
      memory: await store.update(
        context.var.actor.id,
        context.req.param("id"),
        await body(context.req.raw),
      ),
    }),
  );
  routes.delete("/:id", async (context) => {
    await store.remove(context.var.actor.id, context.req.param("id"));
    return context.body(null, 204);
  });
  return routes;
}
async function body(request: Request): Promise<unknown> {
  if (!request.headers.get("content-type")?.includes("application/json"))
    throw new MemoryRefusedError("Supply JSON memory settings.");
  try {
    return await request.json();
  } catch {
    throw new MemoryRefusedError("The memory settings could not be read.");
  }
}
