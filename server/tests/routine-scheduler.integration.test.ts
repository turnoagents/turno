import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import {
  agents,
  channelMemberships,
  channels,
  routineRuns,
  routineSweeps,
  routines,
  users,
  workItems,
} from "../src/db/schema";
import {
  type RoutineScheduler,
  startRoutineScheduler,
} from "../src/routines/scheduler";
import { createRoutineStore } from "../src/routines/store";
import { ROUTINE_FIRE_KIND } from "../src/routines/sweep";
import { createWorkQueue } from "../src/work/queue";
import { testDatabaseUrl } from "./support/database";

/*
 * #194 phase 1: the server itself sweeps, beside the worker/CronJob/VPS cron. Two scheduler
 * instances stand in for two server processes: each holds its own reserved PostgreSQL connection, so
 * the advisory lock is a real session lock and not a flag in one process's memory.
 */
const database = createDatabase(testDatabaseUrl(), { max: 4 });
const store = createRoutineStore(database);
const queue = createWorkQueue(database);
const suite = randomUUID();
const owner = `scheduler-${suite}`;
const agentId = `agent-${suite}`;
const channelId = `channel-${suite}`;
const created: string[] = [];
const schedulerDatabases = new Set<ReturnType<typeof createDatabase>>();
const runningSchedulers = new Set<RoutineScheduler>();

function schedulerDatabase() {
  const connection = createDatabase(testDatabaseUrl(), { max: 2 });
  schedulerDatabases.add(connection);
  return connection;
}

function scheduler(options: Parameters<typeof startRoutineScheduler>[0]) {
  const started = startRoutineScheduler(options);
  runningSchedulers.add(started);
  return started;
}

async function routineAt(nextRunAt: Date) {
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

async function waitFor(predicate: () => boolean, timeoutMs = 5_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (predicate()) return;
    await Bun.sleep(10);
  }
  throw new Error("timed out waiting for the scheduler");
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test`, name: owner })
    .onConflictDoNothing();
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

afterEach(async () => {
  for (const started of runningSchedulers) await started.stop();
  runningSchedulers.clear();
  await database.delete(workItems).where(eq(workItems.kind, ROUTINE_FIRE_KIND));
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
  await database.delete(users).where(inArray(users.id, [owner]));
  await database.delete(routineSweeps).where(eq(routineSweeps.id, "routines"));
  await database.delete(workItems).where(eq(workItems.kind, ROUTINE_FIRE_KIND));
  for (const connection of schedulerDatabases) await connection.$client.close();
  await database.$client.close();
});

test("one server offers and the second takes over when the leader connection goes", async () => {
  const firstDatabase = schedulerDatabase();
  const secondDatabase = schedulerDatabase();
  const runs: string[] = [];
  const runner = {
    async run(runId: string) {
      runs.push(runId);
      await store.finishRun(runId, "succeeded");
    },
  };
  const first = scheduler({
    database: firstDatabase,
    routineStore: store,
    queue,
    runner,
    owner: `${owner}-a`,
    checkMs: 20,
    sweepMs: 20,
    leaseMs: 100,
  });
  await routineAt(new Date(Date.now() - 60_000));
  await waitFor(() => runs.length === 1);
  expect(await store.lastSweptAt()).not.toBeNull();

  const second = scheduler({
    database: secondDatabase,
    routineStore: store,
    queue,
    runner,
    owner: `${owner}-b`,
    checkMs: 20,
    sweepMs: 20,
    leaseMs: 100,
  });
  await Bun.sleep(100);
  expect(runs).toHaveLength(1);

  await first.stop();
  await routineAt(new Date(Date.now() - 60_000));
  await waitFor(() => runs.length === 2);
  expect(new Set(runs).size).toBe(2);
  await second.stop();
});

test("the queue item is finished before a turn longer than the lease ends", async () => {
  const gate = Promise.withResolvers<void>();
  const runs: string[] = [];
  const runner = {
    async run(runId: string) {
      runs.push(runId);
      await gate.promise;
      await store.finishRun(runId, "succeeded");
    },
  };
  const started = scheduler({
    database: schedulerDatabase(),
    routineStore: store,
    queue,
    runner,
    owner: `${owner}-long`,
    checkMs: 10,
    sweepMs: 10,
    leaseMs: 20,
  });
  const routineId = await routineAt(new Date(Date.now() - 60_000));
  await waitFor(() => runs.length === 1);
  await Bun.sleep(50);

  // The lease is 20 ms and the turn is still blocked; an unfinished item would be claimable now.
  const claimed = await queue.claim({
    kind: ROUTINE_FIRE_KIND,
    owner: `${owner}-observer`,
    leaseMs: 20,
    limit: 10,
  });
  expect(
    claimed.filter((item) => item.payload.routineId === routineId),
  ).toHaveLength(0);

  gate.resolve();
  await started.stop();
});

test("a worker sweeping beside the scheduler does not double-fire", async () => {
  const runs: string[] = [];
  const runner = {
    async run(runId: string) {
      runs.push(runId);
      await store.finishRun(runId, "succeeded");
    },
  };
  const started = scheduler({
    database: schedulerDatabase(),
    routineStore: store,
    queue,
    runner,
    owner: `${owner}-mixed`,
    checkMs: 10,
    sweepMs: 10,
    leaseMs: 1_000,
  });
  const { dispatchClaimedRoutines } = await import("../src/routines/sweep");
  let workerRunning = true;
  const worker = (async () => {
    while (workerRunning) {
      try {
        await dispatchClaimedRoutines({
          routineStore: store,
          queue,
          owner: `${owner}-worker`,
          leaseMs: 1_000,
          dispatch: async (runId) => {
            runs.push(runId);
            await store.finishRun(runId, "succeeded");
          },
        });
      } catch {
        // The worker's own loop retries; this test only cares about the count.
      }
      await Bun.sleep(10);
    }
  })();
  await routineAt(new Date(Date.now() - 60_000));
  await waitFor(() => runs.length === 1);
  await Bun.sleep(200);
  expect(runs).toHaveLength(1);
  workerRunning = false;
  await worker;
  await started.stop();
});
