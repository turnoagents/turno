import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { createGroupStore } from "../src/channels/group";
import { createChannelStore } from "../src/channels/routes";
import { createDatabase } from "../src/db/client";
import {
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema/core";
import { groupBotThreads, groupMessages } from "../src/db/schema/group";
import { threadMessageSearch } from "../src/db/schema/search";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * P3 — taking somebody out of a group leaves the derived search copies of their threads.
 *
 * `removeMember` deletes their `channel_memberships` and `intelligence_channel_mappings`, so the
 * search stops returning the group to them. It does not delete `thread_message_search` for the
 * mapping's thread, nor the per-member `group_bot_threads` thread's copy. Nobody else can read
 * those direct copies, but the text is still in the database after the access was removed.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `adv235-group-${randomUUID()}`;
const creator = `${prefix}-creator`;
const removed = `${prefix}-removed`;
const channelId = `${prefix}-channel`;
const mappedThread = `${prefix}-mapped-thread`;
const botThread = `${prefix}-bot-thread`;
let local: LocalIntelligence;

const channelStore = createChannelStore(database, {} as never, {
  mint: () => randomUUID(),
  owns: () => true,
});
const groupStore = createGroupStore(database, () => randomUUID());

const searchRows = async (threadId: string): Promise<number> => {
  const [row] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(threadMessageSearch)
    .where(eq(threadMessageSearch.threadId, threadId));
  return row?.count ?? 0;
};

beforeAll(async () => {
  local = new LocalIntelligence(testDatabaseUrl());
  await local.ready();
  await database.insert(users).values([
    { id: creator, email: `${creator}@example.test` },
    { id: removed, email: `${removed}@example.test` },
  ]);
  await database.insert(channels).values({
    id: channelId,
    name: "Grupo com saída",
    description: "",
  });
  await database.insert(channelMemberships).values([
    { channelId, userId: creator },
    { channelId, userId: removed },
  ]);
  await database.insert(intelligenceChannelMappings).values({
    userId: removed,
    channelId,
    threadId: mappedThread,
  });
  await database.insert(groupBotThreads).values({
    ownerUserId: removed,
    channelId,
    agentId: "agent-group",
    threadId: botThread,
  });
  await database.insert(groupMessages).values({
    id: `${prefix}-group-message`,
    channelId,
    ownerUserId: removed,
    agentId: null,
    text: "O projeto do grupo foi dito antes da saída.",
    status: "completed",
  });
  for (const [threadId, runId, text] of [
    [
      mappedThread,
      `${prefix}-mapped-run`,
      "A cópia mapeada da pessoa removida.",
    ],
    [botThread, `${prefix}-bot-run`, "A cópia do thread do bot da pessoa."],
  ] as const) {
    await local.saveRun({
      runId,
      threadId,
      agentId: "agent-group",
      parentRunId: null,
      events: [],
      messages: [{ id: `${runId}-message`, role: "user", content: text }],
      createdAt: Date.parse("2026-11-17T12:30:00Z"),
      status: "done",
      userId: removed,
    });
  }
}, 120_000);

afterAll(async () => {
  await database
    .delete(threadMessageSearch)
    .where(inArray(threadMessageSearch.threadId, [mappedThread, botThread]));
  await database.execute(
    sql`DELETE FROM local_thread_run WHERE thread_id IN (${mappedThread}, ${botThread})`,
  );
  await database.execute(
    sql`DELETE FROM local_thread WHERE id IN (${mappedThread}, ${botThread})`,
  );
  await database
    .delete(groupMessages)
    .where(eq(groupMessages.channelId, channelId));
  await database
    .delete(groupBotThreads)
    .where(eq(groupBotThreads.channelId, channelId));
  await database
    .delete(intelligenceChannelMappings)
    .where(eq(intelligenceChannelMappings.channelId, channelId));
  await database
    .delete(channelMemberships)
    .where(eq(channelMemberships.channelId, channelId));
  await database.delete(channels).where(eq(channels.id, channelId));
  await database.delete(users).where(inArray(users.id, [creator, removed]));
  await database.$client.close();
  await local.close();
}, 120_000);

test("P3: removing a group member removes their thread search copies", async () => {
  expect(await searchRows(mappedThread)).toBeGreaterThan(0);
  expect(await searchRows(botThread)).toBeGreaterThan(0);
  await groupStore.removeMember(channelId, removed);

  const after = await channelStore.search(
    { id: removed, role: "user" },
    "projeto",
  );
  expect(after.results).toHaveLength(0);
  const left = (await searchRows(mappedThread)) + (await searchRows(botThread));
  console.log("adv235-group-left", left);
  expect(left).toBe(0);
});
