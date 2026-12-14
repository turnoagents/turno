import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SQL } from "bun";
import { localIntelligence } from "../src/persistence/local-intelligence";
import { testDatabaseUrl } from "./support/database";

/**
 * #610: one page of a long thread's history, sliced in PostgreSQL.
 *
 * The cursor is the id of the oldest message already on screen, so a new message appended between
 * two reads does not move the next page. The time map rides along only for the page's messages.
 */
const databaseUrl = testDatabaseUrl();
const sql = new SQL(databaseUrl);
const store = localIntelligence(databaseUrl);
const threadId = `thread-page-${randomUUID()}`;
const userId = `user-page-${randomUUID()}`;
const agentId = "page-agent";

const messages = Array.from({ length: 120 }, (_, index) => ({
  id: `m${index + 1}`,
  role: index % 2 === 0 ? "user" : "assistant",
  content: `message ${index + 1}`,
}));
const ids = messages.map((message) => message.id);

beforeAll(async () => {
  await store.ready();
  await sql`
    INSERT INTO local_thread (id, user_id, agent_id, name)
    VALUES (${threadId}, ${userId}, ${agentId}, 'Page test')`;
  await sql`
    INSERT INTO local_thread_run
      (run_id, thread_id, agent_id, status, messages, created_at)
    VALUES (
      ${randomUUID()},
      ${threadId},
      ${agentId},
      'done',
      ${JSON.stringify(messages)}::text::jsonb,
      now()
    )`;
  await sql`
    INSERT INTO thread_message_time (thread_id, message_id, at, source)
    VALUES
      (${threadId}, 'm71', '2026-11-30T12:00:00.000Z', 'test'),
      (${threadId}, 'm120', '2026-11-30T13:00:00.000Z', 'test')`;
});

afterAll(async () => {
  await sql`DELETE FROM local_thread WHERE id = ${threadId}`;
  await sql.close();
});

test("the first page is the newest 50, and its cursor names the oldest one", async () => {
  const page = await store.getThreadMessagesPage({
    threadId,
    userId,
    limit: 50,
  });
  expect(
    page.messages.map((message) => (message as { id: string }).id),
  ).toEqual(ids.slice(70));
  expect(page.nextCursor).toBe("m71");
  // Only this page's clocks: adding the thread's whole map back would undo the payload saving.
  expect(page.messageTimes).toEqual({
    m71: "2026-11-30T12:00:00.000Z",
    m120: "2026-11-30T13:00:00.000Z",
  });
});

test("the next page starts before the cursor, and the last has none", async () => {
  const second = await store.getThreadMessagesPage({
    threadId,
    userId,
    limit: 50,
    cursor: "m71",
  });
  expect(
    second.messages.map((message) => (message as { id: string }).id),
  ).toEqual(ids.slice(20, 70));
  expect(second.nextCursor).toBe("m21");

  const last = await store.getThreadMessagesPage({
    threadId,
    userId,
    limit: 50,
    cursor: "m21",
  });
  expect(
    last.messages.map((message) => (message as { id: string }).id),
  ).toEqual(ids.slice(0, 20));
  expect(last.nextCursor).toBeNull();
});

test("a cursor from another thread is refused, and so is another owner", async () => {
  await expect(
    store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 50,
      cursor: "not-here",
    }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    store.getThreadMessagesPage({
      threadId,
      userId: "somebody-else",
      limit: 50,
    }),
  ).rejects.toMatchObject({ status: 404 });
});
