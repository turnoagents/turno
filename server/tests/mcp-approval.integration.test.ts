import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { mintRunAssertion } from "../src/agents/callback-token";
import { createAgentHermesRunStore } from "../src/agents/hermes-runs";
import { resumeMcpApproval } from "../src/approvals/mcp-resume";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  auditEvents,
  users,
  verticalFollowups,
  workItems,
} from "../src/db/schema";
import { createPlatformMcp } from "../src/mcp/platform";
import { createVerticals } from "../src/verticals";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/**
 * The Platform MCP server against real PostgreSQL: a parked `register_followup`, a decision from
 * the inbox, the one row it writes, and the trail that names the decider.
 *
 * The bridge is represented by its static Bearer and by the signed run assertion in
 * `params._meta.openbotRun`. Nothing here invokes a model.
 */
const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured ? testDatabaseUrlFrom(process.env) : undefined;
const db = databaseUrl ? describe : describe.skip;

const TOKEN = "openbot-platform-mcp-test-token";
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const BOT = "revenda-followup";

db("Platform MCP server", () => {
  let database: ReturnType<typeof createDatabase>;
  let service: ReturnType<typeof createApprovalService>;
  let verticals: ReturnType<typeof createVerticals>;
  let handler: Awaited<ReturnType<typeof createPlatformMcp>>;
  let impatient: Awaited<ReturnType<typeof createPlatformMcp>>;
  let inbox: Hono<{ Variables: AppVariables }>;
  let owner = "";

  beforeAll(async () => {
    database = createDatabase(databaseUrl as string, TEST_POOL);
    service = createApprovalService(createApprovalStore(database));
    verticals = createVerticals({
      database,
      packageDirectory: resolve(import.meta.dir, "../../examples/revenda"),
    });
    handler = await createPlatformMcp({
      token: TOKEN,
      encryptionKey: KEY,
      verticals,
      approvals: service,
      approvalWaitMs: 5_000,
      pollMs: 20,
    });
    // Ends its wait at once, so the test can hold a pending approval with no parked call.
    impatient = await createPlatformMcp({
      token: TOKEN,
      encryptionKey: KEY,
      verticals,
      approvals: service,
      approvalWaitMs: 0,
      pollMs: 20,
    });
    owner = `mcp-${randomUUID()}`;
    await database
      .insert(users)
      .values({ id: owner, email: `${owner}@example.test` });
    inbox = new Hono<{ Variables: AppVariables }>();
    inbox.use("*", async (context, next) => {
      context.set("actor", {
        id: owner,
        email: `${owner}@example.test`,
        role: "user",
      });
      await next();
    });
    inbox.route(
      "/api/approvals",
      createApprovalRoutes(service, async (_context, next) => {
        await next();
      }),
    );
  });

  async function decideViaInbox(
    id: string,
    decision: "allow_once" | "deny",
  ): Promise<void> {
    const response = await inbox.fetch(
      new Request(`http://inbox.test/api/approvals/${id}/decision`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision }),
      }),
    );
    expect(response.status).toBe(200);
  }

  afterAll(async () => {
    const approvals = await service.store.list(owner);
    if (approvals.length)
      await database.delete(workItems).where(
        and(
          eq(workItems.kind, "approval.resume"),
          inArray(
            workItems.key,
            approvals.map((request) => request.id),
          ),
        ),
      );
    await database
      .delete(verticalFollowups)
      .where(eq(verticalFollowups.approvedBy, owner));
    await database.delete(users).where(eq(users.id, owner));
    await database.$client.close();
  });

  function assertion(threadId: string, runId: string): string {
    return mintRunAssertion(
      { actorId: owner, botId: BOT, threadId, runId, depth: 0 },
      KEY,
    );
  }

  async function rpcOn(
    target: Awaited<ReturnType<typeof createPlatformMcp>>,
    method: string,
    params?: Record<string, unknown>,
    id: number | string = 1,
    token = TOKEN,
  ): Promise<Response> {
    return target.handle(
      new Request("http://platform.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      }),
    );
  }

  async function rpc(
    method: string,
    params?: Record<string, unknown>,
    id: number | string = 1,
    token = TOKEN,
  ): Promise<Response> {
    return rpcOn(handler, method, params, id, token);
  }

  async function initialize(): Promise<void> {
    const response = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "mcp-approval-test", version: "1.0.0" },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result?: { serverInfo?: { name?: string } };
    };
    expect(body.result?.serverInfo?.name).toBe("openbot-platform");
    const initialized = await handler.handle(
      new Request("http://platform.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${TOKEN}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
      }),
    );
    expect([200, 202].includes(initialized.status)).toBe(true);
  }

  async function pendingFor(runId: string) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const [request] = (await service.store.list(owner)).filter(
        (row) => row.action.runId === runId && row.status === "pending",
      );
      if (request) return request;
      await Bun.sleep(20);
    }
    throw new Error("the approval did not open in time");
  }

  async function followupCount(
    leadId: string,
    threadId?: string,
  ): Promise<number> {
    const rows = await database
      .select()
      .from(verticalFollowups)
      .where(
        and(
          eq(verticalFollowups.verticalId, "revenda"),
          eq(verticalFollowups.leadId, leadId),
          ...(threadId ? [eq(verticalFollowups.threadId, threadId)] : []),
        ),
      );
    return rows.length;
  }

  test("a call without the bridge token is refused before any approval is opened", async () => {
    await initialize();
    const response = await handler.handle(
      new Request("http://platform.test/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
        }),
      }),
    );
    expect(response.status).toBe(401);
    expect(await service.store.list(owner)).toHaveLength(0);
  });

  test("a read tool runs through MCP without opening an approval", async () => {
    await initialize();
    const threadId = `t-${randomUUID()}`;
    const runId = `r-${randomUUID()}`;
    const response = await rpc(
      "tools/call",
      {
        name: "list_inactive_leads",
        arguments: {},
        _meta: { openbotRun: assertion(threadId, runId) },
      },
      4,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result?: {
        structuredContent?: { status?: string };
        content?: { text?: string }[];
      };
    };
    expect(body.result?.structuredContent?.status).toBe("approved");
    expect(body.result?.content?.[0]?.text).toContain("L-001");
    expect(await service.store.list(owner)).toHaveLength(0);
  });

  test("a valid bridge token without a signed run context opens no approval", async () => {
    await initialize();
    const listed = await rpc("tools/list", {}, 2);
    const catalog = (await listed.json()) as {
      result?: { tools?: { name?: string }[] };
    };
    expect(catalog.result?.tools?.map((tool) => tool.name)).toContain(
      "register_followup",
    );

    const response = await rpc(
      "tools/call",
      {
        name: "register_followup",
        arguments: { leadId: "L-001", message: "Sem contexto." },
      },
      2,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result?: { isError?: boolean; content?: { text?: string }[] };
    };
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toContain("run context");

    const forged = await rpc(
      "tools/call",
      {
        name: "register_followup",
        arguments: { leadId: "L-001", message: "Token forjado." },
        _meta: { openbotRun: "not-a-signed-run" },
      },
      3,
    );
    const forgedBody = (await forged.json()) as {
      result?: { isError?: boolean; content?: { text?: string }[] };
    };
    expect(forgedBody.result?.isError).toBe(true);
    expect(forgedBody.result?.content?.[0]?.text).toContain("run context");
    expect(await service.store.list(owner)).toHaveLength(0);
  });

  test("register_followup waits, approval writes exactly one row with the decider, and a retry replays", async () => {
    await initialize();
    const threadId = `t-${randomUUID()}`;
    const runId = `r-${randomUUID()}`;
    const call = rpc(
      "tools/call",
      {
        name: "register_followup",
        arguments: { leadId: "L-001", message: "Retomar o contato." },
        _meta: { openbotRun: assertion(threadId, runId) },
      },
      7,
    );
    const request = await pendingFor(runId);
    expect(request.action).toMatchObject({
      actorId: owner,
      botId: BOT,
      toolRef: "revenda/register_followup",
      effect: "send",
      origin: "mcp",
      requiresApproval: true,
    });
    expect(await followupCount("L-001", threadId)).toBe(0);

    await decideViaInbox(request.id, "allow_once");
    const response = await call;
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result?: {
        structuredContent?: { status?: string; approvalId?: string };
        content?: { text?: string }[];
        isError?: boolean;
      };
    };
    expect(body.result?.structuredContent?.status).toBe("approved");
    expect(body.result?.structuredContent?.approvalId).toBe(request.id);
    expect(body.result?.content?.[0]?.text).toContain(
      "Follow-up recorded as approved for sending",
    );
    expect(await followupCount("L-001", threadId)).toBe(1);

    const [row] = await database
      .select()
      .from(verticalFollowups)
      .where(
        and(
          eq(verticalFollowups.leadId, "L-001"),
          eq(verticalFollowups.threadId, threadId),
        ),
      );
    expect(row?.approvedBy).toBe(owner);
    expect(row?.threadId).toBe(threadId);
    expect(row?.runId).toBe(runId);
    expect(row?.toolCallId).toBe("mcp-7");

    const trail = await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "approval.person_decided"),
          eq(auditEvents.targetId, request.id),
        ),
      );
    expect(trail).toHaveLength(1);
    expect(trail[0]?.payload).toMatchObject({
      decidedBy: "person",
      decision: "allow_once",
      tool: "revenda/register_followup",
    });
    expect(trail[0]?.actorUserId).toBe(owner);

    // The sweep is offered, but only after the parked call's own wait: a live call consumes first,
    // and a call that died still gets the approved action carried out once.
    const queued = await database
      .select()
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          eq(workItems.key, request.id),
        ),
      );
    expect(queued).toHaveLength(1);
    expect((queued[0]?.runAt.getTime() ?? 0) - Date.now()).toBeGreaterThan(
      50_000,
    );

    // The same JSON-RPC request again is the same action: the saved result is replayed, not written.
    const second = await rpc(
      "tools/call",
      {
        name: "register_followup",
        arguments: { leadId: "L-001", message: "Retomar o contato." },
        _meta: { openbotRun: assertion(threadId, runId) },
      },
      7,
    );
    expect(second.status).toBe(200);
    const again = (await second.json()) as {
      result?: {
        structuredContent?: { status?: string };
        content?: { text?: string }[];
      };
    };
    expect(again.result?.structuredContent?.status).toBe("approved");
    expect(again.result?.content?.[0]?.text).toContain(
      "Follow-up recorded as approved for sending",
    );
    expect(await followupCount("L-001", threadId)).toBe(1);
  });

  test("an approval whose parked call is gone executes once through the fallback", async () => {
    const threadId = `t-${randomUUID()}`;
    const runId = `r-${randomUUID()}`;
    const runJournal = createAgentHermesRunStore(databaseUrl as string);
    await runJournal.upsert({
      openbotRunId: runId,
      threadId,
      botId: BOT,
      actorId: owner,
      hermesRunId: "hermes-orphan",
      sessionId: threadId,
      status: "running",
    });
    const call = await rpcOn(
      impatient,
      "tools/call",
      {
        name: "register_followup",
        arguments: { leadId: "L-004", message: "Depois da ponte." },
        _meta: { openbotRun: assertion(threadId, runId) },
      },
      11,
    );
    const body = (await call.json()) as {
      result?: { structuredContent?: { status?: string; approvalId?: string } };
    };
    expect(body.result?.structuredContent?.status).toBe("approval_pending");
    const approvalId = body.result?.structuredContent?.approvalId;
    expect(approvalId).toBeTruthy();
    expect(await followupCount("L-004", threadId)).toBe(0);

    // The server is declared restarted and the bridge is gone: the run is lost, the approval is not.
    await runJournal.markLost(
      runId,
      "The OpenBot server restarted while this run was active.",
    );
    expect((await runJournal.get(runId))?.status).toBe("lost");
    expect((await service.store.get(owner, approvalId as string)).status).toBe(
      "pending",
    );

    await decideViaInbox(approvalId as string, "allow_once");
    await resumeMcpApproval(
      service,
      owner,
      approvalId as string,
      async (action) => {
        const result = await verticals.executeApproval({
          ref: action.toolRef,
          args: (action.args ?? {}) as Record<string, unknown>,
          botId: action.botId,
          actorId: action.actorId,
          approvalGate: service.gate,
          decidedBy: action.actorId,
        });
        if (!result)
          throw new Error("That action is no longer available for approval.");
        if (result.isError) throw new Error(result.text);
        return result.text;
      },
    );
    expect(await followupCount("L-004", threadId)).toBe(1);

    const [row] = await database
      .select()
      .from(verticalFollowups)
      .where(
        and(
          eq(verticalFollowups.leadId, "L-004"),
          eq(verticalFollowups.threadId, threadId),
        ),
      );
    expect(row?.approvedBy).toBe(owner);
    const trail = await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "approval.person_decided"),
          eq(auditEvents.targetId, approvalId as string),
        ),
      );
    expect(trail).toHaveLength(1);
    expect(trail[0]?.payload).toMatchObject({
      decidedBy: "person",
      decision: "allow_once",
    });

    // Running the fallback again and answering the inbox again both replay/refuse, never write.
    await resumeMcpApproval(service, owner, approvalId as string, async () => {
      throw new Error("must not execute twice");
    });
    const repeated = await inbox.fetch(
      new Request(`http://inbox.test/api/approvals/${approvalId}/decision`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "allow_once" }),
      }),
    );
    expect(repeated.status).toBe(400);
    expect(await followupCount("L-004", threadId)).toBe(1);
  });

  test("denying writes no follow-up and answers the run with denied", async () => {
    await initialize();
    const threadId = `t-${randomUUID()}`;
    const runId = `r-${randomUUID()}`;
    const call = rpc(
      "tools/call",
      {
        name: "register_followup",
        arguments: { leadId: "L-002", message: "Não registrar." },
        _meta: { openbotRun: assertion(threadId, runId) },
      },
      8,
    );
    const request = await pendingFor(runId);
    await decideViaInbox(request.id, "deny");
    const response = await call;
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result?: { structuredContent?: { status?: string }; isError?: boolean };
    };
    expect(body.result?.structuredContent?.status).toBe("denied");
    expect(body.result?.isError).toBe(true);
    expect(await followupCount("L-002", threadId)).toBe(0);
  });
});
