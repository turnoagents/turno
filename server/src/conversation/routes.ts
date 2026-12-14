/**
 * HTTP routes for Conversation Logic (#744, #746, #760):
 *
 * Part A (#744 — Agent requests Full Access in a conversation):
 * - `POST /api/approvals/full-access/request`
 * - `POST /api/approvals/full-access/:id/decision`
 * - `POST /api/approvals/full-access/threads/:threadId/end`
 * - `GET  /api/approvals/full-access/threads/:threadId`
 *
 * Part B (#746 — Linking a project to a 1:1 conversation):
 * - `GET    /api/channels/linkable-projects`
 * - `PUT    /api/channels/:channelId/project`
 * - `DELETE /api/channels/:channelId/project`
 *
 * Part C (#760 — Context window usage, limit, and `STATE.md` before compaction):
 * - `GET  /api/conversations/:threadId/context-usage`
 * - `PUT  /api/conversations/:threadId/context-limit`
 * - `POST /api/conversations/:threadId/compact`
 * - `GET  /api/conversations/:threadId/state`
 * - `PUT  /api/conversations/:threadId/state`
 */
import type { Message } from "@ag-ui/core";
import {
  FullAccessForbiddenCallerError,
  FullAccessModeCapBlockedError,
  FullAccessRequestNotFoundError,
  FullAccessRequestRefusedError,
  type FullAccessRequestService,
  type SessionCallerIdentity,
} from "../approvals/full-access-requests";
import {
  ConversationNotDirectError,
  ConversationNotFoundError,
  type createConversationProjectService,
  ProjectLinkPermissionError,
} from "../projects/conversation-project";
import { resolveContextBudget } from "./context-fit";
import {
  ContextLimitValidationError,
  type ConversationContextService,
  isSafeConversationIdentifier,
  type StateSectionInput,
} from "./context-state";

export type ConversationRouteActor = {
  id: string;
  role: "admin" | "user" | string;
  viaApiToken?: boolean;
  isAgentOrBot?: boolean;
  initiatorKind?: string;
};

export type ConversationLogicRouterDeps = {
  fullAccess?: FullAccessRequestService;
  projects?: ReturnType<typeof createConversationProjectService>;
  context?: ConversationContextService;
  /** Authorizes access to a conversation thread for #760 routes (owner/member check, P1-1). */
  authorizeThread?: (
    threadId: string,
    actor: ConversationRouteActor,
  ) => Promise<boolean> | boolean;
  resolveActor?: (
    request: Request,
  ) => Promise<ConversationRouteActor | null> | ConversationRouteActor | null;
  resolveConversationMessages?: (
    threadId: string,
    actor: ConversationRouteActor,
  ) => Promise<{
    botId?: string;
    messages: readonly Message[];
    instructionsText?: string;
    toolsText?: string;
    memoryText?: string;
    filesText?: string;
    provider?: string;
    model?: string;
    modelDefaultWindowTokens?: number;
    maxOutputTokens?: number;
    engine?: string | null;
  }>;
};

/** A window size the screen sent in the query, kept only when it is a sane token count. */
export function windowFromQuery(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 16_384 && value <= 10_000_000
    ? value
    : undefined;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

async function readJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text.trim()) return {};
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("Body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function extractCallerFromHeaders(
  request: Request,
  actor: ConversationRouteActor,
): SessionCallerIdentity {
  const auth = request.headers.get("authorization") ?? "";
  const tokenHeader = request.headers.get("x-openbot-agent-token");
  const botHeader = request.headers.get("x-openbot-bot-id");
  const initiator = request.headers.get("x-openbot-initiator-kind");
  return {
    userId: actor.id,
    viaApiToken:
      actor.viaApiToken === true || auth.toLowerCase().startsWith("bearer "),
    isAgentOrBot:
      actor.isAgentOrBot === true || Boolean(tokenHeader) || Boolean(botHeader),
    ...(actor.initiatorKind || initiator
      ? { initiatorKind: actor.initiatorKind ?? initiator ?? undefined }
      : {}),
  };
}

