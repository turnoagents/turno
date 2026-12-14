/**
 * HTTP routes for Live Pages (#774):
 * - GET  /api/pages?projectId=
 * - POST /api/pages
 * - GET  /api/pages/:id
 * - GET  /api/pages/:id/versions
 * - POST /api/pages/:id/restore                  { version }
 * - POST /api/pages/:id/comments                 { blockId, text, preset? }
 * - POST /api/pages/:id/edits                    { blockId, selection?, instruction } (P1 preview)
 * - POST /api/pages/:id/edits/:editId/accept     { expectedVersion? } (P1 accept -> 409 on conflict)
 * - POST /api/pages/:id/edits/:editId/discard    (P1 discard)
 * - POST /api/pages/:id/save                     { title, projectId, trackTasks } (P2 draft -> project)
 * - POST /api/pages/:id/ask                      { text }
 */

import {
  MAX_TARGETED_EDITS_PER_HOUR,
  PAGE_OWNER_SCOPES,
  type PageAskResponse,
  type PageDetail,
  type PageEditSelection,
  type PageOwnerScope,
} from "@openbot/shared/pages";
import {
  TARGETED_EDIT_PRESETS,
  type TargetedEditLocale,
  type TargetedEditPreset,
} from "@openbot/shared/targeted-edit";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import {
  createEmailRateLimiter,
  type EmailRateLimiter,
} from "../email/rate-limit";
import {
  RoutineNotFoundError,
  RoutineRefusedError,
  type RoutineStore,
} from "../routines/store";
import {
  createPageEditProposalStore,
  type PageEditProposalStore,
  PageProposalConflictError,
  saveDraftPageToProject,
} from "./edits";
import {
  PageNotFoundError,
  PagePermissionError,
  PageRateLimitError,
  PageValidationError,
  PageVersionConflictError,
} from "./errors";
import { hasDataSourceBlocks, replaceSingleBlock } from "./sanitize";
import type { PageActor, PageStore } from "./store";
import {
  applyBlockTargetedEdit,
  type TargetedEditCompleter,
} from "./targeted-edit";

export type PageAskHandler = (input: {
  actor: PageActor;
  page: PageDetail;
  text: string;
}) => Promise<PageAskResponse>;

export type PageRoutesDeps = {
  store: PageStore;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  complete?: TargetedEditCompleter;
  openConversation?: PageAskHandler;
  routines?: Pick<RoutineStore, "create">;
  /** Optional Task 49 automation engine hook for P2 (`trackTasks: true`). */
  createTaskRefreshAutomation?: (args: {
    pageId: string;
    projectId: string;
    title: string;
    actorId: string;
    existingAutomationId?: string | null;
  }) => Promise<{ id: string }>;
  /** Optional proposal store override for tests (P1). */
  proposalStore?: PageEditProposalStore;
  locale?: TargetedEditLocale;
  /** Optional override for tests; defaults to 20 targeted edits/hour/person. */
  commentLimiter?: EmailRateLimiter;
};

const PRESET_SET = new Set<string>(TARGETED_EDIT_PRESETS);
const OWNER_SCOPE_SET = new Set<string>(PAGE_OWNER_SCOPES);

/**
 * The model, remembering whether it answered. Two edits at the same time end in a version conflict
 * AFTER both answers were paid for; giving that slot back let a burst of parallel requests go past
 * the hourly limit.
 */
function countedCompleter(complete: TargetedEditCompleter) {
  let done = false;
  const counted: TargetedEditCompleter = async (...args) => {
    const answer = await complete(...args);
    done = true;
    return answer;
  };
  return { complete: counted, answered: () => done };
}

