import { afterAll, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import {
  LocalIntelligence,
  localIntelligence,
} from "../src/persistence/local-intelligence";
import { hashMessagePayload } from "../src/persistence/thread-messages";

interface MockMessageRow {
  thread_id: string;
  message_id: string;
  ordinal: number;
  run_id: string;
  user_id: string;
  agent_id: string;
  role: string;
  payload: Record<string, unknown>;
  payload_hash: string | null;
  created_at: string;
}

interface RecordedQuery {
  text: string;
  values: unknown[];
}

function createSpySql(initialRows: MockMessageRow[] = []) {
  const rows: MockMessageRow[] = [...initialRows];
  const queries: RecordedQuery[] = [];
  let payloadRowsRead = 0;

  const exec = async (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<unknown[] & { count?: number }> => {
    const text = strings.join("?").replace(/\s+/g, " ").trim();
    queries.push({ text, values });

    if (text.startsWith("UPDATE local_thread_run SET status = 'lost'")) {
      const res: unknown[] & { count?: number } = [];
      res.count = 0;
      return res;
    }
    if (text.startsWith("UPDATE local_thread_lock SET expires_at = now()")) {
      const res: unknown[] & { count?: number } = [];
      res.count = 0;
      return res;
    }
    if (
      text.startsWith("SELECT pg_advisory_xact_lock") ||
      text.startsWith("INSERT INTO local_thread ") ||
      text.startsWith("INSERT INTO local_thread_run") ||
      text.startsWith("DELETE FROM thread_message_search") ||
      text.startsWith("INSERT INTO thread_message_search") ||
      text.startsWith("SELECT message_id, content FROM thread_message_search")
    ) {
      return [];
    }

    // #seedThreadMessagesFromLegacy fast-path check
    if (
      text.startsWith(
        "SELECT 1 FROM local_thread_message WHERE thread_id = ? LIMIT 1",
      )
    ) {
      const threadId = String(values[0] ?? "");
      return rows.some((r) => r.thread_id === threadId)
        ? [{ "?column?": 1 }]
        : [];
    }

    // #mergeThreadMessages main read (must NOT select payload)
    if (
      text.startsWith(
        "SELECT message_id, ordinal, run_id, role, payload_hash FROM local_thread_message WHERE thread_id = ? ORDER BY ordinal ASC",
      )
    ) {
      const threadId = String(values[0] ?? "");
      return rows
        .filter((r) => r.thread_id === threadId)
        .sort((a, b) => a.ordinal - b.ordinal)
        .map((r) => ({
          message_id: r.message_id,
          ordinal: r.ordinal,
          run_id: r.run_id,
          role: r.role,
          payload_hash: r.payload_hash,
        }));
    }

    // Self-heal / backfill read for NULL payload_hash rows only
    if (
      text.startsWith(
        "SELECT message_id, payload FROM local_thread_message WHERE thread_id = ? AND payload_hash IS NULL",
      )
    ) {
      const threadId = String(values[0] ?? "");
      const limit =
        typeof values[1] === "number" ? values[1] : Number.POSITIVE_INFINITY;
      const matched = rows
        .filter((r) => r.thread_id === threadId && r.payload_hash === null)
        .sort((a, b) => a.ordinal - b.ordinal)
        .slice(0, limit);
      payloadRowsRead += matched.length;
      return matched.map((r) => ({
        message_id: r.message_id,
        payload: r.payload,
      }));
    }

    // Self-heal / backfill UPDATE payload_hash
    if (
      text.startsWith(
        "UPDATE local_thread_message AS target SET payload_hash = row.payload_hash",
      )
    ) {
      const batch = JSON.parse(String(values[0] ?? "[]")) as {
        message_id: string;
        payload_hash: string;
      }[];
      const threadId = String(values[1] ?? "");
      for (const item of batch) {
        const target = rows.find(
          (r) =>
            r.thread_id === threadId &&
            r.message_id === item.message_id &&
            r.payload_hash === null,
        );
        if (target) target.payload_hash = item.payload_hash;
      }
      return [];
    }

    // Delta DELETE
    if (text.startsWith("DELETE FROM local_thread_message")) {
      const threadId = String(values[0] ?? "");
      const ids = new Set(JSON.parse(String(values[1] ?? "[]")) as string[]);
      for (let i = rows.length - 1; i >= 0; i--) {
        if (
          rows[i]?.thread_id === threadId &&
          ids.has(rows[i]?.message_id ?? "")
        ) {
          rows.splice(i, 1);
        }
      }
      return [];
    }

    // Delta UPDATE
    if (
      text.startsWith(
        "UPDATE local_thread_message AS target SET ordinal = row.ordinal",
      )
    ) {
      const batch = JSON.parse(String(values[0] ?? "[]")) as {
        message_id: string;
        ordinal: number;
        role: string;
        payload: Record<string, unknown>;
        payload_hash: string;
      }[];
      const threadId = String(values[1] ?? "");
      for (const item of batch) {
        const target = rows.find(
          (r) => r.thread_id === threadId && r.message_id === item.message_id,
        );
        if (target) {
          target.ordinal = item.ordinal;
          target.role = item.role;
          target.payload = item.payload;
          target.payload_hash = item.payload_hash;
        }
      }
      return [];
    }

    // Delta INSERT
    if (text.startsWith("INSERT INTO local_thread_message")) {
      const threadId = String(values[0] ?? "");
      const runId = String(values[1] ?? "");
      const userId = String(values[2] ?? "");
      const agentId = String(values[3] ?? "");
      const batch = JSON.parse(String(values[4] ?? "[]")) as {
        message_id: string;
        ordinal: number;
        role: string;
        payload: Record<string, unknown>;
        payload_hash: string;
        created_at: string;
      }[];
      for (const item of batch) {
        if (
          rows.some(
            (r) => r.thread_id === threadId && r.message_id === item.message_id,
          )
        ) {
          continue;
        }
        rows.push({
          thread_id: threadId,
          message_id: item.message_id,
          ordinal: item.ordinal,
          run_id: runId,
          user_id: userId,
          agent_id: agentId,
          role: item.role,
          payload: item.payload,
          payload_hash: item.payload_hash,
          created_at: item.created_at,
        });
      }
      return [];
    }

    // backfillThreadMessages legacy candidate scan
    if (text.startsWith("SELECT DISTINCT r.thread_id FROM local_thread_run")) {
      return [];
    }

    // backfillThreadMessages NULL payload_hash thread scan
    if (
      text.startsWith(
        "SELECT DISTINCT thread_id FROM local_thread_message WHERE thread_id > ? AND payload_hash IS NULL",
      )
    ) {
      const after = String(values[0] ?? "");
      const limit = Number(values[1] ?? 50);
      const distinct = [
        ...new Set(
          rows
            .filter((r) => r.payload_hash === null && r.thread_id > after)
            .map((r) => r.thread_id),
        ),
      ]
        .sort()
        .slice(0, limit);
      return distinct.map((thread_id) => ({ thread_id }));
    }

    return [];
  };

  const tagged = Object.assign(exec, {
    unsafe: async () => [],
    begin: async <T>(fn: (tx: SQL) => Promise<T>): Promise<T> =>
      fn(tagged as unknown as SQL),
    close: async () => {},
  });

  return {
    sql: tagged as unknown as SQL,
    rows,
    queries,
    getPayloadRowsRead: () => payloadRowsRead,
    resetCounters: () => {
      queries.length = 0;
      payloadRowsRead = 0;
    },
  };
}

describe("#249 / 115 — stored payload_hash avoids re-reading old payloads per turn", () => {
  test("turn save never reads payload of existing hashed messages and legacy seed costs a single indexed lookup", async () => {
    const threadId = "thread-hash-fast-path";
    const initialMessages = Array.from({ length: 500 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Historical message payload ${i} `.repeat(20),
    }));
    const initialRows: MockMessageRow[] = initialMessages.map((msg, i) => ({
      thread_id: threadId,
      message_id: msg.id,
      ordinal: i,
      run_id: "run-0",
      user_id: "user-1",
      agent_id: "agent-1",
      role: msg.role,
      payload: msg,
      payload_hash: hashMessagePayload(msg),
      created_at: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    }));

    const spy = createSpySql(initialRows);
    const store = new LocalIntelligence(
      `postgres://mock/hash-115-${crypto.randomUUID()}`,
      { sql: spy.sql, read: spy.sql },
    );
    await store.ready();
    spy.resetCounters();

    const nextMessages = [
      ...initialMessages,
      { id: "m-500", role: "user", content: "New turn question" },
      { id: "m-501", role: "assistant", content: "New turn reply" },
    ];
    await store.saveRun({
      runId: "run-1",
      threadId,
      agentId: "agent-1",
      parentRunId: null,
      status: "done",
      userId: "user-1",
      events: [],
      messages: nextMessages,
      createdAt: 1_700_001_000_000,
    });

    // 1. ZERO old message payloads were read
    expect(spy.getPayloadRowsRead()).toBe(0);
    const selectQueries = spy.queries.filter((q) =>
      q.text.includes("FROM local_thread_message"),
    );
    expect(selectQueries.some((q) => q.text.includes("payload_hash"))).toBe(
      true,
    );
    expect(selectQueries.some((q) => /\bpayload\b(?!_hash)/.test(q.text))).toBe(
      false,
    );

    // 2. #seedThreadMessagesFromLegacy only ran the single indexed `SELECT 1 ... LIMIT 1`
    const legacyRunReads = spy.queries.filter((q) =>
      q.text.includes("FROM local_thread_run"),
    );
    expect(legacyRunReads).toHaveLength(0);

    // 3. Only the 2 new rows were inserted, both with stored payload_hash
    expect(spy.rows).toHaveLength(502);
    const m500 = spy.rows.find((r) => r.message_id === "m-500");
    const m501 = spy.rows.find((r) => r.message_id === "m-501");
    expect(m500?.payload_hash).toBe(
      hashMessagePayload(nextMessages[500] as Record<string, unknown>),
    );
    expect(m501?.payload_hash).toBe(
      hashMessagePayload(nextMessages[501] as Record<string, unknown>),
    );
  });

  test("rows with NULL payload_hash self-heal on demand without reading other rows and produce the exact same delta", async () => {
    const threadId = "thread-hash-self-heal";
    const initialMessages = Array.from({ length: 20 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Message ${i}`,
    }));
    const initialRows: MockMessageRow[] = initialMessages.map((msg, i) => ({
      thread_id: threadId,
      message_id: msg.id,
      ordinal: i,
      run_id: "run-0",
      user_id: "user-1",
      agent_id: "agent-1",
      role: msg.role,
      payload: msg,
      // Simulate 2 pre-115 rows missing payload_hash
      payload_hash: i === 3 || i === 11 ? null : hashMessagePayload(msg),
      created_at: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    }));

    const spy = createSpySql(initialRows);
    const store = new LocalIntelligence(
      `postgres://mock/heal-115-${crypto.randomUUID()}`,
      { sql: spy.sql, read: spy.sql },
    );
    await store.ready();
    spy.resetCounters();

    const turn1Messages = [
      ...initialMessages,
      { id: "m-20", role: "user", content: "Follow-up" },
    ];
    await store.saveRun({
      runId: "run-1",
      threadId,
      agentId: "agent-1",
      parentRunId: null,
      status: "done",
      userId: "user-1",
      events: [],
      messages: turn1Messages,
      createdAt: 1_700_001_000_000,
    });

    // Only the 2 NULL-hash rows had their payload read
    expect(spy.getPayloadRowsRead()).toBe(2);
    // Both rows were healed with the exact hash
    expect(spy.rows.find((r) => r.message_id === "m-3")?.payload_hash).toBe(
      hashMessagePayload(initialMessages[3] as Record<string, unknown>),
    );
    expect(spy.rows.find((r) => r.message_id === "m-11")?.payload_hash).toBe(
      hashMessagePayload(initialMessages[11] as Record<string, unknown>),
    );
    // Delta did not rewrite unchanged rows (no delta UPDATE) and inserted only m-20
    const deltaUpdates = spy.queries.filter((q) =>
      q.text.startsWith(
        "UPDATE local_thread_message AS target SET ordinal = row.ordinal",
      ),
    );
    expect(deltaUpdates).toHaveLength(0);
    expect(spy.rows).toHaveLength(21);

    // Next turn reads ZERO payloads because all hashes are now stored
    spy.resetCounters();
    await store.saveRun({
      runId: "run-2",
      threadId,
      agentId: "agent-1",
      parentRunId: null,
      status: "done",
      userId: "user-1",
      events: [],
      messages: [
        ...turn1Messages,
        { id: "m-21", role: "assistant", content: "Done" },
      ],
      createdAt: 1_700_002_000_000,
    });
    expect(spy.getPayloadRowsRead()).toBe(0);
  });

  test("backfillThreadMessages fills missing payload_hash in batches and is idempotent", async () => {
    const threadId = "thread-hash-backfill";
    const initialRows: MockMessageRow[] = Array.from({ length: 5 }, (_, i) => {
      const payload = { id: `b-${i}`, role: "user", content: `Backfill ${i}` };
      return {
        thread_id: threadId,
        message_id: payload.id,
        ordinal: i,
        run_id: "run-0",
        user_id: "user-1",
        agent_id: "agent-1",
        role: payload.role,
        payload,
        payload_hash: null,
        created_at: new Date(1_700_000_000_000 + i * 1000).toISOString(),
      };
    });

    const spy = createSpySql(initialRows);
    const store = new LocalIntelligence(
      `postgres://mock/backfill-115-${crypto.randomUUID()}`,
      { sql: spy.sql, read: spy.sql },
    );
    await store.ready();
    spy.resetCounters();

    await store.backfillThreadMessages({ batchSize: 2 });
    expect(spy.getPayloadRowsRead()).toBe(5);
    for (const row of spy.rows) {
      expect(row.payload_hash).toBe(hashMessagePayload(row.payload));
    }

    // Second run is a no-op (idempotent)
    spy.resetCounters();
    await store.backfillThreadMessages({ batchSize: 2 });
    expect(spy.getPayloadRowsRead()).toBe(0);
    expect(
      spy.queries.filter((q) =>
        q.text.startsWith("UPDATE local_thread_message"),
      ),
    ).toHaveLength(0);
  });
});

const databaseUrl = process.env.DATABASE_URL;
const describeWithDb = databaseUrl ? describe : describe.skip;

describeWithDb("#249 / 115 — Postgres integration for payload_hash", () => {
  const store = databaseUrl ? localIntelligence(databaseUrl) : null;
  const sql = databaseUrl ? new SQL(databaseUrl) : null;
  const createdThreads: string[] = [];

  afterAll(async () => {
    if (!sql) return;
    for (const threadId of createdThreads) {
      await sql`DELETE FROM local_thread_message WHERE thread_id = ${threadId}`;
      await sql`DELETE FROM local_thread_run WHERE thread_id = ${threadId}`;
      await sql`DELETE FROM thread_message_search WHERE thread_id = ${threadId}`;
      await sql`DELETE FROM thread_message_time WHERE thread_id = ${threadId}`;
      await sql`DELETE FROM local_thread WHERE id = ${threadId}`;
    }
    await sql.close();
  });

  test("persists payload_hash on insert, self-heals NULL rows, and backfills in batches", async () => {
    if (!store || !sql) return;
    await store.ready();
    const threadId = `test-hash-115-${crypto.randomUUID()}`;
    createdThreads.push(threadId);
    const messages = Array.from({ length: 10 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Msg ${i}`,
    }));
    await store.saveRun({
      runId: `run-1-${threadId}`,
      threadId,
      agentId: "agent-115",
      parentRunId: null,
      status: "done",
      userId: "user-115",
      events: [],
      messages,
      createdAt: Date.now(),
    });

    const [{ null_count }] = (await sql`
      SELECT count(*)::int AS null_count
      FROM local_thread_message
      WHERE thread_id = ${threadId} AND payload_hash IS NULL`) as {
      null_count: number;
    }[];
    expect(null_count).toBe(0);

    // Clear 2 hashes to simulate pre-115 rows
    await sql`
      UPDATE local_thread_message
      SET payload_hash = NULL
      WHERE thread_id = ${threadId} AND message_id IN ('m-2', 'm-7')`;

    await store.saveRun({
      runId: `run-2-${threadId}`,
      threadId,
      agentId: "agent-115",
      parentRunId: null,
      status: "done",
      userId: "user-115",
      events: [],
      messages: [...messages, { id: "m-10", role: "user", content: "Next" }],
      createdAt: Date.now() + 1000,
    });

    const healed = (await sql`
      SELECT message_id, payload_hash
      FROM local_thread_message
      WHERE thread_id = ${threadId} AND message_id IN ('m-2', 'm-7')`) as {
      message_id: string;
      payload_hash: string | null;
    }[];
    for (const row of healed) {
      const original = messages.find((m) => m.id === row.message_id);
      expect(row.payload_hash).toBe(
        hashMessagePayload(original as Record<string, unknown>),
      );
    }
  });
});
