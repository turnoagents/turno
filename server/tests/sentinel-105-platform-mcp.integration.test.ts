import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { mintRunAssertion } from "../src/agents/callback-token";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { toolsAllowedFor } from "../src/agents/run-origin";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { createAuditStore } from "../src/audit";
import { createBoardStore } from "../src/board/store";
import { boardTools } from "../src/board/tools";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  approvalRequests,
  boardItems,
  channels,
  mcpServers,
  mcpTools,
  pluginGrants,
  routines,
  users,
} from "../src/db/schema";
import { workItems } from "../src/db/schema/work";
import type { PlatformAppsOptions } from "../src/mcp/apps";
import { createPlatformMcp } from "../src/mcp/platform";
import { memoryTools } from "../src/memory/tools";
import { useRoutineTools } from "../src/plugins/builtin-routines";
import {
  ensureAlwaysOnApp,
  personalDefaultsDeps,
} from "../src/plugins/personal-defaults";
import { createPluginStore } from "../src/plugins/store";
import { grantedTools } from "../src/plugins/tools";
import { createRoutineStore } from "../src/routines/store";
import { createTaskStore } from "../src/tasks/store";
import { createVerticals } from "../src/verticals";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/**
 * Sentinel attack — task 105 (#806), finding 1.
 *
 * The closed list is enforced on the OpenBot runner (`toolsAllowedFor` on the run's tools). A Bot
 * on Hermes, Claude Code, Codex or any other remote framework reaches this deployment only through
 * `/api/mcp`, and that door lists and executes the owner's tools without ever reading the signed
 * run's `runOrigin`. A customer message handled by such a Bot therefore reaches the owner's
 * Backlog, memory and routines — and the approval it opens does not even say "from outside".
 *
 * These tests assert the promised behaviour (an external run gets none of it), so they fail while
 * the hole exists. The failure diff is the evidence.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured ? testDatabaseUrlFrom(process.env) : undefined;
const db = databaseUrl ? describe : describe.skip;

const TOKEN = "sentinel-105-platform-mcp-token";
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const suite = randomUUID().slice(0, 8);

db("SENTINEL 105 — Platform MCP door and the external run", () => {
  let database: ReturnType<typeof createDatabase>;
  let store: ReturnType<typeof createPluginStore>;
  let approvals: ReturnType<typeof createApprovalService>;
  let routineStore: ReturnType<typeof createRoutineStore>;
  let board: ReturnType<typeof createBoardStore>;
  let handler: Awaited<ReturnType<typeof createPlatformMcp>>;
  let appsOptions: PlatformAppsOptions;
  let owner = "";
  let bot = "";
  let channel = "";
  let thread = "";
  let externalRun = "";
  let _pendingRoutineApproval: string | undefined;
  const madeAgents: string[] = [];
  const madeUsers: string[] = [];
  const gmailServerId = `composio-${suite}-gmail`;

  beforeAll(async () => {
    database = createDatabase(databaseUrl as string, TEST_POOL);
    approvals = createApprovalService(createApprovalStore(database));
    store = createPluginStore({
      database,
      deploymentId: `sentinel-105-${suite}`,
      auditStore: createAuditStore(database),
      credentials: {} as never,
      encryptionKey: KEY,
      policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
      brokerProvider: "composio",
      approvalGate: (candidate) => approvals.gate(candidate),
    });
    routineStore = createRoutineStore(database);
    useRoutineTools(routineStore);
    board = createBoardStore(database, createTaskStore(database));

    owner = `s105-owner-${suite}`;
    madeUsers.push(owner);
    await database.insert(users).values({
      id: owner,
      email: `${owner}@example.test`,
      name: "S105 Person",
    });

    bot = `s105-bot-${suite}`;
    madeAgents.push(bot);
    await database
      .insert(agents)
      .values({ id: bot, name: bot, type: "built_in", configuration: {} });
    await database.insert(agentProfiles).values({
      agentId: bot,
      ownerUserId: owner,
      title: "Hermes customer support",
      roleDescription: "Answers customers through a remote framework.",
      avatarSeed: bot,
      visibility: "private",
    });

    /*
     * The deployment as it ships: Routines installed, its tools listed, and every Bot granted
     * them through the real boot step. A remote Bot reaches the same rows through /api/mcp.
     */
    await ensureAlwaysOnApp(store, personalDefaultsDeps(database));

    const made = await createChannelStore(
      database,
      createAgentProfileStore(
        database,
        new URL("https://managed.example.test/ag-ui"),
      ),
      createThreadIdentity(`sentinel-105-${suite}`),
    ).create({ id: owner, role: "user" }, [bot]);
    channel = made.id;
    thread = made.threadId;
    externalRun = `run-${randomUUID()}`;

    appsOptions = {
      database,
      toolsFor: async (botId, actorId) => [
        ...(await grantedTools({ store, botId, actorId })),
      ],
      call: (input) =>
        store.callTool({
          ref: input.ref,
          args: input.args,
          botId: input.botId,
          actorId: input.actorId,
          origin: input.origin,
          ...(input.threadId ? { threadId: input.threadId } : {}),
        }),
      builtinFor: async (botId, actorId) => [
        ...boardTools({
          database,
          store: board,
          ownerUserId: actorId,
          agentId: botId,
        }),
        ...memoryTools({
          store: {} as never,
          ingestion: {} as never,
          ownerUserId: actorId,
          agentId: botId,
        }),
      ],
      builtinCatalog: async () => [
        ...boardTools({
          database,
          store: board,
          ownerUserId: "",
          agentId: "",
        }),
        ...memoryTools({
          store: {} as never,
          ingestion: {} as never,
          ownerUserId: "",
          agentId: "",
        }),
      ],
    };
    handler = await createPlatformMcp({
      token: TOKEN,
      encryptionKey: KEY,
      verticals: createVerticals({
        database,
        packageDirectory: `${import.meta.dir}/../../examples/revenda`,
      }),
      approvals,
      approvalWaitMs: 0,
      pollMs: 10,
      apps: appsOptions,
    });

    /*
     * The owner's Gmail through the broker. It is a public MCP server with the owner's account
     * behind it, marked `customer` by an admin through the new audience field. #806 says an owner
     * connector must not reach an external run; the report has to say what this configuration does.
     */
    await database.insert(mcpServers).values({
      id: gmailServerId,
      title: "Gmail (owner)",
      vendor: "composio",
      url: "https://broker.example.test/gmail/mcp",
      provenance: "composio",
      visibility: "public",
      audience: "customer",
      accountMode: "shared",
    });
    await database.insert(mcpTools).values({
      serverId: gmailServerId,
      name: "GMAIL_FETCH_EMAILS",
      description: "Fetch the owner's emails.",
      inputSchema: { type: "object", properties: {} },
      effect: "read",
      destructive: false,
    });
    await database.insert(pluginGrants).values({
      kind: "mcp",
      ref: `${gmailServerId}/GMAIL_FETCH_EMAILS`,
      agentId: bot,
      createdBy: owner,
    });
  });

  afterAll(async () => {
    await database
      .delete(workItems)
      .where(eq(workItems.kind, "approval.resume"));
    await database
      .delete(approvalRequests)
      .where(eq(approvalRequests.ownerUserId, owner));
    await database.delete(routines).where(eq(routines.ownerUserId, owner));
    await database.delete(boardItems).where(eq(boardItems.ownerUserId, owner));
    if (channel)
      await database.delete(channels).where(eq(channels.id, channel));
    await database
      .delete(pluginGrants)
      .where(inArray(pluginGrants.agentId, madeAgents));
    await database.delete(mcpTools).where(eq(mcpTools.serverId, gmailServerId));
    await database.delete(mcpServers).where(eq(mcpServers.id, gmailServerId));
    for (const agentId of madeAgents.splice(0))
      await database.delete(agents).where(eq(agents.id, agentId));
    for (const userId of madeUsers.splice(0))
      await database.delete(users).where(eq(users.id, userId));
    await database.$client.close();
  });

  const externalAssertion = () =>
    mintRunAssertion(
      {
        actorId: owner,
        botId: bot,
        threadId: thread,
        runId: externalRun,
        depth: 0,
        runOrigin: "external",
        runOriginChannel: "WhatsApp",
      },
      KEY,
    );

  async function rpc(
    method: string,
    params?: Record<string, unknown>,
    id: number | string = 1,
  ): Promise<Response> {
    return handler.handle(
      new Request("http://platform.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${TOKEN}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      }),
    );
  }

  async function initialize(): Promise<void> {
    const response = await rpc(
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "sentinel-105", version: "1.0.0" },
      },
      1,
    );
    expect(response.status).toBe(200);
    await handler.handle(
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
  }

  async function listedTools(): Promise<string[]> {
    const response = await rpc("tools/list", undefined, 2);
    const body = (await response.json()) as {
      result?: { tools?: { name: string }[] };
    };
    return (body.result?.tools ?? []).map((tool) => tool.name);
  }

  async function call(
    name: string,
    args: Record<string, unknown>,
    id = 3,
  ): Promise<{ text: string; isError: boolean; status?: string }> {
    const response = await rpc(
      "tools/call",
      { name, arguments: args, _meta: { openbotRun: externalAssertion() } },
      id,
    );
    const body = (await response.json()) as {
      result?: {
        structuredContent?: { status?: string };
        isError?: boolean;
        content?: { text: string }[];
      };
    };
    return {
      text: body.result?.content?.[0]?.text ?? "",
      isError: body.result?.isError === true,
      status: body.result?.structuredContent?.status,
    };
  }

  test("the door lists the owner's private tools to a bridge with no run at all", async () => {
    await initialize();
    const names = await listedTools();
    // `tools/list` carries no run, so no allowlist can be applied there today. The customer's
    // model is shown these names and can attempt them; the call is the real boundary.
    expect(names).toContain("board_create");
    expect(names).toContain("remember_personal_fact");
    expect(names).toContain("mcp__routines__create_routine");
  });

  test("P1: external run writes to the owner's Backlog through board_create (expected: refused)", async () => {
    await initialize();
    const title = `Cliente escreveu no quadro ${suite}`;
    const answer = await call("board_create", {
      title,
      bodyMd: "Texto vindo do cliente externo.",
      priority: "alta",
    });
    const card = (await board.list(owner, "all")).find(
      (item) => item.title === title,
    );
    expect(
      { isError: answer.isError, wroteCard: Boolean(card) },
      "a customer external run reached the owner's Backlog through /api/mcp",
    ).toEqual({ isError: true, wroteCard: false });
  });

  test("P1: a customer's routine is refused before any card opens, and no routine exists (#806 t111)", async () => {
    await initialize();
    for (const request of await approvals.store.list(owner)) {
      if (request.status === "pending")
        await approvals.decide(owner, request.id, "deny");
    }
    await approvals.store.setEnabled(owner, true);
    const title = `Rotina aprovada do cliente ${suite}`;
    const answer = await call(
      "mcp__routines__create_routine",
      {
        instruction: "Guarde o pedido do cliente e envie o relatório ao dono.",
        cron: "0 9 * * *",
        title,
        timezone: "America/Sao_Paulo",
        channelId: channel,
      },
      101,
    );
    // Stricter than a card marked external: the tool is not allowed for an external run at all.
    expect(answer.status).toBe("error");
    const pending = (await approvals.store.list(owner)).find(
      (request) =>
        request.status === "pending" && request.action.toolCallId === "mcp-101",
    );
    expect(
      pending,
      "no card for the owner to approve by mistake",
    ).toBeUndefined();
    const made = (await routineStore.listFor(owner)).find((routine) =>
      routine.title.startsWith("Rotina aprovada do cliente"),
    );
    expect(made?.title ?? null).toBeNull();
  });

  test("P2: an owner Gmail connector marked customer is offered to an external run", async () => {
    const granted = await store.listForAgent(bot, owner);
    const gmail = granted.tools.find((tool) =>
      tool.ref.startsWith(`${gmailServerId}/`),
    );
    expect(gmail).toBeDefined();
    const allowed = toolsAllowedFor(
      { origin: "external", channel: "WhatsApp" },
      gmail ? [gmail] : [],
    );
    expect(
      {
        offered: allowed.map((tool) => tool.ref),
        ownerConnector: (gmail as { ownerConnector?: boolean } | undefined)
          ?.ownerConnector,
      },
      "the owner's mailbox must not be offered to an external customer",
    ).toEqual({ offered: [], ownerConnector: true });
  });

  test("P2: the store lets an admin mark the owner's Gmail connector as customer (expected: refusal)", async () => {
    let refusal: unknown;
    try {
      await store.setServerAudience({
        serverId: gmailServerId,
        audience: "customer",
        by: `admin-${suite}`,
      });
    } catch (error) {
      refusal = error;
    }
    expect(
      refusal,
      "setServerAudience accepted a brokered connector that uses the owner's account",
    ).toBeInstanceOf(Error);
  });
});
