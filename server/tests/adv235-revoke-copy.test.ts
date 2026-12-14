import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import {
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  revokedAccess,
  sessions,
  users,
} from "../src/db/schema/core";
import { threadMessageSearch } from "../src/db/schema/search";
import { createPeopleStore } from "../src/people/store";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * P3 — revoking a person does not remove the derived search copy of their conversation.
 *
 * `revoke` stops the next sign-in and deletes the current sessions, which is the access boundary
 * and it holds. The conversation itself is deliberately kept for history, but `thread_message_search`
 * is a second, searchable copy of the words; it survives the revoke and only a manual sweep or a
 * database restore would ever revisit it. This test counts the copy, not whether somebody else can
 * search it (they cannot: the thread is mapped to the revoked person).
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `adv235-revoke-${randomUUID()}`;
const person = `${prefix}-person`;
const admin = `${prefix}-admin`;
const channelId = `${prefix}-channel`;
const threadId = `${prefix}-thread`;
let local: LocalIntelligence;

const people = createPeopleStore(database, []);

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
  await database.insert(users).values([
    { id: person, email: `${person}@example.test` },
    { id: admin, email: `${admin}@example.test` },
  ]);
  await database.insert(channels).values({
    id: channelId,
    name: "Conversa da pessoa revogada",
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
    agentId: "agent-revoke",
    parentRunId: null,
    events: [],
    messages: [
      {
        id: `${prefix}-message`,
        role: "user",
        content: "O texto da pessoa revogada não deveria ficar pesquisável.",
      },
    ],
    createdAt: Date.parse("2026-11-17T12:40:00Z"),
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
  await database.delete(sessions).where(eq(sessions.userId, person));
  await database
    .delete(revokedAccess)
    .where(eq(revokedAccess.email, `${person}@example.test`));
  await database
    .delete(intelligenceChannelMappings)
    .where(eq(intelligenceChannelMappings.channelId, channelId));
  await database
    .delete(channelMemberships)
    .where(eq(channelMemberships.channelId, channelId));
  await database.delete(channels).where(eq(channels.id, channelId));
  await database.delete(users).where(inArray(users.id, [person, admin]));
  await database.$client.close();
  await local.close();
}, 120_000);

test("P3: revoking a person removes their thread search copy", async () => {
  expect(await searchRows()).toBeGreaterThan(0);
  await people.revoke(person, admin);
  const found = await people.find(person);
  expect(found?.revoked).toBe(true);
  console.log("adv235-revoke-left", await searchRows());
  expect(await searchRows()).toBe(0);
});
