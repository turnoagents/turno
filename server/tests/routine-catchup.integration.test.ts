import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import {
  agents,
  channelMemberships,
  channels,
  routineRuns,
  routines,
  users,
} from "../src/db/schema";
import { createRoutineStore } from "../src/routines/store";
import {
  CATCH_UP_WINDOW_MS,
  DEFAULT_GRACE_MS,
  offerDueRoutines,
} from "../src/routines/sweep";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * A ROUTINE THE MACHINE MISSED (`#138`, CEO 15/11).
 *
 * THE POLICY, in the CEO's words: on waking, run ONCE the last missed occurrence if it is within the
 * last twelve hours, and say in the conversation that it ran late; the older ones are skipped and said
 * to be skipped. Never more than one run per routine.
 *
 * THE FOUR DELAYS THE ATLAS ASKED TO SEE, with the worker's own numbers:
 *
 * | delay   | what happens                                              |
 * |---------|-----------------------------------------------------------|
 * | 5 min   | fired normally, no late notice (inside the grace window)    |
 * | 30 min  | fired LATE, with the notice, because it is within 12 h      |
 * | 3 h     | the same: within the window, so it runs once, late          |
 * | 13 h    | skipped, recorded as skipped, and NOT offered               |
 *
 * The Mac that slept through 03:00 and woke at 08:10 is the 5-hour case, which sits between the
 * second and third rows; the boundary itself is tested apart.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createRoutineStore(database);
const suite = randomUUID();
const owner = `catchup-${suite}`;
const people: string[] = [];
const created: string[] = [];

/** A fake queue that records what was offered, so the test reads the sweep's decision. */
function queueSpy() {
  const offered: Array<{ key: string; payload: Record<string, unknown> }> = [];
  return {
    offered,
    queue: {
      offer: async (item: {
        kind: string;
        key: string;
        payload: Record<string, unknown>;
      }) => {
        offered.push({ key: item.key, payload: item.payload });
        return true;
      },
    } as never,
  };
}

async function routineAt(agentId: string, nextRunAt: Date) {
  const id = `routine_${randomUUID()}`;
  await database.insert(routines).values({
    id,
    ownerUserId: owner,
    agentId,
    channelId,
    instruction: "Resuma os e-mails.",
    cron: "0 3 * * *",
    timezone: "America/Sao_Paulo",
    nextRunAt,
  });
  created.push(id);
  return id;
}