export function createConversationLogicRoutes(
  deps: ConversationLogicRouterDeps,
) {
  async function getActor(
    request: Request,
    caller?: ConversationRouteActor,
  ): Promise<ConversationRouteActor | null> {
    if (caller) return caller;
    if (deps.resolveActor) {
      return await deps.resolveActor(request);
    }
    const userId = request.headers.get("x-openbot-user-id")?.trim();
    if (!userId) return null;
    const role = request.headers.get("x-openbot-user-role")?.trim() || "user";
    return { id: userId, role };
  }

  async function handle(
    request: Request,
    caller?: ConversationRouteActor,
  ): Promise<Response> {
    const url = new URL(request.url, "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method.toUpperCase();

    const actor = await getActor(request, caller);
    if (!actor) {
      return jsonResponse(
        { error: "unauthorized", message: "Sign in required." },
        401,
      );
    }
    // `const` after the guard keeps the non-null type inside the nested route helpers.
    const currentActor: ConversationRouteActor = actor;

    try {
      // =====================================================================
      // Part A (#744): Full Access request, decision, end, and state routes
      // =====================================================================
      if (method === "POST" && path === "/api/approvals/full-access/request") {
        if (!deps.fullAccess) {
          return jsonResponse({ error: "full_access_unavailable" }, 400);
        }
        const body = await readJsonBody(request);
        const threadId =
          typeof body.threadId === "string" ? body.threadId.trim() : "";
        const botId = typeof body.botId === "string" ? body.botId.trim() : "";
        const reason = typeof body.reason === "string" ? body.reason : "";
        const blockedAction =
          typeof body.blockedAction === "string" ? body.blockedAction : "";
        const channelId =
          typeof body.channelId === "string" ? body.channelId.trim() : null;

        const result = await deps.fullAccess.requestFullAccess({
          ownerUserId: actor.id,
          threadId,
          channelId,
          botId,
          reason,
          blockedAction,
        });
        return jsonResponse(
          result,
          result.request.status === "pending" ? 201 : 200,
        );
      }

      const fullAccessDecisionMatch =
        /^\/api\/approvals\/full-access\/([^/]+)\/decision$/.exec(path);
      if (method === "POST" && fullAccessDecisionMatch) {
        if (!deps.fullAccess) {
          return jsonResponse({ error: "full_access_unavailable" }, 400);
        }
        const requestId = decodeURIComponent(fullAccessDecisionMatch[1] ?? "");
        const body = await readJsonBody(request);
        const decision = body.decision;
        if (decision !== "allow" && decision !== "deny") {
          return jsonResponse(
            {
              error: "invalid_decision",
              message: "Decision must be 'allow' or 'deny'.",
            },
            400,
          );
        }
        const caller = extractCallerFromHeaders(request, actor);
        const result = await deps.fullAccess.decide({
          requestId,
          decision,
          caller,
        });
        return jsonResponse(result, 200);
      }

      const fullAccessEndMatch =
        /^\/api\/approvals\/full-access\/threads\/([^/]+)\/end$/.exec(path);
      if (method === "POST" && fullAccessEndMatch) {
        if (!deps.fullAccess) {
          return jsonResponse({ error: "full_access_unavailable" }, 400);
        }
        const threadId = decodeURIComponent(fullAccessEndMatch[1] ?? "");
        const body = await readJsonBody(request);
        const botId =
          typeof body.botId === "string" && body.botId.trim()
            ? body.botId.trim()
            : undefined;
        const caller = extractCallerFromHeaders(request, actor);
        const result = await deps.fullAccess.endForConversation({
          ownerUserId: actor.id,
          threadId,
          ...(botId ? { botId } : {}),
          reason: "person_ended",
          caller,
        });
        return jsonResponse(result, 200);
      }

      const fullAccessStateMatch =
        /^\/api\/approvals\/full-access\/threads\/([^/]+)$/.exec(path);
      if (method === "GET" && fullAccessStateMatch) {
        if (!deps.fullAccess) {
          return jsonResponse({ error: "full_access_unavailable" }, 400);
        }
        const threadId = decodeURIComponent(fullAccessStateMatch[1] ?? "");
        const botId = url.searchParams.get("botId")?.trim() || "default";
        return jsonResponse(
          await deps.fullAccess.stateForConversation({
            ownerUserId: actor.id,
            threadId,
            botId,
          }),
          200,
        );
      }

      // =====================================================================
      // Part B (#746): 1:1 Conversation project linking routes
      // =====================================================================
      if (method === "GET" && path === "/api/channels/linkable-projects") {
        if (!deps.projects) {
          return jsonResponse({ error: "projects_unavailable" }, 400);
        }
        const q = url.searchParams.get("q") ?? undefined;
        const projects = await deps.projects.listLinkableProjects(actor, { q });
        return jsonResponse({ projects }, 200);
      }

      const channelProjectMatch = /^\/api\/channels\/([^/]+)\/project$/.exec(
        path,
      );
      if (channelProjectMatch) {
        if (!deps.projects) {
          return jsonResponse({ error: "projects_unavailable" }, 400);
        }
        const channelId = decodeURIComponent(channelProjectMatch[1] ?? "");
        if (method === "PUT") {
          const body = await readJsonBody(request);
          const projectId =
            typeof body.projectId === "string" ? body.projectId.trim() : "";
          if (!projectId) {
            return jsonResponse(
              {
                error: "invalid_project_id",
                message: "Supply a non-empty projectId.",
              },
              400,
            );
          }
          const linked = await deps.projects.linkProject(actor, {
            channelId,
            projectId,
          });
          return jsonResponse(linked, 200);
        }
        if (method === "DELETE") {
          const unlinked = await deps.projects.unlinkProject(actor, {
            channelId,
          });
          return jsonResponse(unlinked, 200);
        }
      }

      // =====================================================================
      // Part C (#760): Context window usage, limit, STATE.md, and compaction
      // =====================================================================
      async function ensureThreadAccess(
        threadId: string,
        botId?: string,
      ): Promise<Response | null> {
        if (!isSafeConversationIdentifier(threadId)) {
          return jsonResponse({ error: "invalid_identifier" }, 400);
        }
        if (botId !== undefined && !isSafeConversationIdentifier(botId)) {
          return jsonResponse({ error: "invalid_identifier" }, 400);
        }
        if (deps.authorizeThread) {
          const allowed = await deps.authorizeThread(threadId, currentActor);
          if (!allowed)
            return jsonResponse({ error: "conversation_not_found" }, 404);
          return null;
        }
        // Fail closed when neither authorizeThread nor resolveConversationMessages is configured.
        if (!deps.resolveConversationMessages) {
          return jsonResponse({ error: "conversation_not_found" }, 404);
        }
        return null;
      }
      const contextUsageMatch =
        /^\/api\/conversations\/([^/]+)\/context-usage$/.exec(path);
      if (method === "GET" && contextUsageMatch) {
        if (!deps.context) {
          return jsonResponse({ error: "context_service_unavailable" }, 400);
        }
        const threadId = decodeURIComponent(contextUsageMatch[1] ?? "");
        const denied = await ensureThreadAccess(
          threadId,
          url.searchParams.get("botId")?.trim() || "default",
        );
        if (denied) return denied;
        const fallback = {
          botId: url.searchParams.get("botId")?.trim() || "default",
          messages: [],
          provider: url.searchParams.get("provider") ?? undefined,
          model: url.searchParams.get("model") ?? undefined,
          engine: url.searchParams.get("engine") ?? null,
          // #802: the catalogue's window for the model on screen (models.dev). Without it the usage
          // fell back to the provider table (Claude 200k/400k) while the run used the catalogue's 1M.
          modelDefaultWindowTokens: windowFromQuery(
            url.searchParams.get("modelWindow"),
          ),
        };
        const resolved = deps.resolveConversationMessages
          ? await deps.resolveConversationMessages(threadId, actor)
          : fallback;
        // The query is how the screen names the model it is showing; the platform holds the
        // messages. Neither side alone is the whole picture.
        const usage = deps.context.getContextUsage({
          ...fallback,
          ...resolved,
          ...(url.searchParams.get("provider")
            ? { provider: url.searchParams.get("provider") ?? undefined }
            : {}),
          ...(url.searchParams.get("model")
            ? { model: url.searchParams.get("model") ?? undefined }
            : {}),
          threadId,
        });
        return jsonResponse(usage, 200);
      }

      const contextLimitMatch =
        /^\/api\/conversations\/([^/]+)\/context-limit$/.exec(path);
      if (method === "PUT" && contextLimitMatch) {
        if (!deps.context) {
          return jsonResponse({ error: "context_service_unavailable" }, 400);
        }
        const threadId = decodeURIComponent(contextLimitMatch[1] ?? "");
        const denied = await ensureThreadAccess(threadId);
        if (denied) return denied;
        const body = await readJsonBody(request);
        const engine =
          typeof body.engine === "string" ? body.engine.trim() : null;
        let modelDefaultWindowTokens =
          typeof body.modelDefaultWindowTokens === "number"
            ? body.modelDefaultWindowTokens
            : undefined;
        if (
          modelDefaultWindowTokens === undefined &&
          deps.resolveConversationMessages
        ) {
          const resolved = await deps.resolveConversationMessages(
            threadId,
            actor,
          );
          modelDefaultWindowTokens =
            resolved.modelDefaultWindowTokens ??
            resolveContextBudget(resolved.provider, resolved.model ?? "")
              .contextWindow;
        }

        if (typeof body.command === "string") {
          const result = await deps.context.applyContextChatCommand({
            threadId,
            command: body.command,
            modelDefaultWindowTokens,
            engine,
          });
          return jsonResponse(result, 200);
        }

        // `customLimitTokens` is the name the screen contract uses; `limitTokens` is kept for the
        // first clients built against the route. Both mean the same thing.
        // Explicit full-window requests (`fullWindow: true`, `mode: "full"`, or `"full"`) set
        // the conversation limit to the model's full window (#817).
        const rawLimit = body.customLimitTokens ?? body.limitTokens;
        const wantsFullWindow =
          body.fullWindow === true ||
          body.mode === "full" ||
          rawLimit === "full";
        const customLimitTokens = wantsFullWindow
          ? (modelDefaultWindowTokens ?? 400_000)
          : rawLimit === null || rawLimit === undefined
            ? null
            : Number(rawLimit);
        const result = await deps.context.setCustomLimit({
          threadId,
          customLimitTokens,
          modelDefaultWindowTokens,
          engine,
        });
        return jsonResponse(result, 200);
      }

      const compactMatch = /^\/api\/conversations\/([^/]+)\/compact$/.exec(
        path,
      );
      if (method === "POST" && compactMatch) {
        if (!deps.context) {
          return jsonResponse({ error: "context_service_unavailable" }, 400);
        }
        const threadId = decodeURIComponent(compactMatch[1] ?? "");
        const body = await readJsonBody(request);
        const requestedBotId =
          (typeof body.botId === "string" && body.botId.trim()) || "default";
        const denied = await ensureThreadAccess(threadId, requestedBotId);
        if (denied) return denied;
        const fromBody = {
          botId:
            (typeof body.botId === "string" && body.botId.trim()) || "default",
          messages: Array.isArray(body.messages)
            ? (body.messages as Message[])
            : [],
          provider:
            typeof body.provider === "string" ? body.provider : undefined,
          model: typeof body.model === "string" ? body.model : undefined,
          modelDefaultWindowTokens:
            typeof body.modelDefaultWindowTokens === "number"
              ? body.modelDefaultWindowTokens
              : undefined,
          maxOutputTokens:
            typeof body.maxOutputTokens === "number"
              ? body.maxOutputTokens
              : undefined,
          engine: typeof body.engine === "string" ? body.engine : null,
        };
        const resolved = deps.resolveConversationMessages
          ? {
              ...fromBody,
              ...(await deps.resolveConversationMessages(threadId, actor)),
            }
          : fromBody;
        const stateInput =
          body.state && typeof body.state === "object"
            ? (body.state as StateSectionInput)
            : undefined;
        const result = await deps.context.compactNow({
          threadId,
          botId: resolved.botId,
          messages: resolved.messages,
          provider: resolved.provider,
          model: resolved.model,
          modelDefaultWindowTokens: resolved.modelDefaultWindowTokens,
          maxOutputTokens: resolved.maxOutputTokens,
          engine: resolved.engine,
          stateInput,
        });
        return jsonResponse(result, 200);
      }

      const stateMatch = /^\/api\/conversations\/([^/]+)\/state$/.exec(path);
      if (stateMatch) {
        if (!deps.context) {
          return jsonResponse({ error: "context_service_unavailable" }, 400);
        }
        const threadId = decodeURIComponent(stateMatch[1] ?? "");
        const botId = url.searchParams.get("botId")?.trim() || "default";
        if (method === "GET") {
          const denied = await ensureThreadAccess(threadId, botId);
          if (denied) return denied;
          const state = deps.context.readState(threadId, botId);
          return jsonResponse({ state }, 200);
        }
        if (method === "PUT") {
          const body = await readJsonBody(request);
          const resolvedBotId =
            typeof body.botId === "string" && body.botId.trim()
              ? body.botId.trim()
              : botId;
          const denied = await ensureThreadAccess(threadId, resolvedBotId);
          if (denied) return denied;
          const state = await deps.context.saveState({
            threadId,
            botId: resolvedBotId,
            sections: body as StateSectionInput,
          });
          return jsonResponse({ state }, 200);
        }
      }

      return jsonResponse({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof SyntaxError) {
        return jsonResponse(
          { error: "invalid_json", message: "Supply a valid JSON body." },
          400,
        );
      }
      if (error instanceof FullAccessForbiddenCallerError) {
        return jsonResponse({ error: error.code, message: error.message }, 403);
      }
      if (error instanceof FullAccessModeCapBlockedError) {
        return jsonResponse(
          {
            error: error.code,
            status: "blocked_by_admin",
            blockedByAdmin: error.blockedByAdmin,
            message: error.message,
          },
          403,
        );
      }
      if (error instanceof FullAccessRequestNotFoundError) {
        return jsonResponse({ error: error.code, message: error.message }, 404);
      }
      if (error instanceof FullAccessRequestRefusedError) {
        return jsonResponse(
          { error: error.code, message: error.message },
          error.status,
        );
      }
      if (error instanceof ProjectLinkPermissionError) {
        return jsonResponse({ error: error.code, message: error.message }, 403);
      }
      if (error instanceof ConversationNotDirectError) {
        return jsonResponse({ error: error.code, message: error.message }, 400);
      }
      if (error instanceof ConversationNotFoundError) {
        return jsonResponse({ error: error.code, message: error.message }, 404);
      }
      if (error instanceof ContextLimitValidationError) {
        return jsonResponse(
          { error: error.code, message: error.message },
          error.status,
        );
      }
      return jsonResponse(
        {
          error: "internal_error",
          message: error instanceof Error ? error.message : String(error),
        },
        500,
      );
    }
  }

  return {
    fetch: handle,
  };
}
