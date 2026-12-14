import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { spawnSync } from "bun";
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
 * P2 — the documented backfill resurrects a channel-deleted conversation's search copy.
 *
 * `ChannelStore.softDelete` removes the copy on the write path, but the channel is a soft delete:
 * `local_thread_run` and the live `local_thread` stay. `backfill-thread-search.ts` reads every run
 * and only deletes rows whose `local_thread` is missing, so it re-inserts the text for a thread
 * whose channel is deleted. The search query hides it, but the copy is back in the table until
 * somebody runs the #134 sweep — and that sweep also only looks at the thread, not the channel.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `adv235-backfill-${randomUUID()}`;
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
    name: "Canal com backfill",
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
    agentId: "agent-backfill",
    parentRunId: null,
    events: [],
    messages: [
      {
        id: `${prefix}-message`,
        role: "user",
        content: "O contrato apagado pelo canal não volta pelo backfill.",
      },
    ],
    createdAt: Date.parse("2026-11-17T12:10:00Z"),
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

test("P2: the backfill re-adds the search copy of a channel-deleted conversation", async () => {
  expect(await searchRows()).toBeGreaterThan(0);
  expect(await store.softDelete({ id: person, role: "user" }, channelId)).toBe(
    true,
  );
  expect(await searchRows()).toBe(0);

  const result = spawnSync({
    cmd: [process.execPath, "server/scripts/backfill-thread-search.ts"],
    cwd: resolve(import.meta.dir, "../.."),
    env: { ...process.env, DATABASE_URL: testDatabaseUrl() },
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = `${result.stdout.toString()}${result.stderr.toString()}`;
  console.log("adv235-backfill", result.exitCode, output.trim().slice(0, 500));
  console.log("adv235-backfill-left", await searchRows());
  expect(result.exitCode).toBe(0);
  expect(output).toContain("thread-search-backfill");
  expect(await searchRows()).toBe(0);
}, 120_000);
