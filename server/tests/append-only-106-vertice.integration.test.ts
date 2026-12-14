import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { SQL } from "bun";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createReactions } from "../src/channels/reactions";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #249, slice 2: append-only messages proved against a real PostgreSQL.
 *
 * WHAT THIS PINS. A conversation that lived only as `local_thread_run.messages` snapshots must read
 * exactly the same before, while and after the background migration: same ids, order, payloads
 * (including attachments), clocks, reactions and the "mark unread" pointer. A turn that arrives
 * before the migration reaches its thread must not lose the beginning of the conversation. And the
 * mandatory rule for this release: NO old snapshot is ever deleted.
 *
 * KILLED MIGRATION. A backfill process is killed in the middle, a second process runs at the same
 * time, and the restarted server finishes the job: no duplicates and no lost messages.
 *
 * PARTIAL WINDOWS, EDITS AND DELETIONS. A running turn that was given only the tail, a context
 * window that lost the beginning, an edited message, a deleted message, an error turn with no
 * messages, a handoff between Bots and an internal marker: the append-only store keeps the history
 * whole and `/messages` still hides what the model wrote for itself.
 */
const databaseUrl = testDatabaseUrl();
const sql = new SQL(databaseUrl);
const database = createDatabase(databaseUrl, TEST_POOL);
const store = new LocalIntelligence(databaseUrl);
const channelStore = createChannelStore(
  database,
  createAgentProfileStore(
    database,
    new URL("https://managed.example.test/ag-ui"),
  ),
  createThreadIdentity("append-only-106"),
);
const reactions = createReactions(database);
const prefix = `append106-${randomUUID()}`;
const userId = `${prefix}-user`;
const agentA = `${prefix}-agent-a`;
const agentB = `${prefix}-agent-b`;
const createdChannels: string[] = [];

const message = (index: number, extra: Record<string, unknown> = {}) => ({
  id: `m${index}`,
  role: index % 2 === 0 ? "user" : "assistant",
  content: `message ${index}`,
  ...extra,
});

const ids = (messages: unknown[]) =>
  messages.map((item) => (item as { id: string }).id);

async function insertUser(id: string) {
  await sql`
    INSERT INTO users (id, email, name)
    VALUES (${id}, ${`${id}@example.test`}, ${`Person ${id.slice(-6)}`})`;
}

async function insertThread(threadId: string, at: Date, agentId = agentA) {
  await sql`
    INSERT INTO local_thread (id, user_id, agent_id, name, created_at, updated_at, last_run_at)
    VALUES (${threadId}, ${userId}, ${agentId}, ${`Thread ${threadId.slice(-6)}`}, ${at}, ${at}, ${at})`;
}

async function insertRun(params: {
  threadId: string;
  runId: string;
  agentId?: string;
  status?: string;
  messages: unknown[];
  at: Date;
}) {
  await sql`
    INSERT INTO local_thread_run
      (run_id, thread_id, agent_id, status, events, messages, created_at)
    VALUES (
      ${params.runId},
      ${params.threadId},
      ${params.agentId ?? agentA},
      ${params.status ?? "done"},
      '[]'::jsonb,
      ${JSON.stringify(params.messages)}::text::jsonb,
      ${params.at}
    )`;
}

async function readWhole(threadId: string) {
  const page = await store.getThreadMessages({ threadId, userId });
  return page.messages;
}

async function readAllPages(threadId: string, limit = 25) {
  const collected: unknown[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 200; guard++) {
    const page = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit,
      ...(cursor === undefined ? {} : { cursor }),
    });
    collected.unshift(...page.messages);
    if (page.nextCursor === null) return collected;
    cursor = page.nextCursor;
  }
  throw new Error("pagination did not reach the start");
}

async function rowCount(threadId: string) {
  const [row] = (await sql`
    SELECT count(*)::int AS count FROM local_thread_message
    WHERE thread_id = ${threadId}`) as { count: number }[];
  return row.count;
}

async function snapshotBytes(threadId: string) {
  const [row] = (await sql`
    SELECT coalesce(sum(pg_column_size(messages)), 0)::bigint AS bytes
    FROM local_thread_run WHERE thread_id = ${threadId}`) as {
    bytes: string;
  }[];
  return Number(row.bytes);
}