let agentId: string;
let channelId: string;

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test`, name: owner })
    .onConflictDoNothing();
  people.push(owner);
  agentId = `agent-${suite}`;
  channelId = `channel_${suite}`;
  /*
   * The rows a routine points at: its Bot and its conversation both have foreign keys, so a routine
   * cannot be inserted on its own. Made the way the app makes them — the agent, the channel, the
   * membership — and nothing about them is read by the sweep.
   */
  await database
    .insert(agents)
    .values({
      id: agentId,
      name: "Assistente",
      type: "built_in",
      configuration: {},
    })
    .onConflictDoNothing();
  await database
    .insert(channels)
    .values({ id: channelId, name: "Conversa", description: "" })
    .onConflictDoNothing();
  await database
    .insert(channelMemberships)
    .values({ channelId, userId: owner })
    .onConflictDoNothing();
});

afterAll(async () => {
  if (created.length > 0) {
    await database
      .delete(routineRuns)
      .where(inArray(routineRuns.routineId, created));
    await database.delete(routines).where(inArray(routines.id, created));
  }
  await database.delete(agents).where(inArray(agents.id, [agentId]));
  await database.delete(channels).where(inArray(channels.id, [channelId]));
  await database.delete(users).where(inArray(users.id, people));
  await database.$client.close();
});

/** The sweep, at one instant, over one routine that was due `delayMs` before it. */
async function sweep(delayMs: number) {
  /*
   * NOW IS THE DATABASE'S, not a fixed instant. `dueRoutines` compares `next_run_at <= now()` inside
   * Postgres — deliberately, so what is due is the database's judgement — so a fixture pinned to a
   * date in the past finds nothing due. The delay is measured from the real clock, which is what the
   * sweep itself reads.
   */
  const now = new Date();
  const due = new Date(now.getTime() - delayMs);
  const id = await routineAt(agentId, due);
  const spy = queueSpy();
  const result = await offerDueRoutines({
    routineStore: store,
    queue: spy.queue,
    dispatch: async () => {},
    owner: "test",
    now: () => now,
  });
  const [row] = await database
    .select({ nextRunAt: routines.nextRunAt })
    .from(routines)
    .where(eq(routines.id, id));
  /*
   * ONLY THIS TEST'S ROUTINE COUNTS. `offerDueRoutines` reads every due routine in the deployment, and
   * `created` accumulates across the file, so an earlier test's routine is still due and would be
   * counted here — the assertions are scoped to `id` for that reason. The row is NOT deleted here: a
   * skipped occurrence's `routine_runs` row cascades with it, and the test that reads that row must
   * still find it. Each test gets a fresh routine, and `afterAll` clears them.
   */
  return {
    id,
    offered: spy.offered.filter((item) => item.payload.routineId === id),
    result,
    // The driver hands a `timestamptz` back as text; the test compares instants, not spellings.
    nextRunAt: row?.nextRunAt ? new Date(row.nextRunAt).getTime() : undefined,
  };
}

describe("the four delays the Atlas asked for", () => {
  test("5 minutes: fires normally, inside the grace window", async () => {
    const { id, offered, result } = await sweep(5 * 60_000);
    expect(result.offered).toContain(id);
    const mine = offered.find((item) => item.payload.routineId === id);
    expect(mine).toBeDefined();
    // Not marked late: this is an ordinary firing that was a few minutes behind.
    expect(mine?.payload.late).toBeUndefined();
  });

  test("30 minutes: fires LATE, once, and says so", async () => {
    /*
     * The Mac that slept a little longer than the grace window. Before this change the occurrence was
     * advanced in silence and never existed; now it runs once with `late` on the payload, which is
     * what makes the conversation say "the 03:00 run happened at 08:10".
     */
    const { id, offered, result } = await sweep(30 * 60_000);
    expect(result.offered).toContain(id);
    const mine = offered.find((item) => item.payload.routineId === id);
    expect(mine?.payload.late).toBe(true);
    // ONE offer, never one per missed occurrence.
    expect(
      offered.filter((item) => item.payload.routineId === id),
    ).toHaveLength(1);
  });

  test("3 hours: the same — within the window, one late run", async () => {
    const { id, offered } = await sweep(3 * 60 * 60_000);
    const mine = offered.filter((item) => item.payload.routineId === id);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.payload.late).toBe(true);
  });

  test("13 hours: skipped, recorded as skipped, and NOT offered", async () => {
    /*
     * Past the window the occurrence is not worth having: a morning summary at nine in the evening is
     * noise. It is skipped, and — this is the half that was missing — the skip leaves a row, so the
     * page and the conversation can say it did not run.
     */
    const { id, offered, result } = await sweep(13 * 60 * 60_000);
    expect(result.offered).not.toContain(id);
    expect(offered.some((item) => item.payload.routineId === id)).toBe(false);
    const rows = await database
      .select({ status: routineRuns.status, error: routineRuns.error })
      .from(routineRuns)
      .where(eq(routineRuns.routineId, id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("skipped");
    expect(rows[0]?.error).toBe("routine_missed_too_long");
  });
});

describe("the window itself", () => {
  test("the constants are the CEO's: 10 minutes of grace, 12 hours of catch-up", () => {
    expect(DEFAULT_GRACE_MS).toBe(10 * 60_000);
    expect(CATCH_UP_WINDOW_MS).toBe(12 * 60 * 60_000);
  });

  test("just inside the window runs, just outside does not", async () => {
    const inside = await sweep(CATCH_UP_WINDOW_MS - 60_000);
    expect(
      inside.offered.some((item) => item.payload.routineId === inside.id),
    ).toBe(true);
    const outside = await sweep(CATCH_UP_WINDOW_MS + 60_000);
    expect(
      outside.offered.some((item) => item.payload.routineId === outside.id),
    ).toBe(false);
  });

  test("the clock lands on the next occurrence, so the catch-up does not repeat", async () => {
    /*
     * The whole reason for the 12-hour cap and the "one occurrence" rule: the routine must not come
     * back again on the next pass. The next stamp is computed from NOW, which is in the future
     * relative to the missed occurrence.
     */
    const { nextRunAt } = await sweep(30 * 60_000);
    expect(nextRunAt).toBeGreaterThan(Date.now());
  });

  test("a frequent routine missed across multiple intervals catches up once and advances past now", async () => {
    const now = new Date();
    const due = new Date(now.getTime() - 3 * 60 * 60_000);
    const id = `routine_${randomUUID()}`;
    await database.insert(routines).values({
      id,
      ownerUserId: owner,
      agentId,
      channelId,
      instruction: "Verifique a fila a cada 15 minutos.",
      cron: "*/15 * * * *",
      timezone: "America/Sao_Paulo",
      nextRunAt: due,
    });
    created.push(id);

    const firstSpy = queueSpy();
    await offerDueRoutines({
      routineStore: store,
      queue: firstSpy.queue,
      dispatch: async () => {},
      owner: "test",
      now: () => now,
    });
    const firstOffered = firstSpy.offered.filter(
      (item) => item.payload.routineId === id,
    );
    expect(firstOffered).toHaveLength(1);
    expect(firstOffered[0]?.payload.late).toBe(true);

    const [row] = await database
      .select({ nextRunAt: routines.nextRunAt })
      .from(routines)
      .where(eq(routines.id, id));
    expect(
      row?.nextRunAt ? new Date(row.nextRunAt).getTime() : 0,
    ).toBeGreaterThan(now.getTime());

    const secondSpy = queueSpy();
    await offerDueRoutines({
      routineStore: store,
      queue: secondSpy.queue,
      dispatch: async () => {},
      owner: "test",
      now: () => now,
    });
    expect(
      secondSpy.offered.filter((item) => item.payload.routineId === id),
    ).toHaveLength(0);
  });
});
