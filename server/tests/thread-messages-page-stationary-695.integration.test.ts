/**
 * #695: a turn that stops at a question must not truncate the history — and an intentional shrink
 * must not be undone by an older, larger run.
 *
 * The runner normally writes the thread's whole snapshot on a finished run. A turn that stops at a
 * question can instead end `done` with only the context window it was given: 56 messages in a
 * 7,000-message conversation. The reader takes the most complete finished run as its base only when
 * the new row is a window (smaller AND missing the base's first message). A row that still holds the
 * first message is the newer truth: an edit, a regeneration or a deletion that removed messages is
 * not resurrected from an older run.
 *
 * Each id keeps the content of the newest run that carried it, so a tool result or A2UI message that
 * changed between runs does not stay at the old copy.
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
const userId = `user-stationary-${randomUUID()}`;

type Row = { id: string; role: string; content: string };

/** A run row as the runner writes it: a full snapshot, or the window a stopping turn was given. */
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
  for (let guard = 0; guard < 100; guard += 1) {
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

db("a finished run that stopped at a question", () => {
  test("the history reaches the first message and the new ones are at the end", async () => {
    const threadId = await newThread("stopped");
    // The finished turn: the whole conversation, m1..m120.
    await insertRun({ threadId, status: "done", messages: turns(1, 120) });
    // A turn that stopped at a question: last 50 of the conversation plus what it added.
    await insertRun({
      threadId,
      status: "done",
      messages: [
        ...turns(71, 120),
        { id: "m121", role: "user", content: "message 121" },
        { id: "m122", role: "assistant", content: "message 122" },
      ],
    });

    const first = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 50,
    });
    expect(ids(first)).toEqual(ids({ messages: turns(73, 122) }));
    expect(first.nextCursor).toBe("m73");

    expect(await walk(threadId, 50)).toEqual(ids({ messages: turns(1, 122) }));
  });

  test("new messages from every stopping run survive the merge", async () => {
    const threadId = await newThread("several");
    await insertRun({ threadId, status: "done", messages: turns(1, 120) });
    // Two stopped turns, each carrying an overlapping context window.
    await insertRun({
      threadId,
      status: "done",
      messages: [
        ...turns(101, 120),
        { id: "m121", role: "user", content: "message 121" },
      ],
    });
    await insertRun({
      threadId,
      status: "done",
      messages: [
        ...turns(101, 121),
        { id: "m122", role: "assistant", content: "message 122" },
      ],
    });

    expect(await walk(threadId, 25)).toEqual(ids({ messages: turns(1, 122) }));
  });

  test("a 7,000-message run survives a newer stopping run", async () => {
    const threadId = await newThread("seven-thousand");
    await insertRun({ threadId, status: "done", messages: turns(1, 7000) });
    await insertRun({
      threadId,
      status: "done",
      messages: [
        ...turns(6951, 7000),
        { id: "m7001", role: "user", content: "message 7001" },
        { id: "m7002", role: "assistant", content: "message 7002" },
      ],
    });

    const first = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 100,
    });
    expect(ids(first)).toEqual(ids({ messages: turns(6903, 7002) }));
    expect(first.nextCursor).toBe("m6903");

    // The page before m101 walks all the way back to the first message.
    const start = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 100,
      cursor: "m101",
    });
    expect(ids(start)).toEqual(ids({ messages: turns(1, 100) }));
    expect(start.nextCursor).toBeNull();
  });
});

db("a finished run that shrank on purpose", () => {
  test("an edited conversation is not resurrected from the larger run", async () => {
    const threadId = await newThread("shrunk");
    await insertRun({ threadId, status: "done", messages: turns(1, 120) });
    // A later full snapshot with the newest turns removed and one message edited in place.
    const shrunk = turns(1, 80).map((message) =>
      message.id === "m40"
        ? { ...message, content: "message 40 edited" }
        : message,
    );
    await insertRun({ threadId, status: "done", messages: shrunk });

    const first = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 50,
    });
    expect(ids(first)).toEqual(ids({ messages: turns(31, 80) }));
    expect(
      (first.messages as Row[]).find((message) => message.id === "m40")
        ?.content,
    ).toBe("message 40 edited");

    const start = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 50,
      cursor: "m31",
    });
    expect(ids(start)).toEqual(ids({ messages: turns(1, 30) }));
    expect((await walk(threadId, 50)).includes("m81")).toBe(false);
  });

  test("an id that changed between runs keeps the newest content", async () => {
    const threadId = await newThread("changed");
    await insertRun({ threadId, status: "done", messages: turns(1, 120) });
    // The window carries m100 again, with the tool result it got later.
    const changed = turns(71, 120).map((message) =>
      message.id === "m100"
        ? { ...message, role: "tool", content: "the newest tool result" }
        : message,
    );
    await insertRun({ threadId, status: "done", messages: changed });

    const page = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 50,
    });
    const hundred = (page.messages as Row[]).find(
      (message) => message.id === "m100",
    );
    expect(hundred?.content).toBe("the newest tool result");
  });
});

db("the cost of a long thread with many runs", () => {
  test("200 runs after a 7,000-message snapshot still read a page within the bound", async () => {
    const threadId = await newThread("many-runs");
    await insertRun({ threadId, status: "done", messages: turns(1, 7000) });
    for (let index = 0; index < 199; index += 1) {
      const end = 7000 + index;
      await insertRun({
        threadId,
        status: "done",
        messages: [
          ...turns(Math.max(1, end - 49), end),
          { id: `n${index}`, role: "user", content: `new ${index}` },
        ],
      });
    }

    const samples: number[] = [];
    for (let round = 0; round < 3; round += 1) {
      const started = performance.now();
      const page = await store.getThreadMessagesPage({
        threadId,
        userId,
        limit: 50,
      });
      samples.push(performance.now() - started);
      expect(ids(page).at(-1)).toBe("n198");
    }
    samples.sort((left, right) => left - right);
    const median = samples[1] ?? samples[0] ?? 0;
    console.log(`#695 200 runs / 7,000 messages: ${median.toFixed(1)} ms`);
    expect(median).toBeLessThan(2000);
  });
});

db("a window larger than the finished run it came from", () => {
  test("a short full run plus a larger tail window still reaches the first message", async () => {
    const threadId = await newThread("short-window");
    await insertRun({ threadId, status: "done", messages: turns(1, 50) });
    // The window starts at m11, so it lacks the base's first message, but it has more rows than
    // the finished run because it also carries the new turn.
    await insertRun({
      threadId,
      status: "done",
      messages: [...turns(11, 50), ...turns(51, 70)],
    });

    expect(await walk(threadId, 20)).toEqual(ids({ messages: turns(1, 70) }));
  });
});

db("an edit followed by the next turn", () => {
  for (const status of ["running", "lost"] as const) {
    test(`a ${status} turn after an edit does not resurrect the removed turns`, async () => {
      const threadId = await newThread(`edit-then-${status}`);
      await insertRun({ threadId, status: "done", messages: turns(1, 120) });
      await insertRun({ threadId, status: "done", messages: turns(1, 80) });
      await insertRun({
        threadId,
        status,
        messages: [
          ...turns(1, 80),
          { id: "m81", role: "user", content: "the next turn" },
        ],
      });

      const all = await walk(threadId, 50);
      expect(all).toEqual(ids({ messages: turns(1, 81) }));
      expect(all.includes("m100")).toBe(false);
    });
  }
});
