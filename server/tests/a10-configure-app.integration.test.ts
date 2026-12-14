import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { configureGuidance } from "@openbot/shared/bot-prompt";
import { and, eq, inArray } from "drizzle-orm";
import { mintRunAssertion } from "../src/agents/callback-token";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { resumeMcpApproval } from "../src/approvals/mcp-resume";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalCandidate,
  currentApprovalContext,
  parseApprovalContinuation,
} from "../src/approvals/types";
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
import {
  configureToolsOffered,
  type PlatformAppsOptions,
} from "../src/mcp/apps";
import { createPlatformMcp } from "../src/mcp/platform";
import { memoryTools } from "../src/memory/tools";
import { useRoutineTools } from "../src/plugins/builtin-routines";
import {
  CATALOGUE,
  catalogueEntry,
  classifyTool,
} from "../src/plugins/catalogue";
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
 * A10: a Bot configures the app with the tools it already has.
 *
 * WHAT THIS PROVES, and why it is not a unit test of an adapter. The bug was never that the tools
 * were missing from the code: `create_routine` has been in `builtin-routines.ts` since Routines
 * existed, and the Backlog tools landed with A6. It was that a Bot on another framework reaches this
 * deployment ONLY through `/api/mcp`, and that door offered `render_ui`, the verticals and knowledge.
 * So the same Bot answered "I can't do that from here" for the routine the person had just asked for.
 *
 * The test drives the Platform MCP the way the Hermes bridge does — a static Bearer and a signed run
 * assertion — and then reads the result from the store the screen's route reads. A routine made
 * through the MCP door is a routine the person sees on `/routines`.
 *
 * The model is nowhere in this test: what a model decides is its own business, and a tool is equally
 * absent or present to a real one. The arrow proven here is tool -> approval -> store -> screen.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured ? testDatabaseUrlFrom(process.env) : undefined;
const db = databaseUrl ? describe : describe.skip;

const TOKEN = "a10-platform-mcp-token";
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const suite = randomUUID().slice(0, 8);

