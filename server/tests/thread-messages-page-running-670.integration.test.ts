/**
 * #670 item 8: "load earlier" must work while a run is still running.
 *
 * The runner writes two rows per turn: at the start, a `running` row carrying the exact messages the
 * run was given; at the end, a `done` row carrying the thread's full snapshot. A run started by a
 * routine or a handoff is given a CONTEXT WINDOW, not the whole conversation — in the Pixel thread
 * the running run held 50 messages against 430 in the finished run before it. The page reader took
 * the newest row with messages, running or not, so the cursor (the id of the oldest message on
 * screen) was not in that window and the route answered 400 "Earlier messages are no longer
 * available."
 *
 * The read view below is the last finished run plus what the unfinished one added, without
 * duplicating ids. Nothing the model receives changes: this is the reader the screen uses.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SQL } from "bun";
import { localIntelligence } from "../src/persistence/local-intelligence";
import { testDatabaseUrlFrom } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured
  ? testDatabaseUrlFrom({ TEST_DATABASE_URL: configured })
  : undefined;
const db = databaseUrl ? describe : describe.skip;

const store = localIntelligence(databaseUrl ?? "postgres://unused/unused");
const sql = databaseUrl ? new SQL(databaseUrl) : undefined;
const userId = `user-running-${randomUUID()}`;

type Row = { id: string };

/** A run row as the runner writes it: full transcript when done, the window when unfinished. */
async function insertRun(input: {
  threadId: string;
  status: string;
  messages: unknown[];
}) {
  await sql!`
    INSERT INTO local_thread_run (run_id, thread_id, agent_id, status, messages)
    VALUES (
      ${randomUUID()},
      ${input.threadId},
      'page-agent',
      ${input.status},
      ${JSON.stringify(input.messages)}::text::jsonb
    )`;
}

function turns(from: number, to: number): Row[] {
  return Array.from({ length: to - from + 1 }, (_, index) => {
    const number = from + index;
    return {
      id: `m${number}`,
      role: number % 2 === 0 ? "user" : "assistant",
      content: `message ${number}`,
    };
  });
}

const ids = (page: { messages: unknown[] }) =>
  page.messages.map((message) => (message as Row).id);

async function newThread(name: string) {
  const threadId = `thread-${name}-${randomUUID()}`;
  await sql!`
    INSERT INTO local_thread (id, user_id, agent_id, name)
    VALUES (${threadId}, ${userId}, 'page-agent', ${name})`;
  return threadId;
}

/** Every page, newest first, walked back to the start. */
async function walk(threadId: string, limit: number) {
  const collected: string[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 50; guard += 1) {
    const page = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit,
      ...(cursor !== undefined ? { cursor } : {}),
    });
    collected.unshift(...ids(page));
    if (!page.nextCursor) return collected;
    cursor = page.nextCursor;
  }
  throw new Error("pagination did not end");
}

beforeAll(async () => {
  if (!databaseUrl) return;
  await store.ready();
});

afterAll(async () => {
  if (sql) {
    await sql`DELETE FROM local_thread WHERE user_id = ${userId}`;
    await sql.close();
  }
});

db("a running run with a context window", () => {
  test("an old cursor is answered, not refused", async () => {
    const threadId = await newThread("older");
    // The finished turn: the whole conversation, m1..m120.
    await insertRun({ threadId, status: "done", messages: turns(1, 120) });
    // The running one: a window that starts mid-conversation, plus what it added.
    await insertRun({
      threadId,
      status: "running",
      messages: [
        ...turns(71, 120),
        { id: "m121", role: "user", content: "message 121" },
        { id: "m122", role: "assistant", content: "message 122" },
      ],
    });

    // The cursor is the oldest message on screen, which is outside the running window.
    const page = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 50,
      cursor: "m21",
    });
    expect(ids(page)).toEqual(ids({ messages: turns(1, 20) }));
    expect(page.nextCursor).toBeNull();
  });

  test("the newest page is the finished history plus the new messages", async () => {
    const threadId = await newThread("newest");
    await insertRun({ threadId, status: "done", messages: turns(1, 120) });
    await insertRun({
      threadId,
      status: "running",
      messages: [
        ...turns(71, 120),
        { id: "m121", role: "user", content: "message 121" },
      ],
    });

    const page = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 50,
    });
    expect(ids(page)).toEqual([...ids({ messages: turns(1, 121) })].slice(71));
    expect(page.nextCursor).toBe("m72");
  });

  test("paging back to the start reads every message once, in order", async () => {
    const threadId = await newThread("whole");
    await insertRun({ threadId, status: "done", messages: turns(1, 120) });
    await insertRun({
      threadId,
      status: "running",
      messages: [
        ...turns(71, 120),
        { id: "m121", role: "user", content: "message 121" },
        { id: "m122", role: "assistant", content: "message 122" },
      ],
    });

    expect(await walk(threadId, 50)).toEqual(ids({ messages: turns(1, 122) }));
  });

  test("a run left behind by a restart is read the same way", async () => {
    const threadId = await newThread("lost");
    await insertRun({ threadId, status: "done", messages: turns(1, 120) });
    // What `ready()` writes for a run whose process died: the window stays `lost`.
    await insertRun({
      threadId,
      status: "lost",
      messages: [...turns(101, 120)],
    });

    const page = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 50,
      cursor: "m11",
    });
    expect(ids(page)).toEqual(ids({ messages: turns(1, 10) }));
  });

  test("a first run still reads as its own window", async () => {
    const threadId = await newThread("first");
    await insertRun({
      threadId,
      status: "running",
      messages: [...turns(1, 10)],
    });

    const page = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 50,
    });
    expect(ids(page)).toEqual(ids({ messages: turns(1, 10) }));
    expect(page.nextCursor).toBeNull();
  });

  test("a finished newest run is read as it always was", async () => {
    const threadId = await newThread("finished");
    await insertRun({ threadId, status: "done", messages: turns(1, 120) });
    await insertRun({ threadId, status: "done", messages: turns(1, 130) });

    const page = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 50,
      cursor: "m61",
    });
    expect(ids(page)).toEqual(ids({ messages: turns(11, 60) }));
  });
});
