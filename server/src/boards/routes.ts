/**
 * HTTP routes for Collaborative Boards (#789 + Tarefa 50):
 * - GET  /api/boards?projectId=
 * - POST /api/boards
 * - GET  /api/boards/:id
 * - PUT  /api/boards/:id                        (optimistic concurrency -> 409 + Q5 flow sync)
 * - GET  /api/boards/:id/versions
 * - POST /api/boards/:id/restore                { version }
 * - POST /api/boards/:id/comments               { nodeId, text, preset?, parentId? } (Q3 + idempotent @agent)
 * - PATCH /api/boards/:id/comments/:commentId   { resolved } (Q3)
 * - POST /api/boards/:id/ask                    { instruction, selection?: { nodeIds }, agentId? } (Q1 + Q6)
 * - POST /api/boards/:id/runs/:runId/stop       (Q1)
 * - GET  /api/boards/:id/flow                   (Q5 stats: runsToday, runsWithAiToday, lastRun)
 * - POST /api/boards/:id/flow/nodes/:nodeId/run { event? } (Q5 "Executar etapa")
 */

import type { AutomationAction } from "@openbot/shared/automations";
import { emptyBoardDocument, getBoardTemplate } from "@openbot/shared/boards";
import {
  buildTargetedEditPrompt,
  TARGETED_EDIT_PRESETS,
  type TargetedEditLocale,
  type TargetedEditPreset,
  type TargetedEditRequest,
} from "@openbot/shared/targeted-edit";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { AutomationEvent } from "../automations/engine";
import {
  buildBoardAskPrompt,
  createBoardAskManager,
  createBoardMentionDispatcher,
  executeSingleFlowNode,
  type FlowAutomationEnginePort,
  hasAgentMention,
  readBoardFlowStats,
  syncBoardFlowAutomations,
} from "./ask-and-flow";
import type { BoardCollabHub } from "./collab";
import {
  BoardNotFoundError,
  BoardPermissionError,
  BoardValidationError,
  BoardVersionConflictError,
} from "./errors";
import type { BoardStore } from "./store";

export type CollaborativeBoardRoutesDeps = {
  store: BoardStore;
  collab?: BoardCollabHub;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  locale?: TargetedEditLocale;
  /** Optional agent executor for Q1 `/ask` runs. */
  runBoardAgent?: (input: {
    boardId: string;
    projectId: string;
    actorId: string;
    agentId: string;
    prompt: string;
    signal: AbortSignal;
    emitChecklist: (markdown: string) => void;
  }) => Promise<void>;
  /** Optional LLM responder for Q3 `@agent` mentions in comments. */
  replyToMention?: (
    prompt: string,
    ctx?: {
      boardId: string;
      projectId: string;
      actorId: string;
      /** The agent named in the comment; absent for a plain "@agente". */
      agentId?: string;
    },
  ) => Promise<string>;
  /** Optional Task 49 automation engine for Q5 flow sync and stats. */
  flowEngine?: FlowAutomationEnginePort;
  /** Optional single-step executor for Q5 "Executar etapa". */
  executeFlowAction?: (
    action: AutomationAction,
    event: AutomationEvent,
  ) => Promise<{ summary: string; tokensUsed?: number }>;
};

const PRESET_SET = new Set<string>(TARGETED_EDIT_PRESETS);

