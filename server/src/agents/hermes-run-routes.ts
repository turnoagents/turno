import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { readRunAssertion } from "./callback-token";
import type { HermesProfileLeaseStore } from "./hermes-profile-leases";
import type { AgentHermesRunStore } from "./hermes-runs";
import type { RunLearning } from "../learning/run-learning";

/**
 * Where the bridge records and reconciles its runs. Internal, never a session surface.
 *
 * The static Bearer identifies the bridge. A registration also carries the signed run assertion, so
 * the person, Bot and conversation in the row are the deployment's own statement and not a field the
 * bridge can invent. Reads and the lost mark need only the Bearer: they act on an OpenBot run id, and
 * the bridge is the only caller.
 */
const registration = z.object({
  run: z.string().min(1),
  hermesRunId: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  sessionGeneration: z.number().int().min(1).optional(),
  lastSeq: z.number().int().optional(),
  status: z.enum([
    "queued",
    "running",
    "waiting",
    "completed",
    "cancelled",
    "lost",
  ]),
  approvalId: z.string().min(1).optional(),
  error: z.string().min(1).max(2_000).optional(),
});

function hashed(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function sameSecret(left: string, right: string): boolean {
  return timingSafeEqual(hashed(left), hashed(right));
}

function bearer(value: string | undefined): string {
  const header = value ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

export function createAgentHermesRunRoutes(
  store: AgentHermesRunStore,
  options: {
    token: string;
    encryptionKey: string;
    /** The per-Bot profile lease. Optional only for deployments without a run journal. */
    leases?: HermesProfileLeaseStore;
    /** What the lease's acquire and release record about the run's memory (learning/run-learning.ts). */
    learning?: Pick<RunLearning, "onAcquired" | "onReleased">;
    /**
     * Writes the Bot's Hermes profile while the lease is held, so a run never reaches a profile that is
     * missing (after a restore, or a Bot made before the profile existed). Its failure releases the lease.
     */
    profiles?: { ensure(botId: string): Promise<void> };
  },
) {
  const routes = new Hono();
  routes.use("*", async (context, next) => {
    if (!sameSecret(bearer(context.req.header("authorization")), options.token))
      return context.json(
        { error: "Unauthorized." },
        { status: 401, headers: { "www-authenticate": "Bearer" } },
      );
    await next();
  });

  routes.post("/", async (context) => {
    const input = registration.parse(await context.req.json());
    const assertion = readRunAssertion(input.run, options.encryptionKey);
    if (!assertion?.threadId)
      return context.json(
        { error: "A valid run context is required." },
        { status: 400 },
      );
    const row = await store.upsert({
      openbotRunId: assertion.runId,
      threadId: assertion.threadId,
      botId: assertion.botId,
      actorId: assertion.actorId,
      ...(input.hermesRunId ? { hermesRunId: input.hermesRunId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.sessionGeneration === undefined
        ? {}
        : { sessionGeneration: input.sessionGeneration }),
      ...(input.lastSeq === undefined ? {} : { lastSeq: input.lastSeq }),
      status: input.status,
      ...(input.approvalId ? { approvalId: input.approvalId } : {}),
      ...(input.error ? { error: input.error } : {}),
    });
    return context.json({ run: row });
  });

  routes.get("/:openbotRunId", async (context) => {
    const row = await store.get(context.req.param("openbotRunId"));
    return row ? context.json({ run: row }) : context.json({}, 404);
  });

  routes.get("/", async (context) => {
    const botId = context.req.query("botId")?.trim();
    if (!botId) return context.json({ error: "Name a Bot." }, 400);
    return context.json({ runs: await store.listActive(botId) });
  });

  /*
   * The profile lease. The Bot is read from the run's signed assertion, never from the body, so the
   * bridge cannot take another Bot's lease by naming it. Renew and release accept an assertion past
   * its expiry: the signature still proves the run, and a long run must be able to keep its lease.
   */
  const leaseRoutes = options.leases;
  const leaseRun = z.object({
    run: z.string().min(1),
    messageId: z.string().min(1).max(200).optional(),
    waitingForApproval: z.boolean().optional(),
  });
  routes.post("/leases/acquire", async (context) => {
    if (!leaseRoutes) return context.json({ error: "Not configured." }, 404);
    const input = leaseRun.parse(await context.req.json());
    const assertion = readRunAssertion(input.run, options.encryptionKey);
    if (!assertion?.threadId || !assertion.botId)
      return context.json(
        { error: "A valid run context is required." },
        { status: 400 },
      );
    const result = await leaseRoutes.acquire({
      botId: assertion.botId,
      runId: assertion.runId,
      threadId: assertion.threadId,
      ...(input.messageId ? { messageId: input.messageId } : {}),
    });
    if (!result.ok) {
      // A run parked on an approval is a reason, not a wait: the caller names that conversation.
      const parked = result.waitingForApproval;
      return context.json(
        parked
          ? {
              error:
                "The agent is waiting for an approval in another conversation.",
              code: "waiting_for_approval",
              threadId: result.holderThreadId,
            }
          : {
              error: "The agent is working on another run. Try again shortly.",
              code: "profile_busy",
            },
        { status: 409, headers: { "retry-after": "1" } },
      );
    }
    try {
      await options.profiles?.ensure(assertion.botId);
    } catch (error) {
      await leaseRoutes.release({
        botId: assertion.botId,
        runId: assertion.runId,
      });
      console.error(
        JSON.stringify({
          type: "hermes-profile-ensure-failed",
          botId: assertion.botId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return context.json(
        {
          error: "The Bot's Hermes profile could not be prepared.",
          code: "profile_unavailable",
        },
        { status: 503 },
      );
    }
    await options.learning?.onAcquired({
      botId: assertion.botId,
      runId: assertion.runId,
    });
    return context.json({ expiresAt: result.expiresAt });
  });

  routes.post("/leases/renew", async (context) => {
    if (!leaseRoutes) return context.json({ error: "Not configured." }, 404);
    const input = leaseRun.parse(await context.req.json());
    const assertion = readRunAssertion(
      input.run,
      options.encryptionKey,
      Date.now(),
      {
        ignoreExpiry: true,
      },
    );
    if (!assertion?.botId)
      return context.json({ error: "A valid run context is required." }, 400);
    const renewed = await leaseRoutes.renew({
      botId: assertion.botId,
      runId: assertion.runId,
      ...(input.waitingForApproval === undefined
        ? {}
        : { waitingForApproval: input.waitingForApproval }),
    });
    return renewed
      ? context.json({ renewed: true })
      : context.json({ error: "The lease is gone.", code: "lease_lost" }, 409);
  });

  routes.post("/leases/release", async (context) => {
    if (!leaseRoutes) return context.json({ error: "Not configured." }, 404);
    const input = leaseRun.parse(await context.req.json());
    const assertion = readRunAssertion(
      input.run,
      options.encryptionKey,
      Date.now(),
      {
        ignoreExpiry: true,
      },
    );
    if (!assertion?.botId)
      return context.json({ error: "A valid run context is required." }, 400);
    // Before the lease goes: what the run changed is recorded while nothing else can write the profile.
    await options.learning?.onReleased({
      botId: assertion.botId,
      runId: assertion.runId,
    });
    const released = await leaseRoutes.release({
      botId: assertion.botId,
      runId: assertion.runId,
    });
    return context.json({ released });
  });

  routes.post("/:openbotRunId/lost", async (context) => {
    const input = z
      .object({ reason: z.string().min(1).max(2_000) })
      .parse(await context.req.json());
    const row = await store.markLost(
      context.req.param("openbotRunId"),
      input.reason,
    );
    return row ? context.json({ run: row }) : context.json({}, 404);
  });

  return routes;
}
