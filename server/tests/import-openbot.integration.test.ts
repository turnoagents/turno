import { Database as SqliteDatabase } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import fc from "fast-check";
import {
  compareMessages,
  conversationMessage,
  type ImportedConversation,
  type ImportReport,
  messageText,
  renderReport,
  runImport,
  type SourceMessage,
} from "../scripts/import-openbot";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createDatabase } from "../src/db/client";
import {
  agentAvatars,
  agentModelSettings,
  agentProfiles,
  agents,
  approvalRules,
  approvalTeamRules,
  channelMemberships,
  channels,
  modelAccounts,
  personalMemories,
  routines,
  skills,
  users,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const FIXTURE = join(import.meta.dir, "fixtures", "openbot");
const ANA = "agent_ana";
const BIA = "agent_bia";
const CC = "agent_cc";
const ownerA = "import-owner-a";
const ownerB = "import-owner-b";
/** Planted in the fixture's account labels and attachment metadata; must never be read. */
const PLANTED_SECRETS = [
  "sk-openbot-THIS-MUST-NEVER-APPEAR",
  "sk-ant-THIS-MUST-NEVER-APPEAR",
  "ghp_THIS-MUST-NEVER-APPEAR",
];

/**
 * #232 phase 2: the OpenBot importer, against its own fixture and a PostgreSQL test database.
 *
 * The fixture is a tiny OpenBot installation: two agents, two memories for one and one for the
 * other, a local skill with an extra file, a past/future once routine, a weekly routine, an unknown
 * schedule, two conversations (one with 300 messages, a tool call, an attachment and a system row),
 * and provider rows whose credential columns hold planted tokens. No real OpenBot data is read.
 */
describe.skipIf(!configured)("the OpenBot importer, phase 2 (#232)", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const profileStore = createAgentProfileStore(
    database,
    undefined,
    undefined,
    {},
  );
  const actorA: AgentActor = { id: ownerA, role: "user" };
  const actorB: AgentActor = { id: ownerB, role: "user" };
  let source = "";
  let lastReport: ImportReport;
  const instructionsFile = readFileSync(
    join(FIXTURE, "Agents", "agent_ana", "AGENTS.md"),
    "utf8",
  ).trim();

  beforeAll(async () => {
    source = mkdtempSync(join(tmpdir(), "import-openbot-"));
    cpSync(FIXTURE, source, { recursive: true });
    const sqlite = new SqliteDatabase(join(source, "openbot.db"));
    sqlite.exec(readFileSync(join(FIXTURE, "openbot.sql"), "utf8"));
    sqlite.close();
    for (const actor of [actorA, actorB]) {
      await database
        .insert(users)
        .values({
          id: actor.id,
          email: `${actor.id}@example.test`,
          name: actor.id,
        })
        .onConflictDoNothing();
    }
  });

  afterAll(async () => {
    for (const owner of [ownerA, ownerB]) {
      const held = await database
        .select({ id: channels.id })
        .from(channels)
        .innerJoin(
          channelMemberships,
          eq(channelMemberships.channelId, channels.id),
        )
        .where(eq(channelMemberships.userId, owner));
      for (const row of held)
        await database.delete(channels).where(eq(channels.id, row.id));
      for (const id of owner === ownerA ? [ANA, CC] : [BIA])
        await database.delete(agents).where(eq(agents.id, id));
      await database.delete(users).where(eq(users.id, owner));
    }
    await database
      .execute(
        sql`DELETE FROM local_thread WHERE user_id IN (${ownerA}, ${ownerB})`,
      )
      .catch(() => undefined);
    await database.$client.close();
  });

  test("dry run previews the history and the accounts without writing", async () => {
    const before = await database.select({ id: agents.id }).from(agents);
    const dry = await runImport({
      source,
      database,
      actor: actorA,
      onlyAgent: ANA,
      writeProfile: profileStore,
    });
    expect(dry.dryRun).toBe(true);
    expect(dry.created.agents).toBe(1);
    expect(dry.created.memories).toBe(2);
    expect(dry.created.skills).toBe(1);
    expect(dry.created.routines).toBe(1);
    expect(dry.created.historyConversations).toBe(2);
    expect(dry.created.historyMessages).toBe(305);
    expect(dry.source).toEqual({
      agents: 1,
      memories: 2,
      skills: 1,
      routines: 4,
      conversations: 2,
      messages: 305,
    });
    expect(dry.accounts.map((account) => account.provider)).toEqual([
      "claude-code",
      "opencode-go",
    ]);
    expect(dry.accounts.map((account) => account.label)).toEqual([
      "Claude",
      "OpenCode Go",
    ]);
    expect(dry.accounts.every((account) => !account.connected)).toBe(true);
    expect(
      dry.accounts.every((account) => account.link === "/settings/ai"),
    ).toBe(true);
    expect(dry.perAgent[0]?.awaitingAccount).toBe(true);
    expect(dry.skipped.map((item) => item.reason).join(" ")).toContain(
      "once já passou",
    );
    expect(dry.skipped.map((item) => item.reason).join(" ")).toContain(
      "once futura",
    );
    expect(dry.skipped.some((item) => item.kind === "attachment")).toBe(true);
    expect(dry.skipped.some((item) => item.kind === "message")).toBe(true);
    expect(await database.select({ id: agents.id }).from(agents)).toHaveLength(
      before.length,
    );
    expect(
      (await database.select().from(channels)).filter((channel) =>
        channel.id.startsWith("channel_openbot_"),
      ),
    ).toHaveLength(0);
  });

  test("apply imports the conversations, messages, accounts and no permissions", async () => {
    const teamRulesBefore = (await database.select().from(approvalTeamRules))
      .length;
    const report = await runImport({
      source,
      database,
      actor: actorA,
      onlyAgent: ANA,
      apply: true,
      writeProfile: profileStore,
      now: () => new Date("2026-11-17T12:00:00Z"),
    });
    lastReport = report;
    expect(report.dryRun).toBe(false);
    expect(report.created).toMatchObject({
      agents: 1,
      avatars: 1,
      models: 1,
      memories: 2,
      skills: 1,
      routines: 1,
      conversations: 1,
      historyConversations: 2,
      historyMessages: 305,
    });

    const [profile] = await database
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, ANA));
    expect(profile?.ownerUserId).toBe(ownerA);
    expect(profile?.visibility).toBe("private");
    const [created] = await database
      .select()
      .from(agents)
      .where(eq(agents.id, ANA));
    expect(created?.configuration).toMatchObject({
      instructions: instructionsFile,
    });
    expect(Object.keys(created?.configuration ?? {})).not.toContain(
      "approvalRules",
    );
    expect(Object.keys(created?.configuration ?? {})).not.toContain(
      "permissions",
    );
    expect((await profileStore.get(actorA, ANA))?.instructions).toBe(
      instructionsFile,
    );
    const [avatar] = await database
      .select()
      .from(agentAvatars)
      .where(eq(agentAvatars.agentId, ANA));
    expect(avatar?.mimeType).toBe("image/webp");
    const [model] = await database
      .select()
      .from(agentModelSettings)
      .where(eq(agentModelSettings.agentId, ANA));
    expect(model?.model).toEqual({
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      effort: "max",
    });
    const memories = await database
      .select()
      .from(personalMemories)
      .where(eq(personalMemories.ownerUserId, ownerA));
    expect(memories).toHaveLength(2);
    expect(memories.every((memory) => memory.formedBy === "bot")).toBe(true);
    expect(memories.every((memory) => memory.formedByAgentId === ANA)).toBe(
      true,
    );
    const skillRows = await database.select().from(skills);
    const importedSkill = skillRows.find((skill) => skill.slug === "relatorio");
    expect(importedSkill?.ownerUserId).toBe(ownerA);
    expect(importedSkill?.instructions).toContain("Leia as fontes pedidas");
    const routine = await database
      .select()
      .from(routines)
      .where(eq(routines.ownerUserId, ownerA));
    expect(routine).toHaveLength(1);
    expect(routine[0]?.delegationKey).toBe("openbot:r-weekly");
    expect(routine[0]?.cron).toBe("30 9 * * 1");
    const routineChannel = await database
      .select()
      .from(channels)
      .where(eq(channels.name, "Importadas do OpenBot"));
    expect(routineChannel).toHaveLength(1);

    const historyChannels = await database
      .select()
      .from(channels)
      .where(sql`${channels.id} LIKE 'channel_openbot_%'`);
    expect(historyChannels).toHaveLength(2);
    const planning = historyChannels.find(
      (channel) => channel.title === "Planejamento do trimestre",
    );
    expect(planning?.opening).toBe("Vamos planejar o trimestre?");
    expect(planning?.lastMessage).toContain("cenário conservador");
    expect(planning?.lastMessageAt?.toISOString()).toBe(
      "2026-01-10T09:12:00.000Z",
    );
    expect(planning?.createdAt.toISOString()).toBe("2026-01-10T09:00:00.000Z");
    const long = historyChannels.find(
      (channel) => channel.title === "Revisão longa",
    );
    expect(long).toBeDefined();
    expect(long?.lastMessage).toContain("Mensagem 300");

    const runs = (await database.execute(sql`
      SELECT r.run_id, r.thread_id, r.messages, jsonb_array_length(r.messages) AS total
      FROM local_thread_run r
      JOIN intelligence_channel_mappings m ON m.thread_id = r.thread_id
      WHERE m.channel_id = ${planning?.id ?? ""}
    `)) as Array<{ run_id: string; messages: unknown[]; total: number }>;
    expect(runs).toHaveLength(1);
    expect(Number(runs[0]?.total)).toBe(5);
    const turns = runs[0]?.messages as Array<{
      id: string;
      role: string;
      content: string;
    }>;
    expect(turns.map((turn) => turn.role)).toEqual([
      "user",
      "assistant",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(turns[0]?.content).toBe("Vamos planejar o trimestre?");
    expect(turns.at(-1)?.content).toContain("cenário conservador");
    expect(turns.map((turn) => turn.content).join(" ")).not.toContain(
      "toolCalls",
    );

    const threads = (await database.execute(sql`
      SELECT id, user_id, agent_id FROM local_thread WHERE user_id = ${ownerA}
    `)) as Array<{ id: string; user_id: string; agent_id: string }>;
    expect(threads).toHaveLength(2);
    expect(threads.every((thread) => thread.agent_id === ANA)).toBe(true);
    const mappings = (await database.execute(sql`
      SELECT count(*)::int AS total FROM intelligence_channel_mappings WHERE user_id = ${ownerA}
    `)) as Array<{ total: number }>;
    expect(Number(mappings[0]?.total)).toBe(2);

    expect(
      (
        await database
          .select()
          .from(approvalRules)
          .where(eq(approvalRules.botId, ANA))
      ).length,
    ).toBe(0);
    expect((await database.select().from(approvalTeamRules)).length).toBe(
      teamRulesBefore,
    );

    expect(
      report.skipped.some((item) => item.reason.includes("references")),
    ).toBe(true);
    expect(report.skipped.some((item) => item.reason.includes("anexo"))).toBe(
      true,
    );
    expect(
      report.skipped.some((item) => item.reason.includes("ferramenta")),
    ).toBe(true);
    const rendered = renderReport(report);
    expect(rendered).toContain("## Diferencial");
    expect(rendered).toContain("| routine | 4 | 1 | 3 |");
    expect(rendered).toContain("| conversation | 2 | 2 | 0 |");
    expect(rendered).toContain("| message | 305 | 305 | 1 |");
    expect(rendered).toContain("## Reconecte estas contas no Turno");
    expect(rendered).toContain("[Abrir Contas de IA](/settings/ai)");
    const example = process.env.IMPORT_REPORT_OUT;
    if (example) await Bun.write(example, `${rendered}\n`);
  });

  test("a second apply does not duplicate a conversation, a message or a thread", async () => {
    const counts = async () => {
      const [row] = (await database.execute(sql`
        SELECT
          (SELECT count(*)::int FROM channels c JOIN channel_memberships m ON m.channel_id = c.id
            WHERE m.user_id = ${ownerA}) AS channels,
          (SELECT count(*)::int FROM local_thread WHERE user_id = ${ownerA}) AS threads,
          (SELECT count(*)::int FROM local_thread_run WHERE agent_id = ${ANA}) AS runs,
          (SELECT count(*)::int FROM intelligence_channel_mappings WHERE user_id = ${ownerA}) AS mappings,
          (SELECT coalesce(sum(jsonb_array_length(messages)), 0)::int FROM local_thread_run WHERE agent_id = ${ANA}) AS messages
      `)) as Array<Record<string, number | string>>;
      return Object.fromEntries(
        Object.entries(row ?? {}).map(([key, value]) => [key, Number(value)]),
      );
    };
    const before = await counts();
    const seen: ImportedConversation[] = [];
    const report = await runImport({
      source,
      database,
      actor: actorA,
      onlyAgent: ANA,
      apply: true,
      writeProfile: profileStore,
      afterConversation: async (conversation) => {
        seen.push(conversation);
      },
      now: () => new Date("2026-11-17T12:00:00Z"),
    });
    expect(await counts()).toEqual(before);
    expect(seen).toHaveLength(2);
    expect(seen.reduce((total, item) => total + item.messages, 0)).toBe(305);
    expect(
      seen.every((item) => item.channelId.startsWith("channel_openbot_")),
    ).toBe(true);
    expect(report.created.historyConversations).toBe(2);
    expect(report.created.historyMessages).toBe(305);
    expect(before).toMatchObject({
      threads: 2,
      runs: 2,
      mappings: 2,
      messages: 305,
    });
  });

  test("a reconnected account clears the waiting mark", async () => {
    const [account] = await database
      .insert(modelAccounts)
      .values({
        ownerType: "person",
        ownerUserId: ownerA,
        provider: "opencode-go",
        label: "Conta de teste",
        kind: "subscription",
        poolEntryId: "fixture-pool",
        priority: 0,
        status: "ok",
      })
      .returning({ id: modelAccounts.id });
    const dry = await runImport({
      source,
      database,
      actor: actorA,
      onlyAgent: ANA,
      writeProfile: profileStore,
    });
    const connected = dry.accounts.find(
      (item) => item.provider === "opencode-go",
    );
    expect(connected?.connected).toBe(true);
    expect(dry.perAgent[0]?.awaitingAccount).toBe(false);
    await database
      .delete(modelAccounts)
      .where(eq(modelAccounts.id, account?.id ?? ""));
  });

  test("B imports their own agent and cannot see A's history", async () => {
    const report = await runImport({
      source,
      database,
      actor: actorB,
      onlyAgent: BIA,
      apply: true,
      writeProfile: profileStore,
      now: () => new Date("2026-11-17T12:00:00Z"),
    });
    expect(report.created.agents).toBe(1);
    expect(report.created.memories).toBe(1);
    expect(report.created.historyConversations).toBe(0);
    expect(await profileStore.get(actorA, BIA)).toBeNull();
    expect(await profileStore.get(actorB, ANA)).toBeNull();
    const bThreads = (await database.execute(sql`
      SELECT count(*)::int AS total FROM local_thread WHERE user_id = ${ownerB}
    `)) as Array<{ total: number }>;
    expect(Number(bThreads[0]?.total)).toBe(0);
    const aHistory = await database
      .select({ id: channels.id })
      .from(channels)
      .innerJoin(
        channelMemberships,
        eq(channelMemberships.channelId, channels.id),
      )
      .where(eq(channelMemberships.userId, ownerA));
    expect(aHistory).toHaveLength(3);
    const bOnA = (await database.execute(sql`
      SELECT count(*)::int AS total FROM channel_memberships
      WHERE user_id = ${ownerB} AND channel_id LIKE 'channel_openbot_%'
    `)) as Array<{ total: number }>;
    expect(Number(bOnA[0]?.total)).toBe(0);
    const [memory] = await database
      .select()
      .from(personalMemories)
      .where(eq(personalMemories.ownerUserId, ownerB));
    expect(memory?.formedByAgentId).toBe(BIA);
  });

  test("no planted secret reaches the report or the database", async () => {
    expect(lastReport).toBeDefined();
    const rendered = renderReport(lastReport);
    const rows = (await database.execute(sql`
      SELECT
        coalesce((SELECT string_agg(messages::text, ' ') FROM local_thread_run), '') AS history,
        coalesce((SELECT string_agg(configuration::text, ' ') FROM agents), '') AS configuration,
        coalesce((SELECT string_agg(coalesce(title, '') || ' ' || coalesce(opening, '') || ' ' || coalesce(last_message, ''), ' ') FROM channels), '') AS channels
    `)) as Array<{ history: string; configuration: string; channels: string }>;
    const haystack = [rendered, ...rows.map((row) => JSON.stringify(row))].join(
      "\n",
    );
    for (const secret of PLANTED_SECRETS)
      expect(haystack).not.toContain(secret);
    expect(haystack).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
    expect(haystack).not.toMatch(/Bearer\s+[A-Za-z0-9._-]{10,}/);
  });

  test("a CommandCode agent keeps its model, effort and Haiku fallback", async () => {
    const report = await runImport({
      source,
      database,
      actor: actorA,
      onlyAgent: CC,
      apply: true,
      writeProfile: profileStore,
    });
    expect(report.created.agents).toBe(1);
    const [model] = await database
      .select()
      .from(agentModelSettings)
      .where(eq(agentModelSettings.agentId, CC));
    expect(model?.model).toEqual({
      provider: "commandcode",
      model: "deepseek/deepseek-v4.1-flash",
      effort: "max",
    });
    expect(model?.fallback).toEqual({
      policy: "auto",
      order: [{ provider: "commandcode-anthropic", model: "claude-haiku-5-5" }],
    });
  });
});

