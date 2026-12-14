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
 * P2 — the #134 retention sweep does not cover a channel-deleted thread.
 *
 * The sweep's backstop asks whether the `local_thread` is missing or soft-deleted. A channel delete
 * is a `channels.deleted_at`, not a thread delete: the thread is still live, so a search copy that
 * the channel hook missed — or one the backfill put back — survives the sweep for ever. This test
 * seeds the exact state the backfill produces and runs the sweep.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `adv235-sweep-${randomUUID()}`;
const person = `${prefix}-person`;
const channelId = `${prefix}-channel`;
const threadId = `${prefix}-thread`;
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

const searchRows = async (): Promise<number> => {
  const [row] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(threadMessageSearch)
    .where(eq(threadMessageSearch.threadId, threadId));
  return row?.count ?? 0;
};

beforeAll(async () => {
  local = new LocalIntelligence(testDatabaseUrl());
  await local.ready();
  await database.insert(users).values({
    id: person,
    email: `${person}@example.test`,
  });
  await database.insert(channels).values({
    id: channelId,
    name: "Canal que o sweep não vê",
    description: "",
  });
  await database.insert(channelMemberships).values({
    channelId,
    userId: person,
  });
  await database.insert(intelligenceChannelMappings).values({
    userId: person,
    channelId,
    threadId,
  });
  await local.saveRun({
    runId: `${prefix}-run`,
    threadId,
    agentId: "agent-sweep",
    parentRunId: null,
    events: [],
    messages: [
      {
        id: `${prefix}-message`,
        role: "user",
        content: "O sweep não pode deixar este texto para sempre.",
      },
    ],
    createdAt: Date.parse("2026-11-17T12:20:00Z"),
    status: "done",
    userId: person,
  });
}, 120_000);

afterAll(async () => {
  await database
    .delete(threadMessageSearch)
    .where(eq(threadMessageSearch.threadId, threadId));
  await database.execute(
    sql`DELETE FROM local_thread_run WHERE thread_id = ${threadId}`,
  );
  await database.execute(sql`DELETE FROM local_thread WHERE id = ${threadId}`);
  await database
    .delete(intelligenceChannelMappings)
    .where(eq(intelligenceChannelMappings.channelId, channelId));
  await database
    .delete(channelMemberships)
    .where(eq(channelMemberships.channelId, channelId));
  await database.delete(channels).where(eq(channels.id, channelId));
  await database.delete(users).where(inArray(users.id, [person]));
  await database.$client.close();
  await local.close();
}, 120_000);

test("P2: the #134 sweep removes a channel-deleted thread's search copy", async () => {
  expect(await store.softDelete({ id: person, role: "user" }, channelId)).toBe(
    true,
  );
  expect(await searchRows()).toBe(0); // the channel hook removed the one mapping
  /*
   * The backfill's output: the run and the live local_thread stay, and the derived row comes
   * back. Inserting the same shape here isolates the sweep from the backfill process.
   */
  await database.insert(threadMessageSearch).values({
    threadId,
    messageId: `${prefix}-resurrected`,
    agentId: "agent-sweep",
    role: "user",
    text: "O sweep não pode deixar este texto para sempre.",
    createdAt: new Date("2026-11-17T12:20:01Z"),
    ordinal: 0,
  });
  expect(await searchRows()).toBe(1);
  await local.sweepRunRetention(30);
  console.log("adv235-sweep-left", await searchRows());
  expect(await searchRows()).toBe(0);
}, 120_000);
