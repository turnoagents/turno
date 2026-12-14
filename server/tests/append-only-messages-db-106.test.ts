import { afterAll, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { localIntelligence } from "../src/persistence/local-intelligence";

const databaseUrl = process.env.DATABASE_URL;
const describeWithDb = databaseUrl ? describe : describe.skip;

describeWithDb(
  "append-only local_thread_message Postgres integration (#249)",
  () => {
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

    test("linear storage across turns, 2,000-message page < 300ms, and idempotent backfill", async () => {
      if (!store || !sql) return;
      await store.ready();

      // 1. Multi-turn saveRun writes linearly to local_thread_message and leaves local_thread_run.messages empty.
      const linearThreadId = `test-append-only-linear-${crypto.randomUUID()}`;
      createdThreads.push(linearThreadId);
      const userId = "user-append-only-test";
      const agentId = "agent-append-only-test";
      const cumulative: Record<string, unknown>[] = [];

      for (let turn = 0; turn < 10; turn++) {
        cumulative.push(
          { id: `u-${turn}`, role: "user", content: `Question ${turn}` },
          { id: `a-${turn}`, role: "assistant", content: `Answer ${turn}` },
        );
        await store.saveRun({
          runId: `run-linear-${linearThreadId}-${turn}`,
          threadId: linearThreadId,
          agentId,
          parentRunId: null,
          status: "done",
          userId,
          events: [],
          messages: [...cumulative],
          createdAt: Date.now() + turn * 1000,
        });
      }

      const [{ count }] = (await sql`
      SELECT count(*)::int AS count FROM local_thread_message WHERE thread_id = ${linearThreadId}`) as {
        count: number;
      }[];
      expect(count).toBe(20);

      const [{ non_empty_runs }] = (await sql`
      SELECT count(*)::int AS non_empty_runs
      FROM local_thread_run
      WHERE thread_id = ${linearThreadId} AND jsonb_array_length(messages) > 0`) as {
        non_empty_runs: number;
      }[];
      expect(non_empty_runs).toBe(0);

      // 2. 2,000-message conversation serves first /messages page in < 300ms.
      const bigThreadId = `test-append-only-2k-${crypto.randomUUID()}`;
      createdThreads.push(bigThreadId);
      const bigMessages = Array.from({ length: 2000 }, (_, i) => ({
        id: `big-${i}`,
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Large thread message ${i}`,
      }));
      await store.saveRun({
        runId: `run-big-${bigThreadId}`,
        threadId: bigThreadId,
        agentId,
        parentRunId: null,
        status: "done",
        userId,
        events: [],
        messages: bigMessages,
        createdAt: Date.now(),
      });

      const t0 = performance.now();
      const page1 = await store.getThreadMessagesPage({
        threadId: bigThreadId,
        userId,
        limit: 50,
      });
      const elapsedMs = performance.now() - t0;

      expect(elapsedMs).toBeLessThan(300);
      expect(page1.messages).toHaveLength(50);
      expect((page1.messages[0] as { id: string }).id).toBe("big-1950");
      expect((page1.messages[49] as { id: string }).id).toBe("big-1999");
      expect(page1.nextCursor).toBe("big-1950");

      // 3. Legacy snapshot thread reads via fallback before backfill, and backfill twice is idempotent.
      const legacyThreadId = `test-append-only-legacy-${crypto.randomUUID()}`;
      createdThreads.push(legacyThreadId);
      const legacyMessages = [
        { id: "leg-1", role: "user", content: "Hello legacy" },
        { id: "leg-2", role: "assistant", content: "Hi from legacy snapshot" },
      ];
      await sql`
      INSERT INTO local_thread (id, user_id, agent_id)
      VALUES (${legacyThreadId}, ${userId}, ${agentId})`;
      await sql`
      INSERT INTO local_thread_run (run_id, thread_id, agent_id, status, events, messages)
      VALUES (${`run-leg-${legacyThreadId}`}, ${legacyThreadId}, ${agentId}, 'done', '[]'::jsonb, ${JSON.stringify(legacyMessages)}::text::jsonb)`;

      const beforeBackfill = await store.getThreadMessages({
        threadId: legacyThreadId,
        userId,
      });
      expect(beforeBackfill.messages).toEqual(legacyMessages);

      const pass1 = await store.backfillThreadMessages({ batchSize: 50 });
      expect(pass1.threadsBackfilled).toBeGreaterThanOrEqual(1);

      const pass2 = await store.backfillThreadMessages({ batchSize: 50 });
      expect(pass2.messagesInserted).toBe(0);

      const [{ legacy_count }] = (await sql`
      SELECT count(*)::int AS legacy_count FROM local_thread_message WHERE thread_id = ${legacyThreadId}`) as {
        legacy_count: number;
      }[];
      expect(legacy_count).toBe(2);

      const afterBackfill = await store.getThreadMessages({
        threadId: legacyThreadId,
        userId,
      });
      expect(afterBackfill.messages).toEqual(legacyMessages);
    });
  },
);
