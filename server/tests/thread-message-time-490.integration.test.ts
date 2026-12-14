/**
 * #490: the server's per-message clock is a sidecar, not a change to the snapshot.
 *
 * The integration suite is skipped without TEST_DATABASE_URL, like the other database tests. This
 * proves the first-sighting rule, the absent/old-message rule, the owner check and the cleanup.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SQL } from "bun";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { recordToolSnapshotTimes } from "../src/persistence/postgres-runner";
import { testDatabaseUrl } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;

let local: LocalIntelligence;
let sql: SQL;
const owner = `owner-${randomUUID()}`;
const other = `other-${randomUUID()}`;
const threadId = `thread-${randomUUID()}`;
const agentId = `agent-${randomUUID()}`;

beforeAll(async () => {
  if (!configured) return;
  local = new LocalIntelligence(testDatabaseUrl());
  await local.ready();
  sql = new SQL(testDatabaseUrl());
  await local.saveRun({
    runId: `run-${randomUUID()}`,
    threadId,
    agentId,
    parentRunId: null,
    status: "done",
    events: [],
    messages: [
      { id: "m1", role: "user", content: "first" },
      { id: "m2", role: "assistant", content: "second" },
      { id: "old", role: "user", content: "no clock" },
    ],
    createdAt: Date.now(),
    userId: owner,
  });
});

afterAll(async () => {
  if (!configured) return;
  await local.deleteThread({ threadId, userId: owner }).catch(() => undefined);
  await local.close();
  await sql.end({ timeout: 5 });
});

db("#490 message clock", () => {
  test("the first sighting wins, and reads are owner-scoped", async () => {
    const first = new Date("2026-11-25T12:00:00.000Z");
    await local.recordMessageTimes({
      threadId,
      messages: [{ id: "m1" }, { id: "m2" }],
      at: first,
      source: "person",
    });
    await local.recordMessageTimes({
      threadId,
      messages: [{ id: "m1" }, { id: "m2" }],
      at: new Date("2026-11-25T13:00:00.000Z"),
      source: "agent",
    });

    const read = await local.getThreadMessages({ threadId, userId: owner });
    expect(read.messageTimes).toEqual({
      m1: "2026-11-25T12:00:00.000Z",
      m2: "2026-11-25T12:00:00.000Z",
    });
    // The old message had no row: absence is the answer, never a run-time fallback.
    expect(read.messageTimes.old).toBeUndefined();

    await expect(
      local.getThreadMessages({ threadId, userId: other }),
    ).rejects.toMatchObject({ status: 404 });
  });

  test("a message already in the journal is not stamped retroactively", async () => {
    expect(await local.hasStoredMessage(threadId, "old")).toBe(true);
    expect(await local.hasStoredMessage(threadId, "new")).toBe(false);
    // The runner only writes after hasStoredMessage says false; the public read stays map-only.
  });

  test("the run that is starting does not count as history", async () => {
    /*
     * The runner saves the request's input when the run starts. That row must not make the check
     * skip the very message it is deciding about; excluding the current run leaves the question
     * “was this said before this run?”.
     */
    const own = `own-${randomUUID()}`;
    const runId = `run-${randomUUID()}`;
    await local.saveRun({
      runId,
      threadId: own,
      agentId,
      parentRunId: null,
      status: "running",
      events: [],
      messages: [{ id: "m-own", role: "user", content: "now" }],
      createdAt: Date.now(),
      userId: owner,
    });
    expect(await local.hasStoredMessage(own, "m-own")).toBe(true);
    expect(await local.hasStoredMessage(own, "m-own", runId)).toBe(false);
    await local.deleteThread({ threadId: own, userId: owner });
  });

  test("a new tool message from a snapshot gets a clock, an old one does not", async () => {
    const seen = new Set<string>();
    await recordToolSnapshotTimes(
      local,
      threadId,
      [
        { id: "old", role: "tool", content: "history" },
        { id: "new-tool", role: "tool", content: "this run" },
      ],
      seen,
      `run-${randomUUID()}`,
    );
    const rows = (await sql`
      SELECT message_id, count(*)::int AS n
      FROM thread_message_time
      WHERE thread_id = ${threadId}
        AND message_id IN ('old', 'new-tool')
      GROUP BY message_id`) as Array<{ message_id: string; n: number }>;
    expect(rows).toEqual([{ message_id: "new-tool", n: 1 }]);
  });

  test("deleting the conversation removes its clocks", async () => {
    await local.deleteThread({ threadId, userId: owner });
    const rows = await sql`
      SELECT count(*)::int AS n FROM thread_message_time WHERE thread_id = ${threadId}`;
    expect((rows[0] as { n: number }).n).toBe(0);
  });

  test("the retention sweep is the backstop for a deleted conversation", async () => {
    /*
     * A thread deleted by a path that never called `deleteThread` still must not leave the clock
     * behind. The sweep is the same backstop the search copy already relies on.
     */
    const doomed = `doomed-${randomUUID()}`;
    await local.saveRun({
      runId: `run-${randomUUID()}`,
      threadId: doomed,
      agentId,
      parentRunId: null,
      status: "done",
      events: [],
      messages: [{ id: "m-doomed", role: "user", content: "apagar" }],
      createdAt: Date.now(),
      userId: owner,
    });
    await local.recordMessageTimes({
      threadId: doomed,
      messages: [{ id: "m-doomed" }],
      at: Date.now(),
      source: "person",
    });
    await sql`UPDATE local_thread SET deleted_at = now() WHERE id = ${doomed}`;
    await local.sweepRunRetention(30);
    const rows = await sql`
      SELECT count(*)::int AS n FROM thread_message_time WHERE thread_id = ${doomed}`;
    expect((rows[0] as { n: number }).n).toBe(0);
    await sql`DELETE FROM local_thread_run WHERE thread_id = ${doomed}`;
    await sql`DELETE FROM local_thread WHERE id = ${doomed}`;
  });
});
