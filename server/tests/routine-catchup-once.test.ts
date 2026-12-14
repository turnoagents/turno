import { describe, expect, test } from "bun:test";
import { nextOccurrence } from "../src/routines/schedule";
import type { RoutineRunOutcome, RoutineStore } from "../src/routines/store";
import {
  CATCH_UP_WINDOW_MS,
  MISSED_TOO_LONG,
  offerDueRoutines,
} from "../src/routines/sweep";

type FakeRoutine = {
  id: string;
  cron: string;
  timezone: string;
  enabled: boolean;
  nextRunAt: Date;
  lastRunAt: Date | null;
};

function memoryRoutineStore(
  initial: FakeRoutine[],
  now: () => Date,
): {
  store: RoutineStore;
  routines: Map<string, FakeRoutine>;
  runs: Array<{
    runId: string;
    routineId: string;
    status: RoutineRunOutcome | null;
    error?: string;
  }>;
} {
  const routines = new Map(initial.map((item) => [item.id, { ...item }]));
  const runs: Array<{
    runId: string;
    routineId: string;
    status: RoutineRunOutcome | null;
    error?: string;
  }> = [];

  const store = {
    async recordSweep() {},
    async dueRoutines(limit: number) {
      const current = now().getTime();
      return [...routines.values()]
        .filter(
          (routine) =>
            routine.enabled && routine.nextRunAt.getTime() <= current,
        )
        .sort((a, b) => a.nextRunAt.getTime() - b.nextRunAt.getTime())
        .slice(0, limit)
        .map((routine) => ({ id: routine.id, nextRunAt: routine.nextRunAt }));
    },
    async advanceNextRun(id: string, from: Date, computeFrom?: Date) {
      const routine = routines.get(id);
      if (!routine || routine.nextRunAt.getTime() !== from.getTime())
        return false;
      const anchor =
        computeFrom && computeFrom.getTime() > from.getTime()
          ? computeFrom
          : from;
      routine.lastRunAt = from;
      routine.nextRunAt = nextOccurrence(
        routine.cron,
        routine.timezone,
        anchor,
      );
      return true;
    },
    async insertRun(routineId: string) {
      const runId = `run_${runs.length + 1}`;
      runs.push({ runId, routineId, status: null });
      return { runId };
    },
    async finishRun(runId: string, status: RoutineRunOutcome, error?: string) {
      const row = runs.find((candidate) => candidate.runId === runId);
      if (row && row.status === null) {
        row.status = status;
        row.error = error;
      }
    },
  } as unknown as RoutineStore;

  return { store, routines, runs };
}

function fakeQueue() {
  const items = new Map<
    string,
    { kind: string; key: string; payload: Record<string, unknown> }
  >();
  return {
    items,
    queue: {
      async offer(item: {
        kind: string;
        key: string;
        payload: Record<string, unknown>;
      }) {
        if (items.has(item.key)) return false;
        items.set(item.key, item);
        return true;
      },
    } as never,
  };
}

describe("overdue routines run at most once after downtime (#762)", () => {
  test("a 15-minute routine overdue by 3 hours fires once and moves nextRunAt past now", async () => {
    const wakeAt = new Date("2026-12-06T08:10:00.000Z");
    const dueAt = new Date("2026-12-06T05:00:00.000Z");
    const { store, routines, runs } = memoryRoutineStore(
      [
        {
          id: "routine_15m",
          cron: "*/15 * * * *",
          timezone: "UTC",
          enabled: true,
          nextRunAt: dueAt,
          lastRunAt: null,
        },
      ],
      () => wakeAt,
    );
    const { items, queue } = fakeQueue();

    const first = await offerDueRoutines({
      routineStore: store,
      queue,
      dispatch: async () => {},
      owner: "worker-1",
      now: () => wakeAt,
    });

    expect(first.offered).toEqual(["routine_15m"]);
    expect(items.size).toBe(1);
    const offered = [...items.values()][0];
    expect(offered?.payload).toEqual({
      routineId: "routine_15m",
      scheduledFor: "2026-12-06T05:00:00.000Z",
      late: true,
      missedBy: 3 * 60 * 60_000 + 10 * 60_000,
    });
    expect(runs).toHaveLength(0);

    const updated = routines.get("routine_15m");
    expect(updated?.nextRunAt.toISOString()).toBe("2026-12-06T08:15:00.000Z");
    expect(updated?.nextRunAt.getTime()).toBeGreaterThan(wakeAt.getTime());

    // A second sweep a few seconds later must not fire the intermediate 05:15..08:00 slots.
    const second = await offerDueRoutines({
      routineStore: store,
      queue,
      dispatch: async () => {},
      owner: "worker-1",
      now: () => new Date("2026-12-06T08:10:30.000Z"),
    });
    expect(second.offered).toEqual([]);
    expect(items.size).toBe(1);
  });

  test("a routine within the 10-minute grace window fires once without late flag and advances past now", async () => {
    const wakeAt = new Date("2026-12-06T08:05:00.000Z");
    const dueAt = new Date("2026-12-06T08:00:00.000Z");
    const { store, routines } = memoryRoutineStore(
      [
        {
          id: "routine_grace",
          cron: "*/15 * * * *",
          timezone: "UTC",
          enabled: true,
          nextRunAt: dueAt,
          lastRunAt: null,
        },
      ],
      () => wakeAt,
    );
    const { items, queue } = fakeQueue();

    const first = await offerDueRoutines({
      routineStore: store,
      queue,
      dispatch: async () => {},
      owner: "worker-1",
      now: () => wakeAt,
    });

    expect(first.offered).toEqual(["routine_grace"]);
    const offered = [...items.values()][0];
    expect(offered?.payload).toEqual({
      routineId: "routine_grace",
      scheduledFor: "2026-12-06T08:00:00.000Z",
    });
    expect(routines.get("routine_grace")?.nextRunAt.toISOString()).toBe(
      "2026-12-06T08:15:00.000Z",
    );
  });

  test("a routine older than the 12-hour catch-up window is skipped once and advances past now", async () => {
    const dueAt = new Date("2026-12-05T18:00:00.000Z");
    const wakeAt = new Date(dueAt.getTime() + CATCH_UP_WINDOW_MS + 60_000);
    const { store, routines, runs } = memoryRoutineStore(
      [
        {
          id: "routine_old",
          cron: "0 * * * *",
          timezone: "UTC",
          enabled: true,
          nextRunAt: dueAt,
          lastRunAt: null,
        },
      ],
      () => wakeAt,
    );
    const { items, queue } = fakeQueue();

    const first = await offerDueRoutines({
      routineStore: store,
      queue,
      dispatch: async () => {},
      owner: "worker-1",
      now: () => wakeAt,
    });

    expect(first.offered).toEqual([]);
    expect(items.size).toBe(0);
    expect(runs).toEqual([
      {
        runId: "run_1",
        routineId: "routine_old",
        status: "skipped",
        error: MISSED_TOO_LONG,
      },
    ]);
    expect(routines.get("routine_old")?.nextRunAt.getTime()).toBeGreaterThan(
      wakeAt.getTime(),
    );
  });
});