async function oldSnapshots(threadId: string) {
  const rows = (await sql`
    SELECT run_id, messages FROM local_thread_run
    WHERE thread_id = ${threadId} ORDER BY seq ASC`) as {
    run_id: string;
    messages: unknown;
  }[];
  return rows;
}

beforeAll(async () => {
  await store.ready();
  await insertUser(userId);
});

afterAll(async () => {
  const threads = (await sql`
    SELECT id FROM local_thread WHERE user_id = ${userId}`) as { id: string }[];
  for (const thread of threads) {
    await sql`DELETE FROM local_thread_message WHERE thread_id = ${thread.id}`;
    await sql`DELETE FROM local_thread_run WHERE thread_id = ${thread.id}`;
    await sql`DELETE FROM thread_message_search WHERE thread_id = ${thread.id}`;
    await sql`DELETE FROM thread_message_time WHERE thread_id = ${thread.id}`;
    await sql`DELETE FROM message_reactions WHERE thread_id = ${thread.id}`;
  }
  for (const channelId of createdChannels) {
    await sql`DELETE FROM intelligence_channel_mappings WHERE channel_id = ${channelId}`;
    await sql`DELETE FROM channel_memberships WHERE channel_id = ${channelId}`;
    await sql`DELETE FROM channels WHERE id = ${channelId}`;
  }
  await sql`DELETE FROM local_thread WHERE user_id = ${userId}`;
  await sql`DELETE FROM users WHERE id = ${userId}`;
  await store.close();
  await sql.close();
  await database.$client.close();
});

