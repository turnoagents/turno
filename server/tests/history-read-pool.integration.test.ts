/**
 * A history page answers while runs are writing (#699).
 *
 * The run's save upserts the whole snapshot and diffs the search copy. Those writes and the read
 * behind a conversation screen used one five-connection pool: with five saves in flight the page
 * waited for a slot and took seconds, and the app gave up at 15 s. The read now has its own pool,
 * so this asserts it comes back in under a second next to the writers.
 *
 * Skipped with the rest of the integration suite when there is no disposable PostgreSQL.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { testDatabaseUrlFrom } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured
  ? testDatabaseUrlFrom({ TEST_DATABASE_URL: configured })
  : undefined;
const db = databaseUrl ? describe : describe.skip;

const messages = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    content: `${prefix} message ${index} `.repeat(20),
  }));

db("history read while runs save", () => {
  const stores: LocalIntelligence[] = [];

  afterAll(async () => {
    await Promise.allSettled(stores.map((store) => store.close()));
  });

  test("a 7,000-message page answers in under a second with five runs writing", async () => {
    if (!databaseUrl) return;
    const store = new LocalIntelligence(databaseUrl);
    stores.push(store);
    await store.ready();
    const threadId = `history-pool-${randomUUID()}`;
    const userId = `history-pool-user-${randomUUID()}`;
    await store.saveRun({
      runId: `history-pool-base-${randomUUID()}`,
      threadId,
      userId,
      agentId: "agent-history-pool",
      parentRunId: null,
      status: "done",
      events: [],
      messages: messages(7_000, "history-pool"),
      createdAt: Date.now(),
    });

    let writing = true;
    const live = messages(1_000, "history-pool-live");
    const writers = Array.from({ length: 5 }, async (_, index) => {
      while (writing) {
        await store.saveRun({
          runId: `history-pool-live-${index}`,
          threadId: `history-pool-live-thread-${index}`,
          userId,
          agentId: "agent-history-pool",
          parentRunId: null,
          status: "running",
          events: [],
          messages: live,
          createdAt: Date.now(),
        });
      }
    });
    await Bun.sleep(300);
    const started = performance.now();
    const page = await store.getThreadMessagesPage({
      threadId,
      userId,
      limit: 50,
    });
    const elapsed = performance.now() - started;
    writing = false;
    await Promise.allSettled(writers);

    expect(page.messages.length).toBe(50);
    expect(elapsed).toBeLessThan(1_000);
  }, 30_000);

  test("a read waits for its own conversation's write, and not for another's", async () => {
    if (!databaseUrl) return;
    const store = new LocalIntelligence(databaseUrl);
    stores.push(store);
    await store.ready();
    const sql = postgres(databaseUrl, { max: 1 });
    const userId = `history-order-user-${randomUUID()}`;
    const threadA = `history-order-a-${randomUUID()}`;
    const threadB = `history-order-b-${randomUUID()}`;
    const runA = `history-order-run-a-${randomUUID()}`;
    const runB = `history-order-run-b-${randomUUID()}`;
    const first = { id: "a-1", role: "user", content: "first" };
    const second = { id: "a-2", role: "assistant", content: "second" };
    const save = (threadId: string, runId: string, messages: object[]) =>
      store.saveRun({
        runId,
        threadId,
        userId,
        agentId: "agent-history-order",
        parentRunId: null,
        status: "done",
        events: [],
        messages,
        createdAt: Date.now(),
      });
    await save(threadA, runA, [first]);
    await save(threadB, runB, [{ id: "b-1", role: "user", content: "other" }]);

    let release!: () => void;
    let locked!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = new Promise<void>((resolve) => {
      locked = resolve;
    });
    // Hold the run's row so the next save is still committing when the reads arrive.
    const lock = sql.begin(async (tx) => {
      await tx`SELECT 1 FROM local_thread_run WHERE run_id = ${runA} FOR UPDATE`;
      locked();
      await gate;
    });
    await holding;
    const write = save(threadA, runA, [first, second]);
    await Bun.sleep(50);

    const readStarted = performance.now();
    const sameThread = store.getThreadMessages({ threadId: threadA, userId });
    await Bun.sleep(150);
    const otherStarted = performance.now();
    const otherThread = await store.getThreadMessages({
      threadId: threadB,
      userId,
    });
    const otherMs = performance.now() - otherStarted;
    await Bun.sleep(100);
    release();
    const [, , waited] = await Promise.all([lock, write, sameThread]);
    const waitedMs = performance.now() - readStarted;
    const after = await store.getThreadMessages({
      threadId: threadA,
      userId,
    });
    await sql.end();

    expect(otherThread.messages.length).toBe(1);
    expect(otherMs).toBeLessThan(800);
    expect(waitedMs).toBeGreaterThanOrEqual(200);
    expect(waited.messages.length).toBe(2);
    expect(after.messages.length).toBe(2);
  }, 30_000);
});
