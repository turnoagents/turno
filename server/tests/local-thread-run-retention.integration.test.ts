import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { SQL } from "bun";
import {
  type LocalIntelligence,
  localIntelligence,
} from "../src/persistence/local-intelligence";
import { PostgresAgentRunner } from "../src/persistence/postgres-runner";
import { testDatabaseUrl } from "./support/database";

/**
 * #134 — the run journal had no cleanup at all.
 *
 * - Deleting a conversation is a soft delete, so the foreign key's cascade never fired; the runs are
 *   now deleted explicitly in the same transaction.
 * - Runs older than the retention window are swept; the window defaults to 30 days and is
 *   configurable, and an invalid value falls back to 30 rather than deleting everything.
 */
const configured = process.env.TEST_DATABASE_URL?.trim();

describe.skipIf(!configured)("local_thread_run cleanup", () => {
  const url = testDatabaseUrl();
  const sql = new SQL(url);
  const local: LocalIntelligence = localIntelligence(url);
  const prefix = `run-retention-${randomUUID()}`;
  const userId = `${prefix}-user`;
  const agentId = `${prefix}-agent`;

  afterAll(async () => {
    await sql`DELETE FROM local_thread WHERE user_id = ${userId}`;
    await local.close();
    await sql.close();
  });

  async function seedThread(name: string) {
    const threadId = `${prefix}-${name}`;
    await local.createThread({ threadId, userId, agentId });
    return threadId;
  }

  test("deleting a conversation deletes its runs, not only the thread row", async () => {
    const threadId = await seedThread("deleted");
    await sql`
      INSERT INTO local_thread_run (run_id, thread_id, agent_id, events)
      VALUES
        (${`${threadId}-1`}, ${threadId}, ${agentId}, '[]'::jsonb),
        (${`${threadId}-2`}, ${threadId}, ${agentId}, '[]'::jsonb)`;

    await local.deleteThread({ threadId, userId, agentId });

    const runs = await sql`
      SELECT count(*)::int AS count FROM local_thread_run WHERE thread_id = ${threadId}`;
    expect(runs[0].count).toBe(0);
    const thread = await sql`
      SELECT deleted_at FROM local_thread WHERE id = ${threadId}`;
    expect(thread[0].deleted_at).not.toBeNull();
  });

  test("the retention sweep removes only runs older than the window", async () => {
    const threadId = await seedThread("swept");
    await sql`
      INSERT INTO local_thread_run (run_id, thread_id, agent_id, events, messages, created_at)
      VALUES
        (${`${threadId}-old`}, ${threadId}, ${agentId}, '[]'::jsonb,
         ${sql.json([{ id: "old", role: "user", content: "old question" }])},
         now() - interval '40 days'),
        (${`${threadId}-new`}, ${threadId}, ${agentId}, '[]'::jsonb,
         ${sql.json([{ id: "new", role: "assistant", content: "new answer" }])},
         now())`;

    const swept = await local.sweepRunRetention(30);
    expect(swept.removed).toBe(1);
    expect(swept.freedBytes).toBeGreaterThan(0);
    const left = await sql`
      SELECT run_id FROM local_thread_run WHERE thread_id = ${threadId}`;
    expect(left.map((row) => row.run_id)).toEqual([`${threadId}-new`]);

    // An invalid window falls back to 30 days: the fresh run is still inside it.
    expect((await local.sweepRunRetention(0)).removed).toBe(0);
    expect(
      (
        await sql`
          SELECT count(*)::int AS count FROM local_thread_run WHERE thread_id = ${threadId}`
      )[0].count,
    ).toBe(1);
  });

  test("a conversation with only an old run still opens with its messages", async () => {
    const threadId = await seedThread("idle");
    const messages = [
      { id: "m1", role: "user", content: "old question" },
      { id: "a1", role: "assistant", content: "old answer" },
    ];
    await sql`
      INSERT INTO local_thread_run (run_id, thread_id, agent_id, events, messages, created_at)
      VALUES (
        ${`${threadId}-only`}, ${threadId}, ${agentId}, '[]'::jsonb,
        ${sql.json(messages)}, now() - interval '40 days'
      )`;

    expect((await local.sweepRunRetention(30)).removed).toBe(0);

    const read = await local.getThreadMessages({ threadId, userId });
    expect(read.messages).toHaveLength(2);
    expect(read.messages[0]).toMatchObject({ content: "old question" });
    const runs = await sql`
      SELECT count(*)::int AS count FROM local_thread_run WHERE thread_id = ${threadId}`;
    expect(runs[0].count).toBe(1);
  });

  test("an old run carrying delegatedRoutines is kept, and the notice survives", async () => {
    const threadId = await seedThread("delegated");
    const notice = [{ routineId: "routine-1", title: "Morning report" }];
    await sql`
      INSERT INTO local_thread_run (run_id, thread_id, agent_id, events, messages, created_at)
      VALUES (
        ${`${threadId}-old`}, ${threadId}, ${agentId}, '[]'::jsonb,
        ${sql.json([
          {
            id: "m-old",
            role: "user",
            content: "old question",
            delegatedRoutines: notice,
          },
        ])},
        now() - interval '40 days'
      )`;
    await sql`
      INSERT INTO local_thread_run (run_id, thread_id, agent_id, events, messages, created_at)
      VALUES (
        ${`${threadId}-new`}, ${threadId}, ${agentId}, '[]'::jsonb,
        ${sql.json([
          { id: "m-old", role: "user", content: "old question" },
          { id: "m-new", role: "assistant", content: "new answer" },
        ])},
        now()
      )`;

    expect((await local.sweepRunRetention(30)).removed).toBe(0);
    const runner = new PostgresAgentRunner(local);
    const restored = await runner.restoreDelegatedNotices(threadId, [
      { id: "m-old", role: "user", content: "old question" },
    ]);
    expect(restored[0]).toMatchObject({ delegatedRoutines: notice });
  });

  test("an old run with events stays, so a reopened conversation hydrates the same", async () => {
    const threadId = await seedThread("hydrated");
    const oldEvent = {
      type: "RUN_STARTED",
      threadId,
      runId: `${threadId}-old`,
    };
    await sql`
      INSERT INTO local_thread_run (run_id, thread_id, agent_id, events, created_at)
      VALUES (
        ${`${threadId}-old`}, ${threadId}, ${agentId},
        ${sql.json([oldEvent])}, now() - interval '40 days'
      )`;
    await sql`
      INSERT INTO local_thread_run (run_id, thread_id, agent_id, events, created_at)
      VALUES (
        ${`${threadId}-new`}, ${threadId}, ${agentId},
        ${sql.json([{ type: "RUN_STARTED", threadId, runId: `${threadId}-new` }])},
        now()
      )`;

    expect((await local.sweepRunRetention(30)).removed).toBe(0);
    const runner = new PostgresAgentRunner(local);
    await runner.hydrate(threadId);
    const live = ɵGLOBAL_STORE.peek(threadId);
    expect(live?.historicRuns.map((run) => run.runId).sort()).toEqual(
      [`${threadId}-new`, `${threadId}-old`].sort(),
    );
    const old = live?.historicRuns.find(
      (run) => run.runId === `${threadId}-old`,
    );
    expect(old?.events).toContainEqual(oldEvent);
  });
});