db("a Bot configuring the app through the Platform MCP", () => {
  let database: ReturnType<typeof createDatabase>;
  let store: ReturnType<typeof createPluginStore>;
  let approvals: ReturnType<typeof createApprovalService>;
  let routineStore: ReturnType<typeof createRoutineStore>;
  let board: ReturnType<typeof createBoardStore>;
  let channels$: ReturnType<typeof createChannelStore>;
  let handler: Awaited<ReturnType<typeof createPlatformMcp>>;
  let appsOptions: PlatformAppsOptions;
  let owner = "";
  let bot = "";
  let channel = "";
  let thread = "";
  let forceTaskApproval = false;
  let gateProbe:
    | Array<{
        candidate: ApprovalCandidate;
        context: ReturnType<typeof currentApprovalContext>;
      }>
    | undefined;
  const madeUsers: string[] = [];
  const madeAgents: string[] = [];

  beforeAll(async () => {
    database = createDatabase(databaseUrl as string, TEST_POOL);
    const approvalStore = createApprovalStore(database);
    const taskRule = approvalStore.asksEveryChange;
    approvalStore.asksEveryChange = (actor, threadId) =>
      forceTaskApproval ? Promise.resolve(true) : taskRule(actor, threadId);
    approvals = createApprovalService(approvalStore, undefined, undefined, {
      review: async () =>
        JSON.stringify({
          verdict: "ok",
          safety: "none",
          reason: "Allowed in test.",
        }),
    });
    store = createPluginStore({
      database,
      deploymentId: `a10-${suite}`,
      auditStore: createAuditStore(database),
      credentials: {} as never,
      encryptionKey: KEY,
      policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
      brokerProvider: "composio",
      approvalGate: async (candidate) => {
        if (gateProbe) {
          gateProbe.push({ candidate, context: currentApprovalContext() });
          throw new Error("guard stopped before write");
        }
        return approvals.gate(candidate);
      },
    });
    routineStore = createRoutineStore(database);
    useRoutineTools(routineStore);
    board = createBoardStore(database, createTaskStore(database));
    channels$ = createChannelStore(
      database,
      createAgentProfileStore(
        database,
        new URL("https://managed.example.test/ag-ui"),
      ),
      createThreadIdentity(`a10-${suite}`),
    );

    owner = `a10-owner-${suite}`;
    madeUsers.push(owner);
    await database.insert(users).values({
      id: owner,
      email: `${owner}@example.test`,
      name: "A10 Person",
    });

    bot = `a10-bot-${suite}`;
    madeAgents.push(bot);
    await database
      .insert(agents)
      .values({ id: bot, name: bot, type: "built_in", configuration: {} });
    await database.insert(agentProfiles).values({
      agentId: bot,
      ownerUserId: owner,
      title: "Tester",
      roleDescription: "Tests A10.",
      avatarSeed: bot,
      visibility: "private",
    });

    /*
     * The deployment as it ships: Routines is added, its tools are listed, and every Bot is granted
     * them. This is the real boot step, not a hand-written grant, because what must be shown is that
     * a stock installation reaches the tool through the MCP door.
     */
    // Built-in apps a person adds themselves (e-mail with an app password, #126) are installed too,
    // so their write tools are listed and must reach the approval gate below.
    await store.addServer({ key: "email-app-password", by: owner });
    await ensureAlwaysOnApp(store, personalDefaultsDeps(database));
    await store.grantTools(
      "email-app-password",
      [
        "email-app-password/email_send",
        "email-app-password/email_search",
        "email-app-password/email_read",
      ],
      bot,
      owner,
    );

    const made = await channels$.create({ id: owner, role: "user" }, [bot]);
    channel = made.id;
    thread = made.threadId;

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
      builtinFor: async (botId, actorId) =>
        boardTools({
          database,
          store: board,
          ownerUserId: actorId,
          agentId: botId,
        }),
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
  });

  afterAll(async () => {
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
    for (const agentId of madeAgents.splice(0))
      await database.delete(agents).where(eq(agents.id, agentId));
    for (const userId of madeUsers.splice(0))
      await database.delete(users).where(eq(users.id, userId));
    await database.$client.close();
  });

  const signed = () =>
    mintRunAssertion(
      {
        actorId: owner,
        botId: bot,
        threadId: thread,
        runId: `run-${randomUUID()}`,
        depth: 0,
      },
      KEY,
    );

  const request = (body: unknown) =>
    handler.handle(
      new Request("http://platform.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${TOKEN}`,
        },
        body: JSON.stringify(body),
      }),
    );

  async function rpc(
    method: string,
    params: Record<string, unknown> | undefined,
    id: number,
  ) {
    return request({ jsonrpc: "2.0", id, method, params });
  }

  async function initialize() {
    const response = await rpc(
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "a10", version: "1.0.0" },
      },
      1,
    );
    expect(response.status).toBe(200);
    await request({ jsonrpc: "2.0", method: "notifications/initialized" });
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
  ): Promise<{ text: string; isError: boolean }> {
    const response = await rpc(
      "tools/call",
      { name, arguments: args, _meta: { openbotRun: signed() } },
      id,
    );
    const body = (await response.json()) as {
      result?: {
        structuredContent?: { result?: unknown };
        isError?: boolean;
        content?: { text: string }[];
      };
    };
    return {
      text: body.result?.content?.[0]?.text ?? "",
      isError: body.result?.isError === true,
    };
  }

  test("the catalog lists the apps' tools, which is what the door was missing", async () => {
    await initialize();
    const names = await listedTools();
    // A model sees the app-qualified name, which is how every app's tool is offered.
    expect(names).toContain("mcp__routines__create_routine");
    expect(names).toContain("mcp__routines__list_routines");
    // And the door still offers what it did before.
    expect(names).toContain("render_ui");
  });

  test("every listed app write reaches the gate with its signed approval context", async () => {
    await initialize();
    const names = await listedTools();
    // These internal tools intentionally use the same ungated path as the built-in engine:
    // board changes the person's own backlog; memory maintains their own facts.
    const ungatedWrites = new Set([
      "board_create",
      "board_update",
      "board_archive",
      "remember_personal_fact",
      "save_observed_memory",
      "forget_personal_memory",
    ]);
    for (const name of ungatedWrites) expect(names).toContain(name);
    // Any new grantless tool must be classified deliberately, not silently skipped by the loop.
    const otherTools = new Set([
      "board_list",
      "recall_personal_memory",
      "render_ui",
      "read_ui_guide",
      "search_knowledge",
      "list_inactive_leads",
      "register_followup", // vertical uses its own tested gate
    ]);
    expect(
      names.filter(
        (name) =>
          !name.startsWith("mcp__") &&
          !ungatedWrites.has(name) &&
          !otherTools.has(name),
      ),
    ).toEqual([]);
    // A newly shipped built-in app must be installed in this fixture before its tools can be checked.
    const servers = await database.select().from(mcpServers);
    for (const entry of CATALOGUE.filter((item) =>
      item.host?.startsWith("builtin://"),
    )) {
      expect(servers.some((server) => server.id === entry.key)).toBe(true);
    }
    /*
     * AND THE HERMES PROFILE'S <configure> FOLLOWS THIS SAME LIST.
     *
     * The profile used to carry the literal `["board_create"]`, one tool out of the several listed
     * here. `configureToolsOffered` is what replaced it, so it is asked about this exact catalogue:
     * every name the door lists must reach the profile, and the guidance must answer for it. If a
     * Backlog or memory tool is renamed or dropped on this side, this fails rather than leaving a
     * profile that claims a capability the door no longer offers.
     */
    const offered = await configureToolsOffered(appsOptions);
    /*
     * Compared against the builtin half of the door's listing, which is what `builtinCatalog`
     * produces: the app tools installed here (named `mcp__…`) and the grantless built-ins. The door
     * also lists the vertical tools and `render_ui`, which no profile is told about and which this
     * function deliberately does not claim, so they are excluded by taking the catalogue itself as
     * the expectation rather than the full listing.
     */
    const builtinNames = ((await appsOptions.builtinCatalog?.()) ?? []).map(
      (tool) => tool.name,
    );
    expect(builtinNames.length).toBeGreaterThan(0);
    for (const name of builtinNames) expect(offered).toContain(name);
    expect(configureGuidance(offered).length).toBeGreaterThan(0);
    expect(configureGuidance([]).length).toBe(0);
    const rows = await database.select().from(mcpTools);
    const appNames = names.filter((name) => name.startsWith("mcp__"));
    // Unknown tools fail closed: only these reviewed reads may skip the write checks.
    const appReads = new Set([
      "mcp__routines__list_routines",
      "mcp__routines__list_goals",
      "mcp__routines__list_triggers",
      "mcp__email-app-password__email_search",
      "mcp__email-app-password__email_read",
    ]);
    const appRows = appNames.map((name) => {
      const row = rows.find(
        (entry) => `mcp__${entry.serverId}__${entry.name}` === name,
      );
      if (!row)
        throw new Error(`Listed app tool has no catalogue row: ${name}`);
      return { name, row };
    });
    for (const { row } of appRows.filter(({ name }) => appReads.has(name))) {
      expect(
        classifyTool(catalogueEntry(row.serverId), row.name, true, row.effect),
      ).toBe("read");
    }
    const writes = appRows.filter(({ name }) => !appReads.has(name));
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.map(({ name }) => name)).toContain(
      "mcp__email-app-password__email_send",
    );

    // Only required fields are needed to reach the gate; the spy stops execution before the app.
    type Schema = {
      type?: string;
      enum?: unknown[];
      required?: string[];
      properties?: Record<string, Schema>;
      minimum?: number;
    };
    const example = (schema: Schema | undefined): unknown => {
      if (schema?.enum?.length) return schema.enum[0];
      if (schema?.type === "object" || schema?.properties)
        return Object.fromEntries(
          (schema.required ?? []).map((key: string) => [
            key,
            example(schema.properties?.[key]),
          ]),
        );
      if (schema?.type === "array") return [];
      if (schema?.type === "boolean") return false;
      if (schema?.type === "integer" || schema?.type === "number")
        return schema.minimum ?? 1;
      return "guard-test";
    };
    try {
      for (const { name, row } of writes) {
        expect(
          classifyTool(
            catalogueEntry(row.serverId),
            row.name,
            true,
            row.effect,
          ),
        ).toBe("write");
        gateProbe = [];
        await call(
          name,
          example(row.inputSchema as Schema) as Record<string, unknown>,
        );
        expect(gateProbe).toHaveLength(1);
        expect(gateProbe[0]?.candidate.toolRef).toBe(
          `${row.serverId}/${row.name}`,
        );
        expect(gateProbe[0]?.candidate.origin).toBe("mcp");
        expect(gateProbe[0]?.candidate).toMatchObject({
          actorId: owner,
          botId: bot,
          effect: "write",
        });
        expect(gateProbe[0]?.context).toMatchObject({
          threadId: thread,
          toolName: name,
        });
      }
    } finally {
      gateProbe = undefined;
    }
  });

  test("a routine remains unwritten until its MCP approval is decided and resumed", async () => {
    await approvals.store.setEnabled(owner, true);
    try {
      const instruction = `Approval test ${randomUUID()}`;
      const response = await rpc(
        "tools/call",
        {
          name: "mcp__routines__create_routine",
          arguments: {
            instruction,
            cron: "0 8 * * *",
            timezone: "America/Sao_Paulo",
          },
          _meta: { openbotRun: signed() },
        },
        87,
      );
      const body = (await response.json()) as {
        result: { structuredContent: { status: string; approvalId: string } };
      };
      expect(body.result.structuredContent.status).toBe("approval_pending");
      const id = body.result.structuredContent.approvalId;
      const pending = await approvals.store.get(owner, id);
      expect(pending.action.origin).toBe("mcp");
      expect(
        (
          await database
            .select()
            .from(routines)
            .where(eq(routines.instruction, instruction))
        ).length,
      ).toBe(0);
      await approvals.decide(owner, id, "allow_once");
      await resumeMcpApproval(approvals, owner, id, async (action) => {
        const answer = await store.callTool({
          ref: action.toolRef,
          args: parseApprovalContinuation(action.continuation).args as Record<
            string,
            unknown
          >,
          actorId: action.actorId,
          botId: action.botId,
          threadId: action.threadId,
          origin: "mcp",
        });
        if (answer.isError) throw new Error(answer.text);
        return answer.text;
      });
      expect(
        (
          await database
            .select()
            .from(routines)
            .where(eq(routines.instruction, instruction))
        ).length,
      ).toBe(1);
    } finally {
      await approvals.store.setEnabled(owner, false);
    }
  });

  test("a task still asks before a routine write when the general switch is off", async () => {
    await approvals.store.setEnabled(owner, false);
    forceTaskApproval = true;
    try {
      const instruction = `Task approval ${randomUUID()}`;
      const response = await rpc(
        "tools/call",
        {
          name: "mcp__routines__create_routine",
          arguments: {
            instruction,
            cron: "0 8 * * *",
            timezone: "America/Sao_Paulo",
          },
          _meta: { openbotRun: signed() },
        },
        88,
      );
      const body = (await response.json()) as {
        result: { structuredContent: { status: string; approvalId: string } };
      };
      expect(body.result.structuredContent.status).toBe("approval_pending");
      expect(
        (
          await database
            .select()
            .from(routines)
            .where(eq(routines.instruction, instruction))
        ).length,
      ).toBe(0);
      await approvals.decide(
        owner,
        body.result.structuredContent.approvalId,
        "deny",
      );
      expect(
        (
          await database
            .select()
            .from(routines)
            .where(eq(routines.instruction, instruction))
        ).length,
      ).toBe(0);
    } finally {
      forceTaskApproval = false;
    }
  });

  test("'cria rotina diária 8h' becomes a routine the person sees", async () => {
    await initialize();
    const ask = {
      instruction: "Enviar o resumo do dia",
      cron: "0 8 * * *",
      title: "Resumo da manhã",
      timezone: "America/Sao_Paulo",
      channelId: channel,
    };
    const first = await call("mcp__routines__create_routine", ask);
    expect(first.isError).toBe(false);

    const made = (await routineStore.listFor(owner)).find(
      (routine) => routine.title === "Resumo da manhã",
    );
    expect(made).toBeDefined();
    // The page shows the schedule in words, which is what a summary carries; the timezone is its own.
    expect(made?.schedule).toContain("08:00");
    expect(made?.timezone).toBe("America/Sao_Paulo");
    expect(made?.channelId).toBe(channel);
  });

  test("listing routines through the door reads the same rows", async () => {
    await initialize();
    const answer = await call("mcp__routines__list_routines", {}, 5);
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain("Resumo da manhã");
  });

  test("'põe no quadro' writes a card the screen shows, authored by the Bot", async () => {
    await initialize();
    const ask = {
      title: "Preparar a proposta",
      bodyMd: "Para o cliente novo.",
      priority: "alta",
    };
    const answer = await call("board_create", ask, 6);
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain("Preparar a proposta");

    const card = (await board.list(owner, "all")).find(
      (item) => item.title === "Preparar a proposta",
    );
    expect(card).toBeDefined();
    expect(card?.createdByKind).toBe("agent");
    expect(card?.createdById).toBe(bot);
    expect(card?.priority).toBe("alta");
  });

  test("an app tool the Bot does not hold is refused by name", async () => {
    await initialize();
    await database
      .delete(pluginGrants)
      .where(
        and(
          eq(pluginGrants.agentId, bot),
          eq(pluginGrants.kind, "mcp"),
          eq(pluginGrants.ref, "routines/delete_routine"),
        ),
      );
    // A tool of a first-party app this Bot was never granted: the door lists it for the deployment
    // and the run is refused, rather than the model being told the tool does not exist.
    const answer = await call(
      "mcp__routines__delete_routine",
      { id: "nope" },
      8,
    );
    expect(
      answer.isError || /not hold|Refused|no routine/i.test(answer.text),
    ).toBe(true);
  });
});