export function createPageRoutes(deps: PageRoutesDeps) {
  const { store, requireUser } = deps;
  const locale: TargetedEditLocale = deps.locale ?? "pt-BR";
  const proposalStore =
    deps.proposalStore ??
    createPageEditProposalStore({
      sanitizeBlock: (doc, blockId, candidate) =>
        replaceSingleBlock(doc, blockId, candidate),
    });
  const commentLimiter =
    deps.commentLimiter ??
    createEmailRateLimiter({
      max: MAX_TARGETED_EDITS_PER_HOUR,
      windowMs: 60 * 60 * 1_000,
    });

  const router = new Hono<{ Variables: AppVariables }>();
  router.use("*", requireUser);

  function mapError(error: unknown) {
    if (
      error instanceof PageNotFoundError ||
      error instanceof RoutineNotFoundError
    ) {
      return { status: 404 as const, body: { error: error.message } };
    }
    if (
      error instanceof PageValidationError ||
      error instanceof RoutineRefusedError
    ) {
      return {
        status: 400 as const,
        body: {
          error: error.message,
          code:
            error instanceof PageValidationError
              ? error.code
              : "routine_refused",
        },
      };
    }
    if (error instanceof PageVersionConflictError) {
      return {
        status: 409 as const,
        body: {
          error: error.message,
          code: "version_conflict",
          expectedVersion: error.expectedVersion,
          currentVersion: error.currentVersion,
        },
      };
    }
    if (error instanceof PageProposalConflictError) {
      return {
        status: 409 as const,
        body: { error: error.message, code: error.code },
      };
    }
    if (error instanceof PagePermissionError) {
      return { status: 403 as const, body: { error: error.message } };
    }
    if (error instanceof PageRateLimitError) {
      return {
        status: 429 as const,
        body: {
          error: error.message,
          code: "rate_limited",
          retryAfterSeconds: error.retryAfterSeconds,
        },
        retryAfter: error.retryAfterSeconds,
      };
    }
    return null;
  }

  router.get("/", async (context) => {
    const actor = context.var.actor;
    const projectId = context.req.query("projectId")?.trim() || undefined;
    const includeArchived = context.req.query("includeArchived") === "true";
    try {
      const items = await store.listPages(actor, {
        ...(projectId ? { projectId } : {}),
        includeArchived,
      });
      return context.json({ pages: items });
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/", async (context) => {
    const actor = context.var.actor;
    const body = (await context.req.json().catch(() => null)) as {
      ownerScope?: unknown;
      projectId?: unknown;
      channelId?: unknown;
      threadId?: unknown;
      title?: unknown;
      document?: unknown;
      ownerAgentId?: unknown;
      reason?: unknown;
    } | null;

    const ownerScopeRaw =
      typeof body?.ownerScope === "string" ? body.ownerScope.trim() : "";
    if (!OWNER_SCOPE_SET.has(ownerScopeRaw)) {
      return context.json(
        {
          error: 'Informe ownerScope como "project", "business" ou "draft".',
          code: "invalid_owner_scope",
        },
        400,
      );
    }
    const title = typeof body?.title === "string" ? body.title : "";
    const projectId =
      typeof body?.projectId === "string" ? body.projectId.trim() : null;
    const channelId =
      typeof body?.channelId === "string" && body.channelId.trim()
        ? body.channelId.trim()
        : null;
    const threadId =
      typeof body?.threadId === "string" && body.threadId.trim()
        ? body.threadId.trim()
        : null;
    const ownerAgentId =
      typeof body?.ownerAgentId === "string" && body.ownerAgentId.trim()
        ? body.ownerAgentId.trim()
        : null;
    const reason =
      typeof body?.reason === "string" && body.reason.trim()
        ? body.reason.trim().slice(0, 240)
        : "salva a partir do canvas";

    try {
      const created = await store.createPage({
        ownerScope: ownerScopeRaw as PageOwnerScope,
        projectId,
        channelId,
        threadId,
        title,
        document: body?.document,
        createdByKind: "person",
        createdById: actor.id,
        ownerAgentId,
        reason,
        actor,
      });
      return context.json(
        {
          page: created.page,
          version: created.version,
        },
        201,
      );
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/schedule", async (context) => {
    const actor = context.var.actor;
    const pageId = context.req.param("id");
    const body = (await context.req.json().catch(() => null)) as {
      cron?: unknown;
      timezone?: unknown;
      agentId?: unknown;
      instruction?: unknown;
      title?: unknown;
    } | null;

    const cron = typeof body?.cron === "string" ? body.cron.trim() : "";
    if (!cron) {
      return context.json(
        { error: "Informe a expressão cron em `cron`.", code: "missing_cron" },
        400,
      );
    }
    if (!deps.routines) {
      return context.json(
        {
          error:
            "O agendador de rotinas não está configurado nesta instalação.",
          code: "routines_unavailable",
        },
        503,
      );
    }

    try {
      const page = await store.getPage(actor, pageId);
      const agentId =
        (typeof body?.agentId === "string" && body.agentId.trim()) ||
        page.ownerAgentId;
      if (!agentId) {
        return context.json(
          {
            error:
              "Informe o agente responsável pela atualização em `agentId`.",
            code: "missing_agent_id",
          },
          400,
        );
      }
      await store.getPageForAgent(agentId, page.id);
      const timezone =
        typeof body?.timezone === "string" && body.timezone.trim()
          ? body.timezone.trim()
          : undefined;
      const instruction =
        typeof body?.instruction === "string" && body.instruction.trim()
          ? body.instruction.trim().slice(0, 2_000)
          : `Atualize os dados da página viva "${page.title}" (${page.id}) preservando os IDs dos blocos e registrando as fontes atualizadas.`;
      const title =
        typeof body?.title === "string" && body.title.trim()
          ? body.title.trim().slice(0, 100)
          : `Atualizar página: ${page.title}`.slice(0, 100);

      const routine = await deps.routines.create({
        ownerUserId: actor.id,
        agentId,
        pageId: page.id,
        cron,
        ...(timezone ? { timezone } : {}),
        title,
        instruction,
      });
      return context.json(
        {
          refresh: {
            routineId: routine.id,
            cron: routine.cron,
            timezone: routine.timezone,
            enabled: routine.enabled,
            nextRunAt: routine.nextRunAt?.toISOString() ?? null,
            lastRunAt: routine.lastRunAt
              ? routine.lastRunAt.toISOString()
              : null,
            updating: false,
          },
        },
        201,
      );
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.get("/:id", async (context) => {
    const actor = context.var.actor;
    try {
      const page = await store.getPage(actor, context.req.param("id"));
      return context.json({ page });
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.delete("/:id", async (context) => {
    const actor = context.var.actor;
    try {
      const page = await store.archivePage(actor, context.req.param("id"));
      return context.json({ page });
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/archive", async (context) => {
    const actor = context.var.actor;
    try {
      const page = await store.archivePage(actor, context.req.param("id"));
      return context.json({ page });
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.get("/:id/versions", async (context) => {
    const actor = context.var.actor;
    const beforeRaw = context.req.query("before");
    const limitRaw = context.req.query("limit");
    const before = beforeRaw ? Number(beforeRaw) : undefined;
    const limit = limitRaw ? Number(limitRaw) : undefined;
    if (before !== undefined && (!Number.isInteger(before) || before < 1)) {
      return context.json(
        {
          error: "Parâmetro `before` deve ser um número inteiro positivo.",
          code: "invalid_before_cursor",
        },
        400,
      );
    }
    if (
      limit !== undefined &&
      (!Number.isInteger(limit) || limit < 1 || limit > 100)
    ) {
      return context.json(
        {
          error: "Parâmetro `limit` deve ser um inteiro entre 1 e 100.",
          code: "invalid_limit",
        },
        400,
      );
    }
    try {
      const result = await store.listVersionsPage(
        actor,
        context.req.param("id"),
        {
          ...(before !== undefined ? { before } : {}),
          ...(limit !== undefined ? { limit } : {}),
        },
      );
      return context.json(result);
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/restore", async (context) => {
    const actor = context.var.actor;
    const body = (await context.req.json().catch(() => null)) as {
      version?: unknown;
    } | null;
    const version = body?.version;
    if (
      typeof version !== "number" ||
      !Number.isInteger(version) ||
      version < 1
    ) {
      return context.json(
        {
          error: "Informe um número inteiro de versão válido em `version`.",
          code: "invalid_version",
        },
        400,
      );
    }
    try {
      const restored = await store.restoreVersion(
        actor,
        context.req.param("id"),
        version,
      );
      return context.json({
        page: restored.page,
        version: restored.version,
      });
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/comments", async (context) => {
    const actor = context.var.actor;
    const pageId = context.req.param("id");
    const body = (await context.req.json().catch(() => null)) as {
      blockId?: unknown;
      text?: unknown;
      preset?: unknown;
    } | null;

    const blockId =
      typeof body?.blockId === "string" ? body.blockId.trim() : "";
    const text = typeof body?.text === "string" ? body.text : "";
    const presetRaw =
      typeof body?.preset === "string" ? body.preset.trim() : undefined;

    if (!blockId) {
      return context.json(
        {
          error: "Informe o `blockId` do bloco comentado.",
          code: "missing_block_id",
        },
        400,
      );
    }
    if (presetRaw !== undefined && !PRESET_SET.has(presetRaw)) {
      return context.json(
        { error: `Preset inválido: "${presetRaw}".`, code: "invalid_preset" },
        400,
      );
    }

    // Authorize access before consuming rate-limit budget so unauthorized probes still get 404.
    try {
      await store.getPage(actor, pageId);
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }

    if (!deps.complete) {
      return context.json(
        {
          error:
            locale === "en"
              ? "Targeted block editing is unavailable because no model is configured."
              : "Edição dirigida indisponível porque nenhum modelo está configurado.",
          code: "model_unavailable",
        },
        503,
      );
    }

    const limitKey = `page-comment:${actor.id}`;
    const model = countedCompleter(deps.complete);
    const reservation = commentLimiter.reserve(limitKey);
    if (!reservation.allowed) {
      const rateErr = new PageRateLimitError(
        reservation.retryAfterSeconds,
        locale,
      );
      context.header("Retry-After", String(rateErr.retryAfterSeconds));
      return context.json(
        {
          error: rateErr.message,
          code: "rate_limited",
          retryAfterSeconds: rateErr.retryAfterSeconds,
        },
        429,
      );
    }

    try {
      const result = await applyBlockTargetedEdit({
        store,
        actor,
        pageId,
        blockId,
        commentText: text,
        ...(presetRaw ? { preset: presetRaw as TargetedEditPreset } : {}),
        complete: model.complete,
        locale,
      });
      return context.json(
        {
          comment: result.comment,
          version: result.version,
          document: result.document,
        },
        201,
      );
    } catch (error) {
      // A model that failed, or was never asked, gives the slot back; an answer was paid for.
      if (!model.answered()) reservation.release();
      const mapped = mapError(error);
      if (mapped) {
        if ("retryAfter" in mapped && mapped.retryAfter) {
          context.header("Retry-After", String(mapped.retryAfter));
        }
        return context.json(mapped.body, mapped.status);
      }
      throw error;
    }
  });

  /** P1: Create a selection-based edit proposal (preview before saving). */
  router.post("/:id/edits", async (context) => {
    const actor = context.var.actor;
    const pageId = context.req.param("id");
    const body = (await context.req.json().catch(() => null)) as {
      blockId?: unknown;
      selection?: unknown;
      instruction?: unknown;
      agentId?: unknown;
    } | null;

    const blockId =
      typeof body?.blockId === "string" ? body.blockId.trim() : "";
    const instruction =
      typeof body?.instruction === "string" ? body.instruction : "";
    if (!blockId) {
      return context.json(
        {
          error: "Informe o `blockId` do bloco selecionado.",
          code: "missing_block_id",
        },
        400,
      );
    }

    let page: PageDetail;
    try {
      page = await store.getPage(actor, pageId);
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }

    if (!deps.complete) {
      return context.json(
        {
          error:
            "Edição dirigida indisponível porque nenhum modelo está configurado.",
          code: "model_unavailable",
        },
        503,
      );
    }

    const limitKey = `page-comment:${actor.id}`;
    const model = countedCompleter(deps.complete);
    const reservation = commentLimiter.reserve(limitKey);
    if (!reservation.allowed) {
      const rateErr = new PageRateLimitError(
        reservation.retryAfterSeconds,
        locale,
      );
      context.header("Retry-After", String(rateErr.retryAfterSeconds));
      return context.json(
        {
          error: rateErr.message,
          code: "rate_limited",
          retryAfterSeconds: rateErr.retryAfterSeconds,
        },
        429,
      );
    }

    const requestedAgentId =
      typeof body?.agentId === "string" && body.agentId.trim()
        ? body.agentId.trim()
        : (page.ownerAgentId ?? null);

    try {
      const proposal = await proposalStore.propose({
        pageId: page.id,
        pageTitle: page.title,
        currentVersion: page.currentVersion,
        document: page.document,
        blockId,
        actorId: actor.id,
        agentId: requestedAgentId,
        ...(body?.selection && typeof body.selection === "object"
          ? { selection: body.selection as PageEditSelection }
          : {}),
        instruction,
        complete: model.complete,
        locale,
      });
      return context.json(proposal, 201);
    } catch (error) {
      if (!model.answered()) reservation.release();
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  /** P1: Accept an open proposal and save it as a new page version (409 on version drift). */
  router.post("/:id/edits/:editId/accept", async (context) => {
    const actor = context.var.actor;
    const pageId = context.req.param("id");
    const editId = context.req.param("editId");
    const body = (await context.req.json().catch(() => null)) as {
      expectedVersion?: unknown;
    } | null;
    const expectedVersion =
      typeof body?.expectedVersion === "number" &&
      Number.isInteger(body.expectedVersion)
        ? body.expectedVersion
        : undefined;

    try {
      const page = await store.getPage(actor, pageId);
      const accepted = await proposalStore.accept({
        pageId: page.id,
        editId,
        actorId: actor.id,
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        currentDocument: page.document,
        currentVersion: page.currentVersion,
        saveVersion: async ({
          expectedVersion: expected,
          document,
          reason,
          tokensUsed,
          agentId,
        }) => {
          const updated = await store.updateDocument({
            pageId: page.id,
            expectedVersion: expected,
            document,
            authorKind: "agent",
            authorId: agentId ?? page.ownerAgentId ?? actor.id,
            source: "agent",
            tokensUsed,
            reason,
            actor,
          });
          return {
            page: updated.page,
            version: updated.version.version,
            document: updated.version.document,
          };
        },
      });
      return context.json(accepted, 200);
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  /** P1: Discard an open proposal without creating a new version. */
  router.post("/:id/edits/:editId/discard", async (context) => {
    const actor = context.var.actor;
    const pageId = context.req.param("id");
    const editId = context.req.param("editId");
    try {
      await store.getPage(actor, pageId);
      const result = proposalStore.discard({
        pageId,
        editId,
        actorId: actor.id,
      });
      return context.json(result, 200);
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  /** P2: Save a draft page into a project, optionally wiring Task 49 task.* event automation. */
  router.post("/:id/save", async (context) => {
    const actor = context.var.actor;
    const pageId = context.req.param("id");
    const body = (await context.req.json().catch(() => null)) as {
      title?: unknown;
      projectId?: unknown;
      trackTasks?: unknown;
    } | null;
    const title = typeof body?.title === "string" ? body.title : "";
    const projectId = typeof body?.projectId === "string" ? body.projectId : "";
    const trackTasks = body?.trackTasks === true;

    try {
      const currentPage = await store.getPage(actor, pageId);
      const saved = await saveDraftPageToProject({
        pageId,
        actorId: actor.id,
        title,
        projectId,
        trackTasks,
        hasDataSource: hasDataSourceBlocks(currentPage.document),
        existingAutomationId: currentPage.automationId ?? null,
        canAccessProject: (pid) => store.actorCanAccessProject(actor, pid),
        movePageToProject: ({
          pageId: pid,
          title: nextTitle,
          projectId: targetProjectId,
          automationId,
        }) =>
          store.saveDraftToProject({
            actor,
            pageId: pid,
            title: nextTitle,
            projectId: targetProjectId,
            automationId,
          }),
        ...(deps.createTaskRefreshAutomation
          ? { createTaskRefreshAutomation: deps.createTaskRefreshAutomation }
          : {}),
      });
      return context.json(saved, 200);
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/ask", async (context) => {
    const actor = context.var.actor;
    const pageId = context.req.param("id");
    const body = (await context.req.json().catch(() => null)) as {
      text?: unknown;
    } | null;
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text) {
      return context.json(
        { error: "Informe a pergunta em `text`.", code: "empty_question" },
        400,
      );
    }
    try {
      const page = await store.getPage(actor, pageId);
      if (!deps.openConversation) {
        return context.json(
          {
            error:
              "A abertura de conversa a partir de páginas não está configurada nesta instalação.",
            code: "ask_unavailable",
          },
          503,
        );
      }
      const conversation = await deps.openConversation({ actor, page, text });
      return context.json(conversation, 201);
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  return router;
}