describe("a legacy conversation before, during and after the backfill", () => {
  const threadId = `${prefix}-legacy`;
  const channelId = `${prefix}-channel`;
  const startedAt = new Date("2026-12-01T10:00:00.000Z");
  const secondRunAt = new Date("2026-12-01T11:00:00.000Z");
  const messages = Array.from({ length: 120 }, (_, index) => {
    if (index === 3)
      return message(index, {
        attachments: [
          {
            id: "att-planilha",
            name: "custos.xlsx",
            mediaType:
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            size: 18_432,
          },
        ],
      });
    if (index === 77)
      return message(index, {
        content: [
          { type: "text", text: "veja o gráfico" },
          { type: "image", source: { type: "url", value: "/api/a/77" } },
        ],
      });
    return message(index);
  });
  let beforeTimes: Record<string, string> = {};
  let readPointer: string | null = null;

  beforeAll(async () => {
    await insertThread(threadId, startedAt);
    await insertRun({
      threadId,
      runId: `${threadId}-run-1`,
      messages: messages.slice(0, 60),
      at: startedAt,
    });
    await insertRun({
      threadId,
      runId: `${threadId}-run-2`,
      messages,
      at: secondRunAt,
    });
    await sql`
      INSERT INTO thread_message_time (thread_id, message_id, at, source)
      VALUES
        (${threadId}, ${"m2"}, ${"2026-12-01T10:00:01.000Z"}, 'server'),
        (${threadId}, ${"m120"}, ${"2026-12-01T11:00:01.000Z"}, 'server')`;
    await sql`
      INSERT INTO message_reactions (thread_id, message_id, user_id, emoji)
      VALUES (${threadId}, ${"m3"}, ${userId}, ${"👍"})`;
    await sql`
      INSERT INTO channels (id, name, description, last_message_at)
      VALUES (${channelId}, ${"legacy"}, ${"legacy channel"}, ${secondRunAt})`;
    await sql`
      INSERT INTO channel_memberships (channel_id, user_id)
      VALUES (${channelId}, ${userId})`;
    await sql`
      INSERT INTO intelligence_channel_mappings (user_id, channel_id, thread_id)
      VALUES (${userId}, ${channelId}, ${threadId})`;
  });

  test("reads identically before the backfill, old snapshots included", async () => {
    expect(await readWhole(threadId)).toEqual(messages);
    expect(await readAllPages(threadId)).toEqual(messages);
    const whole = await store.getThreadMessages({ threadId, userId });
    beforeTimes = whole.messageTimes;
    expect(beforeTimes).toEqual({
      m2: "2026-12-01T10:00:01.000Z",
      m120: "2026-12-01T11:00:01.000Z",
    });

    const snippets = new Map(
      messages.map((item) => [item.id, String(item.content)]),
    );
    const notes = await reactions.unsaid(
      { kind: "thread", threadId },
      (messageId) => snippets.get(messageId),
    );
    expect(notes.map((note) => note.emoji)).toEqual(["👍"]);
    expect(await reactions.hasMessage({ kind: "thread", threadId }, "m3")).toBe(
      true,
    );
    expect(
      await reactions.hasMessage({ kind: "thread", threadId }, "not-here"),
    ).toBe(false);

    expect(
      await channelStore.markThreadUnreadFrom(userId, threadId, "m40"),
    ).toBe(true);
    const [membership] = (await sql`
      SELECT last_read_at FROM channel_memberships
      WHERE channel_id = ${channelId} AND user_id = ${userId}`) as {
      last_read_at: Date;
    }[];
    readPointer = membership.last_read_at.toISOString();
    // The first run that carried m40 is the one that started at 10:00; the pointer is a
    // microsecond before it, never the later run's clock.
    expect(readPointer).toBe("2026-12-01T09:59:59.999Z");
  });

  test("reads identically while and after the background backfill; snapshots stay untouched", async () => {
    const backfill = store.backfillThreadMessages({ batchSize: 1 });
    const during = [
      await readAllPages(threadId),
      await readAllPages(threadId, 7),
      await readWhole(threadId),
    ];
    await backfill;

    for (const read of during) expect(read).toEqual(messages);
    expect(await readWhole(threadId)).toEqual(messages);
    expect(await readAllPages(threadId)).toEqual(messages);
    const after = await store.getThreadMessages({ threadId, userId });
    expect(after.messageTimes).toEqual(beforeTimes);

    expect(await rowCount(threadId)).toBe(120);
    const rows = (await sql`
      SELECT message_id, ordinal FROM local_thread_message
      WHERE thread_id = ${threadId} ORDER BY ordinal ASC`) as {
      message_id: string;
      ordinal: number;
    }[];
    expect(rows.map((row) => row.message_id)).toEqual(ids(messages));
    expect(rows.map((row) => row.ordinal)).toEqual(
      Array.from({ length: 120 }, (_, index) => index),
    );

    // The mandatory rule of this release: the old snapshots are still byte-for-byte there.
    const snapshots = await oldSnapshots(threadId);
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0]?.messages).toEqual(messages.slice(0, 60));
    expect(snapshots[1]?.messages).toEqual(messages);

    const snippets = new Map(
      messages.map((item) => [item.id, String(item.content)]),
    );
    const notes = await reactions.unsaid(
      { kind: "thread", threadId },
      (messageId) => snippets.get(messageId),
    );
    expect(notes.map((note) => note.emoji)).toEqual(["👍"]);
    expect(await reactions.hasMessage({ kind: "thread", threadId }, "m3")).toBe(
      true,
    );

    await channelStore.markThreadUnreadFrom(userId, threadId, "m40");
    const [membership] = (await sql`
      SELECT last_read_at FROM channel_memberships
      WHERE channel_id = ${channelId} AND user_id = ${userId}`) as {
      last_read_at: Date;
    }[];
    expect(membership.last_read_at.toISOString()).toBe(readPointer);
  });

  test("a second backfill changes nothing", async () => {
    const before = await rowCount(threadId);
    const second = await store.backfillThreadMessages({ batchSize: 25 });
    expect(second.messagesInserted).toBe(0);
    expect(await rowCount(threadId)).toBe(before);
    expect(await readWhole(threadId)).toEqual(messages);
  });
  test("a newest partial window does not shorten the conversation", async () => {
    const threadId = `${prefix}-legacy-partial`;
    const full = Array.from({ length: 40 }, (_, index) => message(index));
    const partial = [
      ...full.slice(35),
      { id: "m40", role: "user", content: "new question" },
      { id: "m41", role: "assistant", content: "new answer" },
    ];
    await insertThread(threadId, new Date("2026-12-06T08:00:00.000Z"));
    await insertRun({
      threadId,
      runId: `${threadId}-full`,
      messages: full,
      at: new Date("2026-12-06T08:00:00.000Z"),
    });
    await insertRun({
      threadId,
      runId: `${threadId}-window`,
      messages: partial,
      at: new Date("2026-12-06T09:00:00.000Z"),
    });

    const before = await readAllPages(threadId);
    expect(ids(before)).toEqual([...full.map((item) => item.id), "m40", "m41"]);

    await store.backfillThreadMessages({ batchSize: 5 });
    expect(ids(await readAllPages(threadId))).toEqual(ids(before));
    expect(await rowCount(threadId)).toBe(42);
  });
});

