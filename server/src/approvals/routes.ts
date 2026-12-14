import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { type AppVariables, requireAdmin } from "../auth/guards";
import { HostAccessRefusedError } from "../host-access/broker";
import {
  FullAccessForbiddenCallerError,
  FullAccessModeCapBlockedError,
  FullAccessRequestNotFoundError,
  FullAccessRequestRefusedError,
  type FullAccessRequestService,
} from "./full-access-requests";
import type { ApprovalService } from "./service";
import {
  ACTION_KIND_POLICIES,
  ACTION_KINDS,
  APPROVAL_DECISIONS,
  APPROVAL_MODES,
  ApprovalConflictError,
  ApprovalNotFoundError,
  type ApprovalPreferences,
  ApprovalRefusedError,
  ApprovalValidationError,
  HOST_COMMAND_PREFERENCES,
  RULE_BEHAVIOURS,
} from "./types";

const pattern = z.string().trim().min(1).max(300);
/** An action class: which Bot, which tool or app, which kind of effect, and which target. */
const ruleInput = z.strictObject({
  botId: pattern.default("*"),
  toolRef: pattern,
  effect: pattern.default("*"),
  scope: pattern.default("*"),
  behaviour: z.enum(RULE_BEHAVIOURS),
});
const hostCommands = z.enum(["ask", "allow", "never"]);
/** A change to a saved rule: any of its fields, and at least one. */
const ruleChange = z
  .strictObject({
    botId: pattern,
    toolRef: pattern,
    effect: pattern,
    scope: pattern,
    behaviour: z.enum(RULE_BEHAVIOURS),
  })
  .partial()
  .refine(
    (input) => Object.keys(input).length > 0,
    "Change at least one field.",
  );

import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";

/** The broker's undo registry, reached from the approvals routes (#627). */
export type ApprovalUndoRoutes = {
  list(actorId: string): Promise<unknown>;
  undo(actorId: string, undoId: string): Promise<unknown>;
};

