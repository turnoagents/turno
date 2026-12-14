import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { withApprovalContext } from "@openbot/toolkit/continuation";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq } from "drizzle-orm";
import { createAgentHermesRunStore } from "../src/agents/hermes-runs";
import { resumeMcpApproval } from "../src/approvals/mcp-resume";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { createDatabase } from "../src/db/client";
import {
  auditEvents,
  users,
  verticalFollowups,
  workItems,
} from "../src/db/schema";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { createVerticals } from "../src/verticals";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/**
 * One scenario, three deaths' worth of state:
 *
 * - a conversation already in `local_thread_run` with text and a tool result;
 * - a Hermes run row left `running` by the process that died;
 * - a Platform MCP approval still `pending`.
 *
 * The restarted server reads the conversation, marks the run lost, and a fresh approval service
 * carries out the decision once. No tool is executed twice and the audit keeps one decision.
 */
const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured ? testDatabaseUrlFrom(process.env) : undefined;
const db = databaseUrl ? describe : describe.skip;

const BOT = "revenda-followup";
const OWNER = "person-m4-restart";

db("M4 restart with a pending approval", () => {
  let database: ReturnType<typeof createDatabase>;
  let before: ReturnType<typeof createApprovalService>;
  let after: ReturnType<typeof createApprovalService>;
  let verticals: ReturnType<typeof createVerticals>;
  let intelligence: LocalIntelligence;
  let restarted: LocalIntelligence;
  let runs: ReturnType<typeof createAgentHermesRunStore>;
  const threadId = `t-${randomUUID()}`;
  const runId = `r-${randomUUID()}`;
  let approvalId = "";

  beforeAll(async () => {
    database = createDatabase(databaseUrl as string, TEST_POOL);
    await database
      .insert(users)
      .values({ id: OWNER, email: `${OWNER}@example.test` })
      .onConflictDoNothing();
    before = createApprovalService(createApprovalStore(database));
    const packageDirectory = resolve(import.meta.dir, "../../examples/revenda");
    verticals = createVerticals({ database, packageDirectory });
    intelligence = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    await intelligence.saveRun({
      runId,
      threadId,
      agentId: BOT,
      parentRunId: null,
      createdAt: Date.now(),
      status: "done",
      userId: OWNER,
      events: [
        { type: "RUN_STARTED", threadId, runId },
        {
          type: "TOOL_CALL_START",
          toolCallId: "call-1",
          toolCallName: "list_inactive_leads",
        },
        {
          type: "TOOL_CALL_RESULT",
          messageId: "tool-result-1",
          toolCallId: "call-1",
          content: '{"count":1}',
          role: "tool",
        },
        { type: "RUN_FINISHED", threadId, runId },
      ],
      messages: [
        { id: "u-1", role: "user", content: "Quem está sem contato?" },
        { id: "a-1", role: "assistant", content: "A Ana Ribeiro." },
        { id: "t-1", role: "tool", content: '{"count":1}' },
      ],
    });

    const args = { leadId: "L-001", message: "Retomar depois do restart." };
    const continuation = {
      runId,
      threadId,
      toolCallId: "mcp-restart",
      toolName: "register_followup",
      args,
      messages: [{ id: "u-1", role: "user" as const, content: "Oi" }],
      state: {},
      context: [],
      forwardedProps: {},
    };
    const tool = verticals
      .toolsFor({
        botId: BOT,
        actorId: OWNER,
        approvalGate: before.gate,
        decidedBy: () => undefined,
      })
      .find((candidate) => candidate.name === "register_followup");
    if (!tool) throw new Error("the revenda tool is missing");
    await withApprovalContext(continuation, async () => {
      try {
        await tool.execute(args);
      } catch (error) {
        if (!(error instanceof HeadlessToolSuspension)) throw error;
        approvalId = error.waiting.approvalId as string;
      }
    });
    expect(approvalId).toBeTruthy();

    runs = createAgentHermesRunStore(databaseUrl as string);
    await runs.upsert({
      openbotRunId: runId,
      threadId,
      botId: BOT,
      actorId: OWNER,
      hermesRunId: "hermes-restart",
      sessionId: threadId,
      status: "running",
    });

    // The process is gone: a new local store, a new run journal view, a new approval service.
    restarted = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    await restarted.ready();
    await runs.markRunningLost();
    after = createApprovalService(createApprovalStore(database));
  });

  afterAll(async () => {
    if (approvalId)
      await database
        .delete(workItems)
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            eq(workItems.key, approvalId),
          ),
        );
    await database
      .delete(verticalFollowups)
      .where(eq(verticalFollowups.approvedBy, OWNER));
    await database.delete(users).where(eq(users.id, OWNER));
    await intelligence.close();
    await restarted.close();
    await runs.close();
    await database.$client.close();
  });

  test("history survives, the run is lost, and the pending decision executes once", async () => {
    const history = await restarted.getThreadMessages({
      threadId,
      userId: OWNER,
    });
    expect(history.messages.map((message) => message.content)).toEqual([
      "Quem está sem contato?",
      "A Ana Ribeiro.",
      '{"count":1}',
    ]);
    expect((await runs.get(runId))?.status).toBe("lost");
    expect((await after.store.get(OWNER, approvalId)).status).toBe("pending");

    await after.decide(OWNER, approvalId, "allow_once");
    const execute = async (action: {
      toolRef: string;
      args: unknown;
      botId: string;
      actorId: string;
    }) => {
      const result = await verticals.executeApproval({
        ref: action.toolRef,
        args: (action.args ?? {}) as Record<string, unknown>,
        botId: action.botId,
        actorId: action.actorId,
        approvalGate: after.gate,
        decidedBy: action.actorId,
      });
      if (!result)
        throw new Error("That action is no longer available for approval.");
      if (result.isError) throw new Error(result.text);
      return result.text;
    };
    await resumeMcpApproval(after, OWNER, approvalId, execute);

    const rows = await database
      .select()
      .from(verticalFollowups)
      .where(
        and(
          eq(verticalFollowups.leadId, "L-001"),
          eq(verticalFollowups.threadId, threadId),
        ),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.approvedBy).toBe(OWNER);

    const trail = await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "approval.person_decided"),
          eq(auditEvents.targetId, approvalId),
        ),
      );
    expect(trail).toHaveLength(1);
    expect(trail[0]?.payload).toMatchObject({
      decidedBy: "person",
      decision: "allow_once",
    });

    await resumeMcpApproval(after, OWNER, approvalId, async () => {
      throw new Error("must not execute twice");
    });
    expect(
      await database
        .select()
        .from(verticalFollowups)
        .where(eq(verticalFollowups.threadId, threadId)),
    ).toHaveLength(1);
  });
});