describe("a legacy conversation keeps the pinned page while scrolling", () => {
  test("an edit removes the current message but page 2 still comes from the snapshot page 1 named", async () => {
    const threadId = `${prefix}-legacy-pinned`;
    const at = new Date("2026-12-06T09:00:00.000Z");
    const messages = Array.from({ length: 120 }, (_, index) => message(index));
    await insertThread(threadId, at);
    await insertRun({
      threadId,
      runId: `${threadId}-run`,
      messages,
      at,
    });
    await store.backfillThreadMessages({ batchSize: 20 });

    const page1 = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 30,
    });
    expect(ids(page1.messages)).toEqual(
      Array.from({ length: 30 }, (_, index) => `m${90 + index}`),
    );
    expect(page1.nextCursor).toBe("m90");
    expect(page1.snapshot).not.toBeNull();

    // An edit while the person scrolls: the current conversation now ends at m9.
    await store.saveRun({
      runId: `${threadId}-edit`,
      threadId,
      agentId: agentA,
      parentRunId: null,
      status: "done",
      userId,
      events: [],
      messages: messages.slice(0, 10),
      createdAt: Date.now(),
    });
    expect(await readWhole(threadId)).toEqual(messages.slice(0, 10));

    const page2 = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 30,
      cursor: "m90",
      snapshot: page1.snapshot as number,
    });
    expect(ids(page2.messages)).toEqual(
      Array.from({ length: 30 }, (_, index) => `m${60 + index}`),
    );
    expect(page2.snapshot).toBe(page1.snapshot);
    expect(page2.nextCursor).toBe("m60");
  });
});

describe("a live turn that arrives before the migration", () => {
  test("seeds the old conversation before appending and never loses the beginning", async () => {
    const threadId = `${prefix}-live-during`;
    const at = new Date("2026-12-02T09:00:00.000Z");
    const legacy = Array.from({ length: 40 }, (_, index) => message(index));
    await insertThread(threadId, at);
    await insertRun({
      threadId,
      runId: `${threadId}-legacy`,
      messages: legacy,
      at,
    });

    const newUser = message(40);
    const newAnswer = message(41);
    const tail = [...legacy.slice(-5), newUser];
    await store.saveRun({
      runId: `${threadId}-run-live`,
      threadId,
      agentId: agentA,
      parentRunId: null,
      status: "running",
      userId,
      events: [],
      messages: tail,
      createdAt: Date.now(),
    });
    // A context window that only had the tail must not have removed the first 35 messages.
    expect(await readWhole(threadId)).toEqual([...legacy, newUser]);

    await store.saveRun({
      runId: `${threadId}-run-live`,
      threadId,
      agentId: agentA,
      parentRunId: null,
      status: "done",
      userId,
      events: [],
      messages: [...legacy, newUser, newAnswer],
      createdAt: Date.now() + 1000,
    });
    expect(await readWhole(threadId)).toEqual([...legacy, newUser, newAnswer]);
    expect(await readAllPages(threadId, 13)).toEqual([
      ...legacy,
      newUser,
      newAnswer,
    ]);
    expect(await rowCount(threadId)).toBe(42);
    expect((await oldSnapshots(threadId))[0]?.messages).toEqual(legacy);

    await store.backfillThreadMessages({ batchSize: 10 });
    expect(await rowCount(threadId)).toBe(42);
    expect(await readWhole(threadId)).toEqual([...legacy, newUser, newAnswer]);
  });
});