export function createApprovalRoutes(
  service: ApprovalService,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  undo?: ApprovalUndoRoutes,
  fullAccess?: FullAccessRequestService,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);
  routes.onError((error, context) => {
    if (error instanceof SyntaxError)
      return context.json({ error: "Supply a valid request." }, 400);
    if (error instanceof FullAccessForbiddenCallerError)
      return context.json({ error: error.code, message: error.message }, 403);
    if (error instanceof FullAccessModeCapBlockedError)
      return context.json(
        {
          error: error.code,
          status: "blocked_by_admin",
          blockedByAdmin: error.blockedByAdmin,
          message: error.message,
        },
        403,
      );
    if (error instanceof FullAccessRequestNotFoundError)
      return context.json({ error: error.code, message: error.message }, 404);
    if (error instanceof FullAccessRequestRefusedError)
      return context.json(
        { error: error.code, message: error.message },
        error.status,
      );
    if (error instanceof ApprovalConflictError)
      return context.json(
        {
          error: error.message,
          ...(error.reason ? { reason: error.reason } : {}),
        },
        409,
      );
    if (error instanceof ApprovalValidationError)
      return context.json({ error: error.message, code: error.code }, 400);
    return context.json(
      { error: error.message },
      error instanceof ApprovalNotFoundError
        ? 404
        : error instanceof ApprovalRefusedError ||
            error instanceof HostAccessRefusedError ||
            error instanceof z.ZodError
          ? 400
          : 500,
    );
  });
  routes.get("/", async (context) =>
    context.json(await service.inbox(context.var.actor.id)),
  );
  /*
   * Whether this conversation asks before every step: a task's, started from a check-in. The browser
   * asks before it sends a Bot's look at a page straight to the computer, since a look sent that way
   * carries no conversation for the gate to ask in. Answered by the rule the gate itself applies
   * (`asksEveryChange`), for the asker's own conversations only: anybody else's reads as no.
   */
  routes.get("/threads/:threadId", async (context) =>
    context.json({
      asksEveryStep:
        (await service.store.asksEveryChange?.(
          context.var.actor.id,
          context.req.param("threadId"),
        )) === true,
    }),
  );
  /**
   * #744 — Per-conversation Full Access request, decision, state, and "encerrar agora" routes.
   */
  routes.post("/full-access/request", async (context) => {
    if (!fullAccess)
      return context.json(
        { error: "Full Access requests are unavailable in this deployment." },
        400,
      );
    const input = z
      .strictObject({
        threadId: z.string().trim().min(1),
        channelId: z.string().trim().min(1).nullable().optional(),
        botId: z.string().trim().min(1),
        reason: z.string().trim().min(1).max(280),
        blockedAction: z.string().trim().min(1).max(280),
      })
      .parse(await context.req.json());
    const result = await fullAccess.requestFullAccess({
      ownerUserId: context.var.actor.id,
      threadId: input.threadId,
      channelId: input.channelId ?? null,
      botId: input.botId,
      reason: input.reason,
      blockedAction: input.blockedAction,
    });
    return context.json(
      result,
      result.request.status === "pending" ? 201 : 200,
    );
  });
  routes.post("/full-access/:id/decision", async (context) => {
    if (!fullAccess)
      return context.json(
        { error: "Full Access requests are unavailable in this deployment." },
        400,
      );
    const input = z
      .strictObject({
        decision: z.enum(["allow", "deny"]),
      })
      .parse(await context.req.json());
    const authHeader = context.req.header("authorization") ?? "";
    const caller = {
      userId: context.var.actor.id,
      viaApiToken:
        Boolean(context.var.oauthActor) ||
        authHeader.toLowerCase().startsWith("bearer "),
      isAgentOrBot: Boolean(
        context.req.header("x-openbot-agent-token") ||
          context.req.header("x-openbot-bot-id"),
      ),
    };
    const result = await fullAccess.decide({
      requestId: context.req.param("id"),
      decision: input.decision,
      caller,
    });
    return context.json(result);
  });
  routes.post("/full-access/threads/:threadId/end", async (context) => {
    if (!fullAccess)
      return context.json(
        { error: "Full Access requests are unavailable in this deployment." },
        400,
      );
    const body = (await context.req.json().catch(() => ({}))) as {
      botId?: string;
    };
    const authHeader = context.req.header("authorization") ?? "";
    const caller = {
      userId: context.var.actor.id,
      viaApiToken:
        Boolean(context.var.oauthActor) ||
        authHeader.toLowerCase().startsWith("bearer "),
      isAgentOrBot: Boolean(
        context.req.header("x-openbot-agent-token") ||
          context.req.header("x-openbot-bot-id"),
      ),
    };
    const result = await fullAccess.endForConversation({
      ownerUserId: context.var.actor.id,
      threadId: context.req.param("threadId"),
      ...(typeof body.botId === "string" && body.botId.trim()
        ? { botId: body.botId.trim() }
        : {}),
      reason: "person_ended",
      caller,
    });
    return context.json(result);
  });
  routes.get("/full-access/threads/:threadId", async (context) => {
    if (!fullAccess)
      return context.json(
        { error: "Full Access requests are unavailable in this deployment." },
        400,
      );
    const botId =
      new URL(context.req.url).searchParams.get("botId")?.trim() || "default";
    return context.json(
      await fullAccess.stateForConversation({
        ownerUserId: context.var.actor.id,
        threadId: context.req.param("threadId"),
        botId,
      }),
    );
  });
  routes.post("/computer/:botId", async (context) => {
    try {
      return context.json({
        result: await service.frontendAction(
          context.var.actor.id,
          context.req.param("botId"),
          await context.req.json(),
        ),
      });
    } catch (error) {
      if (error instanceof HeadlessToolSuspension)
        return context.json(
          {
            waiting: true,
            approvalId: error.waiting.requestId,
            reason: error.message,
          },
          202,
        );
      throw error;
    }
  });
  routes.patch("/preferences", async (context) => {
    const input = z
      .strictObject({
        /** The setting (#627). */
        mode: z.enum(APPROVAL_MODES).optional(),
        botId: z.string().min(1).optional(),
        threadId: z.string().min(1).optional(),
        hostCommands: z
          .union([z.enum(HOST_COMMAND_PREFERENCES), hostCommands])
          .optional(),
        /** Legacy: an older client's switch, read as the mode it used to mean. */
        enabled: z.boolean().optional(),
        autoReview: z.boolean().optional(),
      })
      .parse(await context.req.json());
    const mode =
      input.mode ??
      (input.enabled === undefined
        ? undefined
        : input.enabled
          ? "manual"
          : "auto");
    if (mode && input.threadId && fullAccess) {
      await fullAccess.endForConversation({
        ownerUserId: context.var.actor.id,
        threadId: input.threadId,
        ...(input.botId ? { botId: input.botId } : {}),
        reason: "composer_mode_changed",
        nextMode: mode,
      });
    }
    const preference: Partial<ApprovalPreferences> = {
      ...(mode
        ? input.botId
          ? { agentModes: { [input.botId]: mode } }
          : { mode }
        : {}),
      ...(input.hostCommands
        ? {
            hostCommands:
              input.hostCommands === "never"
                ? ("never" as const)
                : ("follow" as const),
          }
        : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.autoReview !== undefined
        ? { autoReview: input.autoReview }
        : {}),
    };
    if (!service.store.policy) {
      if (mode === undefined)
        throw new ApprovalRefusedError("Choose Auto or Manual.");
      await service.store.setEnabled(context.var.actor.id, mode === "manual");
      return context.json({ mode });
    }
    return context.json(
      await service.setPreferences(context.var.actor.id, preference),
    );
  });
  /** The fixed floors and the team's locked rows, for Configurações › Aprovações. */
  routes.get("/floors", async (context) =>
    context.json(await service.floors(context.var.actor.id)),
  );
  /**
   * The actions the Auto mode let run and that can still be put back, newest first. The line in the
   * conversation ("Apagou · Desfazer") reads this, the same way the inbox is read.
   */
  routes.get("/undos", async (context) => {
    if (!undo)
      return context.json(
        { error: "Undo is unavailable in this deployment." },
        400,
      );
    return context.json(await undo.list(context.var.actor.id));
  });
  /** Put back one action Auto allowed, from the Trash. A second answer is refused. */
  routes.post("/undo/:undoId", async (context) => {
    if (!undo)
      return context.json(
        { error: "Undo is unavailable in this deployment." },
        400,
      );
    return context.json(
      await undo.undo(context.var.actor.id, context.req.param("undoId")),
    );
  });
  routes.post("/rules", async (context) =>
    context.json(
      {
        rule: await service.createRule(
          context.var.actor.id,
          ruleInput.parse(await context.req.json()),
        ),
      },
      201,
    ),
  );
  routes.patch("/rules/:id", async (context) =>
    context.json({
      rule: await service.updateRule(
        context.var.actor.id,
        context.req.param("id"),
        ruleChange.parse(await context.req.json()),
      ),
    }),
  );
  /** Team rules and settings. Members read them as locked rows in the inbox; only admins change them. */
  routes.patch("/team", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    const input = z
      .strictObject({
        enforceAutoReview: z.boolean().optional(),
        customRulesEnabled: z.boolean().optional(),
        hostCommandsCap: hostCommands.optional(),
        modeCap: z.enum(APPROVAL_MODES).optional(),
        // One or more kinds of action, each open, asked every time, or left to the person.
        actionKinds: z
          .partialRecord(z.enum(ACTION_KINDS), z.enum(ACTION_KIND_POLICIES))
          .optional(),
      })
      .parse(await context.req.json());
    return context.json(
      await service.setTeamSettings(context.var.actor.id, input),
    );
  });
  routes.post("/team/rules", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    return context.json(
      {
        rule: await service.createTeamRule(
          context.var.actor.id,
          ruleInput.parse(await context.req.json()),
        ),
      },
      201,
    );
  });
  routes.patch("/team/rules/:id", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    return context.json({
      rule: await service.updateTeamRule(
        context.var.actor.id,
        context.req.param("id"),
        ruleChange.parse(await context.req.json()),
      ),
    });
  });
  routes.delete("/team/rules/:id", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    await service.revokeTeamRule(context.var.actor.id, context.req.param("id"));
    return context.json({ revoked: true });
  });
  routes.post("/questions/:id/respond", async (context) => {
    const input = z
      .strictObject({
        response: z.string().trim().min(1).max(6000),
        /*
         * Sent from the open conversation, which runs the answer as its own next turn when that is
         * where it belongs, live and stoppable, rather than waiting on a turn run out of its sight.
         */
        inConversation: z.boolean().optional(),
      })
      .parse(await context.req.json());
    return context.json(
      await service.answerQuestion(
        context.var.actor.id,
        context.req.param("id"),
        input.response,
        { inConversation: input.inConversation ?? false },
      ),
    );
  });
  routes.post("/questions/:id/dismiss", async (context) =>
    context.json(
      await service.dismissQuestion(
        context.var.actor.id,
        context.req.param("id"),
      ),
    ),
  );
  routes.get("/:id/draft", async (context) =>
    context.json(
      await service.getDraft(context.var.actor.id, context.req.param("id")),
    ),
  );
  routes.post("/:id/decision", async (context) => {
    const input = z
      .strictObject({
        decision: z.enum([...APPROVAL_DECISIONS, "once"] as const),
        edited: z
          .strictObject({
            subject: z.string().optional(),
            body: z.string(),
          })
          .optional(),
        revision: z.string().min(1).optional(),
      })
      .parse(await context.req.json());
    const decision = input.decision === "once" ? "allow_once" : input.decision;
    const request = await service.decide(
      context.var.actor.id,
      context.req.param("id"),
      decision,
      // Who is answering, so the server can refuse a person approving their own request.
      context.var.actor,
      input.edited !== undefined || input.revision !== undefined
        ? {
            ...(input.edited !== undefined ? { edited: input.edited } : {}),
            ...(input.revision !== undefined
              ? { revision: input.revision }
              : {}),
          }
        : undefined,
    );
    return context.json({ id: request.id, status: request.status });
  });
  /** Turn off one "Allow for this conversation": the next such call in it asks again. */
  routes.delete("/conversation-grants/:id", async (context) => {
    await service.revokeConversationGrant(
      context.var.actor.id,
      context.req.param("id"),
    );
    return context.json({ revoked: true });
  });
  routes.delete("/rules/:id", async (context) => {
    await service.revoke(context.var.actor.id, context.req.param("id"));
    return context.json({ revoked: true });
  });
  return routes;
}
