/**
 * `POST /api/learning/review-now`: review one conversation now (`#781`).
 *
 * The menu's Review this now and a `/refine [focus]` message both ask this. The screen is the
 * app's; this file owns the route, the body, the answers and who may ask.
 */
import { refineFocus } from "@openbot/shared/learning";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import type { AppVariables } from "../auth/guards";
import type { ChannelStore } from "../channels/routes";
import { createEmailRateLimiter } from "../email/rate-limit";
import type { ManualReviewReport } from "./manual-review";

const body = z
  .object({
    channelId: z.string().trim().min(1).max(200),
    focus: z.string().trim().max(500).optional(),
    /** A `/refine [focus]` message, so the same route parses the command it names. */
    text: z.string().max(4_000).optional(),
  })
  .strict();

export const MANUAL_REVIEW_MAX_PER_HOUR = 10;
export const MANUAL_REVIEW_WINDOW_MS = 60 * 60_000;

export type ManualReviewRouteDeps = {
  store: Pick<ChannelStore, "get">;
  review: (input: {
    actor: { id: string; email: string };
    channel: { id: string; threadId: string; agentIds: string[] };
    focus?: string;
  }) => Promise<ManualReviewReport>;
  rateLimit?: {
    maxPerHour?: number;
    windowMs?: number;
    now?: () => number;
  };
};

/** A JSON write from this same origin, the rule the other learning writes use. */
function sameOriginJson(context: Context<{ Variables: AppVariables }>) {
  const type = context.req.header("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) return false;
  const origin = context.req.header("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(context.req.url).host;
  } catch {
    return false;
  }
}

function failure(
  report: Extract<ManualReviewReport, { state: "skipped" | "failed" }>,
) {
  if (report.state === "failed")
    return { status: 502 as const, body: { error: report.note } };
  if (report.reason === "learning-off")
    return {
      status: 409 as const,
      body: {
        error: report.note,
        reason: "learning-off" as const,
      },
    };
  if (report.reason === "no-model")
    return {
      status: 409 as const,
      body: { error: report.note, reason: "no-model" as const },
    };
  return {
    status: 422 as const,
    body: { error: report.note, reason: "no-evidence" as const },
  };
}

function wantsPortuguese(
  context: Context<{ Variables: AppVariables }>,
): boolean {
  const header = (context.req.header("accept-language") ?? "").toLowerCase();
  return /^pt\b/.test(header);
}

export function createManualReviewRoutes(
  deps: ManualReviewRouteDeps,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const limiter = createEmailRateLimiter({
    max: deps.rateLimit?.maxPerHour ?? MANUAL_REVIEW_MAX_PER_HOUR,
    windowMs: deps.rateLimit?.windowMs ?? MANUAL_REVIEW_WINDOW_MS,
    now: deps.rateLimit?.now,
  });
  const inFlight = new Set<string>();

  routes.post("/review-now", requireUser, async (context) => {
    if (!sameOriginJson(context))
      return context.json(
        { error: "Use a same-origin JSON request to review a conversation." },
        403,
      );
    const parsed = body.safeParse(
      await context.req.json().catch(() => undefined),
    );
    if (!parsed.success)
      return context.json({ error: "Name the conversation to review." }, 400);
    const command =
      parsed.data.text === undefined ? null : refineFocus(parsed.data.text);
    if (parsed.data.text !== undefined && command === null)
      return context.json(
        { error: "A refine message must start with /refine." },
        400,
      );
    const focus = parsed.data.focus ?? command ?? undefined;
    const actor = context.var.actor;
    const channel = await deps.store.get(actor, parsed.data.channelId);
    // Another person's conversation is not found, never "forbidden": the id would tell them it exists.
    if (!channel)
      return context.json({ error: "Conversation not found." }, 404);
    const pt = wantsPortuguese(context);
    if (inFlight.has(actor.id))
      return context.json(
        {
          error: pt
            ? "Já existe uma revisão em andamento para você. Aguarde terminar."
            : "A review is already running for you. Wait for it to finish.",
        },
        429,
        { "Retry-After": "10" },
      );
    const decision = limiter.check(actor.id);
    if (!decision.allowed)
      return context.json(
        {
          error: pt
            ? "Você atingiu o limite de revisões por hora. Tente novamente mais tarde."
            : "You've reached the hourly review limit. Try again later.",
          retryAfterSeconds: decision.retryAfterSeconds,
        },
        429,
        { "Retry-After": String(decision.retryAfterSeconds) },
      );
    inFlight.add(actor.id);
    limiter.record(actor.id);
    let report: ManualReviewReport;
    try {
      report = await deps.review({
        actor: { id: actor.id, email: actor.email },
        channel: {
          id: channel.id,
          threadId: channel.threadId,
          agentIds: channel.agentIds,
        },
        ...(focus ? { focus } : {}),
      });
    } finally {
      inFlight.delete(actor.id);
    }
    if (report.state === "skipped" || report.state === "failed") {
      const answer = failure(report);
      return context.json(answer.body, answer.status);
    }
    return context.json({
      review: {
        state: report.state,
        focus: report.focus,
        proposals: report.proposals,
        note: report.note,
        evidence: report.evidence,
      },
    });
  });
  return routes;
}