describe("crash, concurrency and restart of the migration", () => {
  const killed: string[] = [];
  const concurrent: string[] = [];

  const createLegacySet = async (
    count: number,
    messagesPerThread: number,
    tag: string,
  ) => {
    const created: string[] = [];
    for (let index = 0; index < count; index++) {
      const threadId = `${prefix}-${tag}-${String(index).padStart(4, "0")}`;
      created.push(threadId);
      await insertThread(threadId, new Date("2026-12-03T08:00:00.000Z"));
      await insertRun({
        threadId,
        runId: `${threadId}-run`,
        messages: Array.from({ length: messagesPerThread }, (_, item) =>
          message(item),
        ),
        at: new Date("2026-12-03T08:00:00.000Z"),
      });
    }
    return created;
  };

  test("a killed process is resumed by the restarted server with no duplicates", async () => {
    killed.push(...(await createLegacySet(400, 20, "kill")));
    const entry = new URL(
      "../src/persistence/local-intelligence.ts",
      import.meta.url,
    ).pathname;
    const script = `
      const { localIntelligence } = await import(${JSON.stringify(entry)});
      const store = localIntelligence(process.env.DATABASE_URL);
      const result = await store.backfillThreadMessages({ batchSize: 1 });
      console.log(JSON.stringify(result));
    `;
    const child = Bun.spawn(["bun", "-e", script], {
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdout: "pipe",
      stderr: "pipe",
    });
    /*
     * Kill it while it is really in the middle: wait until at least one thread committed and at
     * least one is still untouched. On a slow or busy machine the startup alone can take longer
     * than a fixed sleep, so the window is polled instead.
     */
    let partial = 0;
    for (let attempt = 0; attempt < 200; attempt++) {
      await Bun.sleep(25);
      const [row] = (await sql`
        SELECT count(DISTINCT thread_id)::int AS threads
        FROM local_thread_message WHERE thread_id LIKE ${`${prefix}-kill-%`}`) as {
        threads: number;
      }[];
      partial = row.threads;
      if (partial > 0 && partial < killed.length) break;
      if (partial >= killed.length) break;
    }
    child.kill("SIGKILL");
    await child.exited;

    // The kill landed while the job was running: some threads committed, many had not.
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(killed.length);

    const resumed = await store.backfillThreadMessages({ batchSize: 3 });
    expect(resumed.messagesInserted).toBeGreaterThan(0);
    for (const threadId of killed) {
      expect(await rowCount(threadId)).toBe(20);
      expect(ids(await readWhole(threadId))).toEqual(
        Array.from({ length: 20 }, (_, index) => `m${index}`),
      );
    }
  }, 120_000);

  test("two backfills at the same time do not duplicate anything", async () => {
    concurrent.push(...(await createLegacySet(40, 20, "concurrent")));
    const entry = new URL(
      "../src/persistence/local-intelligence.ts",
      import.meta.url,
    ).pathname;
    const script = `
      const { localIntelligence } = await import(${JSON.stringify(entry)});
      const store = localIntelligence(process.env.DATABASE_URL);
      const result = await store.backfillThreadMessages({ batchSize: 5 });
      console.log("RESULT " + JSON.stringify(result));
      await store.close();
    `;
    const spawn = () =>
      Bun.spawn(["bun", "-e", script], {
        cwd: join(import.meta.dir, ".."),
        env: { ...process.env, DATABASE_URL: databaseUrl },
        stdout: "pipe",
        stderr: "pipe",
      });
    const left = spawn();
    const right = spawn();
    const [leftOut, rightOut] = await Promise.all([
      new Response(left.stdout).text(),
      new Response(right.stdout).text(),
    ]);
    const [leftCode, rightCode] = await Promise.all([
      left.exited,
      right.exited,
    ]);
    expect(leftCode).toBe(0);
    expect(rightCode).toBe(0);
    const inserted = [leftOut, rightOut].map((output) => {
      const line = output
        .split("\n")
        .find((candidate) => candidate.startsWith("RESULT "));
      return (
        (
          JSON.parse(line?.slice("RESULT ".length) ?? "{}") as {
            messagesInserted?: number;
          }
        ).messagesInserted ?? 0
      );
    });
    expect(inserted[0] + inserted[1]).toBe(concurrent.length * 20);
    for (const threadId of concurrent) {
      expect(await rowCount(threadId)).toBe(20);
      expect(await readWhole(threadId)).toHaveLength(20);
    }
  });
});

