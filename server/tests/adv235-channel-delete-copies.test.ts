import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { createChannelStore } from "../src/channels/routes";
import { forgetThreadSearch } from "../src/conversations/search-cleanup";
import { createDatabase } from "../src/db/client";
import {
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema/core";
import { threadMessageSearch } from "../src/db/schema/search";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * P2 — deleting a channel removes only one member's search copy.
 *
 * `ChannelStore.softDelete` calls the `onDeleted` hook for one `intelligenceChannelMappings` row
 * (`.limit(1)`), but a channel can have one mapping per member. The channel becomes invisible to
 * search for everyone, yet the other members' `thread_message_search` rows keep the words in the
 * database. A later restore or a backfill makes them searchable again. This test counts the rows,
 * not only whether the search hides the channel.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `adv235-channel-${randomUUID()}`;
const personA = `${prefix}-a`;
const personB = `${prefix}-b`;
const channelId = `${prefix}-channel`;
const threadA = `${prefix}-thread-a`;
const threadB = `${prefix}-thread-b`;
let local: LocalIntelligence;

const store = createChannelStore(
  database,
  {} as never,
  { mint: () => randomUUID(), owns: () => true },
  {
    onDeleted: (transaction, input) =>
      forgetThreadSearch(transaction, input.threadId),
  },
);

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
    { id: personA, email: `${personA}@example.test` },
    { id: personB, email: `${personB}@example.test` },
  ]);
  await database.insert(channels).values({
    id: channelId,
    name: "Grupo para apagar",
    description: "",
  });
  await database.insert(channelMemberships).values([
    { channelId, userId: personA },
    { channelId, userId: personB },
  ]);
  await database.insert(intelligenceChannelMappings).values([
    { userId: personA, channelId, threadId: threadA },
    { userId: personB, channelId, threadId: threadB },
  ]);
  await local.saveRun({
    runId: `${prefix}-run-a`,
    threadId: threadA,
    agentId: "agent-a",
    parentRunId: null,
    events: [],
    messages: [
      {
        id: `${prefix}-message-a`,
        role: "user",
        content: "O contrato da pessoa A não pode sobreviver ao canal apagado.",
      },
    ],
    createdAt: Date.parse("2026-11-17T12:00:00Z"),
    status: "done",
    userId: personA,
  });
  await local.saveRun({
    runId: `${prefix}-run-b`,
    threadId: threadB,
    agentId: "agent-b",
    parentRunId: null,
    events: [],
    messages: [
      {
        id: `${prefix}-message-b`,
        role: "user",
        content: "O contrato da pessoa B também não pode sobreviver.",
      },
    ],
    createdAt: Date.parse("2026-11-17T12:00:01Z"),
    status: "done",
    userId: personB,
  });
}, 120_000);

afterAll(async () => {
  await database
    .delete(threadMessageSearch)
    .where(inArray(threadMessageSearch.threadId, [threadA, threadB]));
  await database.execute(
    sql`DELETE FROM local_thread_run WHERE thread_id IN (${threadA}, ${threadB})`,
  );
  await database.execute(
    sql`DELETE FROM local_thread WHERE id IN (${threadA}, ${threadB})`,
  );
  await database
    .delete(intelligenceChannelMappings)
    .where(eq(intelligenceChannelMappings.channelId, channelId));
  await database
    .delete(channelMemberships)
    .where(eq(channelMemberships.channelId, channelId));
  await database.delete(channels).where(eq(channels.id, channelId));
  await database.delete(users).where(inArray(users.id, [personA, personB]));
  await database.$client.close();
  await local.close();
}, 120_000);

test("P2: deleting a channel removes every member's search copy", async () => {
  expect(await searchRows(threadA)).toBeGreaterThan(0);
  expect(await searchRows(threadB)).toBeGreaterThan(0);
  expect(await store.softDelete({ id: personA, role: "user" }, channelId)).toBe(
    true,
  );
  const left = (await searchRows(threadA)) + (await searchRows(threadB));
  console.log("adv235-channel-left", left);
  expect(left).toBe(0);
});