export function createCollaborativeBoardRoutes(
  deps: CollaborativeBoardRoutesDeps,
) {
  const { store, collab, requireUser, flowEngine } = deps;
  const defaultLocale: TargetedEditLocale = deps.locale ?? "pt-BR";
  const askManager = createBoardAskManager({
    onStep: (event) => {
      collab?.broadcastEvent(event.boardId, event);
    },
  });
  collab?.onAgentCommit((commit) =>
    askManager.recordAgentEdit(commit.boardId, commit.agentId, commit.reason),
  );
  const mentionDispatcher = createBoardMentionDispatcher();
  const router = new Hono<{ Variables: AppVariables }>();
  router.use("*", requireUser);

  function mapError(error: unknown) {
    if (error instanceof BoardNotFoundError) {
      return { status: 404 as const, body: { error: error.message } };
    }
    if (error instanceof BoardPermissionError) {
      return { status: 403 as const, body: { error: error.message } };
    }
    if (error instanceof BoardValidationError) {
      return {
        status: 400 as const,
        body: { error: error.message, code: error.code },
      };
    }
    if (error instanceof BoardVersionConflictError) {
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
    return null;
  }

  router.get("/", async (context) => {
    const actor = context.var.actor;
    const projectId = context.req.query("projectId")?.trim() || "";
    if (!projectId) {
      return context.json(
        {
          error: "Informe `projectId` para listar os quadros.",
          code: "missing_project_id",
        },
        400,
      );
    }
    const includeArchived = context.req.query("includeArchived") === "true";
    try {
      const items = await store.listBoards(actor, {
        projectId,
        includeArchived,
      });
      return context.json({ boards: items });
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/", async (context) => {
    const actor = context.var.actor;
    const body = (await context.req.json().catch(() => null)) as {
      projectId?: unknown;
      title?: unknown;
      document?: unknown;
      templateId?: unknown;
      locale?: unknown;
      reason?: unknown;
    } | null;

    const projectId =
      typeof body?.projectId === "string" ? body.projectId.trim() : "";
    if (!projectId) {
      return context.json(
        { error: "Informe `projectId`.", code: "missing_project_id" },
        400,
      );
    }
    const title = typeof body?.title === "string" ? body.title : "";
    const locale: TargetedEditLocale =
      body?.locale === "en" ? "en" : defaultLocale;
    const template =
      typeof body?.templateId === "string"
        ? getBoardTemplate(body.templateId)
        : undefined;
    const document =
      body?.document !== undefined
        ? body.document
        : template
          ? template.build(locale)
          : emptyBoardDocument();
    const reason =
      typeof body?.reason === "string" && body.reason.trim()
        ? body.reason.trim().slice(0, 240)
        : template
          ? `criação a partir do template "${template.name[locale]}"`
          : "criação inicial";

    try {
      const created = await store.createBoard({
        projectId,
        title,
        document,
        createdByKind: "person",
        createdById: actor.id,
        reason,
        actor,
      });
      return context.json(
        { board: created.board, version: created.version },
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
      const board = await store.getBoard(actor, context.req.param("id"));
      return context.json({ board });
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.put("/:id", async (context) => {
    const actor = context.var.actor;
    const boardId = context.req.param("id");
    const body = (await context.req.json().catch(() => null)) as {
      expectedVersion?: unknown;
      document?: unknown;
      title?: unknown;
      reason?: unknown;
    } | null;

    const expectedVersion = body?.expectedVersion;
    if (
      typeof expectedVersion !== "number" ||
      !Number.isInteger(expectedVersion) ||
      expectedVersion < 1
    ) {
      return context.json(
        {
          error: "Informe `expectedVersion` (inteiro >= 1).",
          code: "invalid_expected_version",
        },
        400,
      );
    }

    try {
      let updated = await store.updateDocument({
        boardId,
        expectedVersion,
        document: body?.document,
        ...(typeof body?.title === "string" ? { title: body.title } : {}),
        authorKind: "person",
        authorId: actor.id,
        reason:
          typeof body?.reason === "string" && body.reason.trim()
            ? body.reason.trim().slice(0, 240)
            : "edição no quadro",
        actor,
      });

      let syncedAutomations: unknown[] = [];
      if (flowEngine) {
        const synced = await syncBoardFlowAutomations({
          boardId,
          projectId: updated.board.projectId,
          actorId: actor.id,
          document: updated.board.document,
          engine: flowEngine,
        });
        syncedAutomations = synced.automations;
        if (synced.automations.length > 0) {
          updated = await store.updateDocument({
            boardId,
            expectedVersion: updated.version.version,
            document: synced.updatedDocument,
            authorKind: "system",
            authorId: "flow-sync",
            reason: "sincronização de automações do fluxo",
            actor,
          });
        }
      }

      collab?.notifyVersionCommitted({
        boardId,
        version: updated.version.version,
        document: updated.version.document,
      });
      return context.json({
        board: updated.board,
        version: updated.version,
        ...(flowEngine ? { automations: syncedAutomations } : {}),
      });
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.get("/:id/versions", async (context) => {
    const actor = context.var.actor;
    try {
      const versions = await store.listVersions(actor, context.req.param("id"));
      return context.json({ versions });
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/restore", async (context) => {
    const actor = context.var.actor;
    const boardId = context.req.param("id");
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
      const restored = await store.restoreVersion(actor, boardId, version);
      collab?.notifyVersionCommitted({
        boardId,
        version: restored.version.version,
        document: restored.version.document,
      });
      return context.json({
        board: restored.board,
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
    const boardId = context.req.param("id");
    const body = (await context.req.json().catch(() => null)) as {
      nodeId?: unknown;
      text?: unknown;
      preset?: unknown;
      parentId?: unknown;
      agentId?: unknown;
    } | null;

    const mentionedAgentId =
      typeof body?.agentId === "string" ? body.agentId.trim() : "";
    const nodeId = typeof body?.nodeId === "string" ? body.nodeId.trim() : "";
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    const presetRaw =
      typeof body?.preset === "string" ? body.preset.trim() : undefined;
    const parentId =
      typeof body?.parentId === "string" && body.parentId.trim()
        ? body.parentId.trim()
        : null;

    if (!nodeId) {
      return context.json(
        {
          error: "Informe o `nodeId` do nó comentado.",
          code: "missing_node_id",
        },
        400,
      );
    }
    if (!text && !presetRaw) {
      return context.json(
        {
          error: "Informe o comentário em `text` ou escolha um `preset`.",
          code: "empty_comment",
        },
        400,
      );
    }
    if (presetRaw && !PRESET_SET.has(presetRaw)) {
      return context.json(
        { error: `Preset inválido: "${presetRaw}".`, code: "invalid_preset" },
        400,
      );
    }

    try {
      const board = await store.getBoard(actor, boardId);
      const node = board.document.nodes.find(
        (candidate) => candidate.id === nodeId,
      );
      if (!node) {
        return context.json(
          {
            error: `Nó "${nodeId}" não encontrado no quadro.`,
            code: "node_not_found",
          },
          404,
        );
      }

      const targetedEdit: TargetedEditRequest = {
        target: {
          kind: "board_node",
          id: nodeId,
          selection: {
            text: node.data.text ?? node.data.title ?? node.data.ref ?? "",
            start: 0,
            end: (node.data.text ?? node.data.title ?? node.data.ref ?? "")
              .length,
          },
        },
        ...(text ? { instruction: text } : {}),
        ...(presetRaw ? { preset: presetRaw as TargetedEditPreset } : {}),
      };

      const prompt = buildTargetedEditPrompt(targetedEdit, {
        locale: defaultLocale,
        targetText: JSON.stringify({
          id: node.id,
          kind: node.kind,
          data: node.data,
        }),
      });

      const comment = await store.createComment({
        actor,
        boardId,
        nodeId,
        parentId,
        text: text || `[${presetRaw}]`,
        status: "open",
      });

      let agentReply = null;
      let agentFailed = false;
      const mentionsAgent =
        Boolean(mentionedAgentId) || hasAgentMention(comment.text);
      if (mentionsAgent && !deps.replyToMention) {
        return context.json(
          {
            error: "board_agent_unavailable",
            message: "Respondedor de menção indisponível para este quadro.",
            comment,
          },
          503,
        );
      }
      if (deps.replyToMention && mentionsAgent) {
        const claimed = await store.claimCommentAgentTrigger(comment.id);
        if (claimed) {
          const threadComments = board.comments.filter(
            (c) =>
              c.nodeId === nodeId &&
              (c.id === parentId || c.parentId === parentId),
          );
          // The comment is already saved: an agent that fails to answer must not read as a lost comment.
          const result = await mentionDispatcher
            .dispatchIfMentioned({
              comment,
              node,
              threadComments: [...threadComments, comment],
              addressed: Boolean(mentionedAgentId),
              complete: (mentionPrompt) =>
                deps.replyToMention!(mentionPrompt, {
                  boardId,
                  projectId: board.projectId,
                  actorId: actor.id,
                  ...(mentionedAgentId ? { agentId: mentionedAgentId } : {}),
                }),
              postReply: async (replyArgs) =>
                store.createComment({
                  actor,
                  boardId,
                  nodeId: replyArgs.nodeId,
                  parentId: replyArgs.parentId,
                  authorKind: "agent",
                  text: replyArgs.text,
                  status: "applied",
                }),
            })
            .catch((error: unknown) => {
              console.error(
                JSON.stringify({
                  type: "board-mention-error",
                  boardId,
                  commentId: comment.id,
                  error: error instanceof Error ? error.message : String(error),
                }),
              );
              return null;
            });
          agentReply = result?.reply ?? null;
          agentFailed = result === null;
        }
      }

      return context.json(
        {
          comment,
          ...(agentReply ? { agentReply } : {}),
          ...(agentFailed ? { agentFailed } : {}),
          targetedEdit,
          prompt,
        },
        201,
      );
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  /** Q3: Resolve or reopen a comment thread on a board node. */
  router.patch("/:id/comments/:commentId", async (context) => {
    const actor = context.var.actor;
    const boardId = context.req.param("id");
    const commentId = context.req.param("commentId");
    const body = (await context.req.json().catch(() => null)) as {
      resolved?: unknown;
    } | null;
    const resolved = body?.resolved !== false;
    try {
      const comment = await store.resolveComment({
        actor,
        boardId,
        commentId,
        resolved,
      });
      return context.json({ comment });
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  /** Q1 + Q6: Ask an agent to act on the board (or selected nodes wrapped in <quoted_board_data>). */
  router.post("/:id/ask", async (context) => {
    const actor = context.var.actor;
    const boardId = context.req.param("id");
    const body = (await context.req.json().catch(() => null)) as {
      instruction?: unknown;
      selection?: { nodeIds?: unknown };
      agentId?: unknown;
    } | null;

    const instruction =
      typeof body?.instruction === "string" ? body.instruction.trim() : "";
    if (!instruction) {
      return context.json(
        {
          error: "Informe a instrução em `instruction`.",
          code: "empty_instruction",
        },
        400,
      );
    }
    const selectionNodeIds = Array.isArray(body?.selection?.nodeIds)
      ? body.selection.nodeIds.filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0,
        )
      : undefined;
    const agentId =
      typeof body?.agentId === "string" && body.agentId.trim()
        ? body.agentId.trim()
        : "board-agent";

    try {
      await store.getBoard(actor, boardId);
      if (!deps.runBoardAgent) {
        return context.json(
          {
            error: "board_agent_unavailable",
            message: "Executor de agente indisponível para este quadro.",
          },
          503,
        );
      }
      if (collab) {
        await collab.flushBeforeAgentWrite(boardId);
      }
      const freshBoard = await store.getBoard(actor, boardId);
      const prompt = buildBoardAskPrompt({
        boardTitle: freshBoard.title,
        document: freshBoard.document,
        instruction,
        selectionNodeIds,
        locale: defaultLocale,
        board: { id: boardId, version: freshBoard.currentVersion },
      });

      const run = askManager.startRun({
        boardId,
        agentId,
        preRunVersion: freshBoard.currentVersion,
        execute: async ({ signal, emitChecklist }) => {
          await deps.runBoardAgent!({
            boardId,
            projectId: freshBoard.projectId,
            actorId: actor.id,
            agentId,
            prompt,
            signal,
            emitChecklist,
          });
        },
      });

      return context.json({ run, prompt }, 202);
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  /** Q1: Stop an active agent run on the board (keeps already-saved edits). */
  router.post("/:id/runs/:runId/stop", async (context) => {
    const actor = context.var.actor;
    const boardId = context.req.param("id");
    const runId = context.req.param("runId");
    try {
      await store.getBoard(actor, boardId);
      const run = askManager.stopRun(boardId, runId);
      return context.json({ run });
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  /** Q5: Read flow automation stats (runsToday, runsWithAiToday, lastRun) for a board. */
  router.get("/:id/flow", async (context) => {
    const actor = context.var.actor;
    const boardId = context.req.param("id");
    try {
      const board = await store.getBoard(actor, boardId);
      const triggerNode = board.document.nodes.find(
        (n) => n.kind === "trigger",
      );
      const automationId = triggerNode?.data.automationId ?? null;
      if (!flowEngine) {
        return context.json({
          flow: {
            automationId,
            enabled: triggerNode?.data.enabled !== false,
            runsToday: 0,
            runsWithAiToday: 0,
            maxAgentRunsPerDay: 10,
            lastRun: null,
          },
        });
      }
      const flow = await readBoardFlowStats({
        actorId: actor.id,
        automationId,
        engine: flowEngine,
      });
      return context.json({ flow });
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  /** Q5: "Executar etapa" — run only the selected single flow node against an event. */
  router.post("/:id/flow/nodes/:nodeId/run", async (context) => {
    const actor = context.var.actor;
    const boardId = context.req.param("id");
    const nodeId = context.req.param("nodeId");
    const body = (await context.req.json().catch(() => null)) as {
      event?: AutomationEvent;
    } | null;
    try {
      const board = await store.getBoard(actor, boardId);
      const triggerNode = board.document.nodes.find(
        (n) => n.kind === "trigger",
      );
      const automationId = triggerNode?.data.automationId ?? undefined;
      // P1-C: projectId is ALWAYS the board's own project; ignore any client-supplied projectId.
      const event: AutomationEvent = {
        id: body?.event?.id || `evt_step_${Date.now()}`,
        type: body?.event?.type ?? "task.status_changed",
        projectId: board.projectId,
        agentId: body?.event?.agentId ?? null,
        fromStatus: body?.event?.fromStatus ?? null,
        toStatus: body?.event?.toStatus ?? null,
        payload: {
          ...(body?.event?.payload ?? {}),
          boardId,
          projectId: board.projectId,
          triggeredBy: actor.id,
          manualStepTest: true,
        },
      };
      const executeAction =
        deps.executeFlowAction ??
        (flowEngine?.executeAction
          ? (action: AutomationAction, ev: AutomationEvent) =>
              flowEngine.executeAction!(action, ev, {
                automationId,
                projectId: board.projectId,
                actorId: actor.id,
                recordRun: true,
              })
          : async (action: AutomationAction) => ({
              summary: `Etapa ${action.kind} executada em modo de teste.`,
              tokensUsed: 0,
            }));
      const result = await executeSingleFlowNode({
        document: board.document,
        nodeId,
        event,
        executeAction,
      });
      return context.json({ result });
    } catch (error) {
      const mapped = mapError(error);
      if (mapped) return context.json(mapped.body, mapped.status);
      throw error;
    }
  });

  return router;
}