describe("windows, edits, deletions, errors and handoffs", () => {
  const threadId = `${prefix}-lifecycle`;
  const base = Array.from({ length: 30 }, (_, index) => message(index));

  beforeAll(async () => {
    await insertThread(threadId, new Date("2026-12-04T08:00:00.000Z"));
  });

  const turn = async (status: string, messages: unknown[], agentId = agentA) =>
    store.saveRun({
      runId: `${threadId}-${randomUUID()}`,
      threadId,
      agentId,
      parentRunId: null,
      status,
      userId,
      events: [],
      messages,
      createdAt: Date.now(),
    });

  test("a partial window and a tail-only running turn keep the beginning", async () => {
    await turn("running", base.slice(-4));
    await turn("done", base);
    expect(await readWhole(threadId)).toEqual(base);

    const tailTurn = [...base.slice(-3), message(30)];
    await turn("running", tailTurn);
    expect(await readWhole(threadId)).toEqual([...base, message(30)]);
    await turn("done", [...base, message(30), message(31)]);
    expect(await readWhole(threadId)).toEqual([
      ...base,
      message(30),
      message(31),
    ]);
  });

  test("an edit replaces the payload and leaves the old snapshot readable", async () => {
    const current = (await readWhole(threadId)) as Array<{
      id: string;
      content: string;
    }>;
    const edited = current.map((item) =>
      item.id === "m10" ? { ...item, content: "edited in place" } : item,
    );
    await turn("done", edited);
    const whole = (await readWhole(threadId)) as Array<{
      id: string;
      content: string;
    }>;
    expect(whole.find((item) => item.id === "m10")?.content).toBe(
      "edited in place",
    );
    expect(whole).toHaveLength(32);
    expect(await rowCount(threadId)).toBe(32);
  });

  test("deleting a message removes exactly that message, and 'refazer' replaces the answer", async () => {
    const without20 = (
      (await readWhole(threadId)) as Array<{ id: string; content: string }>
    ).filter((item) => item.id !== "m20");
    await turn("done", without20);
    const afterDelete = (await readWhole(threadId)) as Array<{
      id: string;
      content: string;
    }>;
    expect(afterDelete).toHaveLength(31);
    expect(afterDelete.some((item) => item.id === "m20")).toBe(false);

    // "Refazer": the last assistant answer is replaced by a new one in the same position.
    const redone = afterDelete
      .filter((item) => item.id !== "m31")
      .concat({ id: "m31-redo", role: "assistant", content: "nova resposta" });
    await turn("done", redone);
    const afterRedo = (await readWhole(threadId)) as Array<{ id: string }>;
    expect(afterRedo).toHaveLength(31);
    expect(afterRedo.at(-1)?.id).toBe("m31-redo");
    expect(afterRedo.some((item) => item.id === "m31")).toBe(false);
  });

  test("an error or lost turn with no messages does not wipe the conversation", async () => {
    const before = await readWhole(threadId);
    await turn("error", []);
    expect(await readWhole(threadId)).toEqual(before);
    await turn("lost", []);
    expect(await readWhole(threadId)).toEqual(before);
    expect(await rowCount(threadId)).toBe(before.length);
  });

  test("a finished turn with no messages, or with none of the stored ones, never wipes the conversation", async () => {
    const before = await readWhole(threadId);
    expect(before.length).toBeGreaterThan(0);
    await turn("done", []);
    expect(await readWhole(threadId)).toEqual(before);
    // A screen whose history never loaded sends only the new message, and the turn ends `done`.
    const alone = [message(900), message(901)];
    await turn("done", alone);
    expect(await readWhole(threadId)).toEqual([...before, ...alone]);
    await turn("done", before);
    expect(await readWhole(threadId)).toEqual(before);
  });

  test("a handoff between Bots keeps order and hides the instructions written for the model", async () => {
    const before = await readWhole(threadId);
    const handoff = {
      id: "internal:handoff-1",
      role: "user",
      content:
        "You asked the Researcher; it never answered. Say this in your own words.",
    };
    const afterHandoff = [
      ...before,
      handoff,
      { id: "m32", role: "assistant", content: "resposta do segundo Bot" },
    ];
    await turn("done", afterHandoff, agentB);

    const read = await readWhole(threadId);
    expect(read).toEqual([
      ...before,
      { id: "m32", role: "assistant", content: "resposta do segundo Bot" },
    ]);
    expect(await readAllPages(threadId, 9)).toEqual(read);
    // Still stored: only the reader hides it.
    expect(
      (await sql`
        SELECT count(*)::int AS count FROM local_thread_message
        WHERE thread_id = ${threadId} AND message_id = ${"internal:handoff-1"}`) as {
        count: number;
      }[],
    ).toEqual([{ count: 1 }]);
    const runs = await store.loadRuns(threadId);
    const last = runs.at(-1);
    expect(ids(last?.messages ?? [])).toContain("m32");
  });
});