/**
 * The parser and the order, against inputs the fixture does not happen to contain.
 *
 * The importer's promise is simple enough to state as a property: a message that is a person's or
 * the Bot's turn keeps its text exactly, a tool call or an attachment is not a turn, and sorting by
 * the source's ordinal never loses or invents a message.
 */
describe("OpenBot history parsing (properties)", () => {
  test("a text message round-trips, including accents and newlines", () => {
    fc.assert(
      fc.property(fc.string(), (value) => {
        expect(messageText({ content: value })).toBe(value);
        expect(messageText({ content: [{ type: "text", text: value }] })).toBe(
          value,
        );
      }),
      { numRuns: 200 },
    );
  });

  test("sorting by ordinal is a permutation and is monotonic", () => {
    const message = fc.record({
      id: fc.uuid(),
      role: fc.constantFrom("user", "assistant"),
      content: fc.string(),
      createdAt: fc.option(fc.string(), { nil: null }),
      ordinal: fc.integer({ min: 0, max: 1000 }),
    });
    fc.assert(
      fc.property(fc.array(message, { maxLength: 30 }), (items) => {
        const before = items as SourceMessage[];
        const after = [...before].sort(compareMessages);
        expect(after).toHaveLength(before.length);
        expect(after.map((item) => item.id).sort()).toEqual(
          before.map((item) => item.id).sort(),
        );
        for (let index = 1; index < after.length; index += 1)
          expect(after[index]!.ordinal).toBeGreaterThanOrEqual(
            after[index - 1]!.ordinal,
          );
      }),
      { numRuns: 200 },
    );
  });

  test("a tool call or an attachment is not a conversation turn", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("tool_call", "tool_result", "reasoning", "attachment"),
        (itemType) => {
          expect(
            conversationMessage({
              author: "assistant",
              status: "completed",
              item_type: itemType,
              ordinal: 1,
              message_json: JSON.stringify({
                role: "assistant",
                content: "texto",
              }),
            }),
          ).toBeNull();
        },
      ),
      { numRuns: 20 },
    );
    const parsed = conversationMessage({
      author: "user",
      status: "completed",
      item_type: "message",
      message_id: "m-property",
      ordinal: 7,
      created_at: "2026-01-01T00:00:00Z",
      message_json: JSON.stringify({
        role: "user",
        content: "Ação, coração e maçã.",
      }),
    });
    expect(parsed).toEqual({
      id: "m-property",
      role: "user",
      content: "Ação, coração e maçã.",
      createdAt: "2026-01-01T00:00:00Z",
      ordinal: 7,
    });
  });
});