describe("measurement: 500 messages before and after", () => {
  test("per-turn time and stored bytes stay linear", async () => {
    const threadId = `${prefix}-measure`;
    await insertThread(threadId, new Date("2026-12-05T08:00:00.000Z"));
    const cumulative: Array<Record<string, unknown>> = [];
    const turnTimes: number[] = [];
    for (let index = 0; index < 250; index++) {
      cumulative.push(
        {
          id: `measure-${index}-u`,
          role: "user",
          content: `Pergunta ${index} com um texto de tamanho realista para medir a escrita.`,
        },
        {
          id: `measure-${index}-a`,
          role: "assistant",
          content: `Resposta ${index} com outro texto de tamanho realista para medir a escrita.`,
        },
      );
      const started = performance.now();
      await store.saveRun({
        runId: `${threadId}-run-${index}`,
        threadId,
        agentId: agentA,
        parentRunId: null,
        status: "done",
        userId,
        events: [],
        messages: [...cumulative],
        createdAt: Date.now() + index,
      });
      turnTimes.push(performance.now() - started);
    }
    const pageStarted = performance.now();
    await store.getThreadMessagesPage({ threadId, userId, limit: 50 });
    const pageMs = performance.now() - pageStarted;
    const wholeStarted = performance.now();
    await store.getThreadMessages({ threadId, userId });
    const wholeMs = performance.now() - wholeStarted;

    const [row] = (await sql`
      SELECT
        (SELECT count(*)::int FROM local_thread_message WHERE thread_id = ${threadId}) AS rows,
        (SELECT coalesce(sum(pg_column_size(payload)), 0)::bigint
           FROM local_thread_message WHERE thread_id = ${threadId}) AS payload_bytes`) as {
      rows: number;
      payload_bytes: string;
    }[];
    expect(row.rows).toBe(500);
    // New runs write an empty snapshot; only the empty JSON array itself remains per run.
    expect(await snapshotBytes(threadId)).toBeLessThan(2_000);
    // 250 turns writing 2 messages each: the stored payload is the conversation, once.
    expect(Number(row.payload_bytes)).toBeLessThan(80_000);
    expect(Math.max(...turnTimes)).toBeLessThan(5_000);
    console.log(
      JSON.stringify({
        type: "append-only-106-measure",
        messages: 500,
        turns: 250,
        firstPageMs: Number(pageMs.toFixed(2)),
        wholeHistoryMs: Number(wholeMs.toFixed(2)),
        totalTurnMs: Number(turnTimes.reduce((a, b) => a + b, 0).toFixed(2)),
        maxTurnMs: Number(Math.max(...turnTimes).toFixed(2)),
        payloadBytes: Number(row.payload_bytes),
        snapshotBytes: await snapshotBytes(threadId),
      }),
    );
  }, 60_000);
});
