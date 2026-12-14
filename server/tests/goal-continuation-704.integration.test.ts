/**
 * Task 54 (#704): the goal-gap runner is reached from the real channel-activity path, not only from
 * the library. Uses the persistent Postgres store so the CAS and the restart behaviour are real.
 */
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { conversationGoalGapState } from "../src/db/schema/group";
import {
  createGoalActivityContinuation,
  GOAL_CONTINUATION_SOURCE_PREFIX,
} from "../src/channels/goal-continuation";
import { createPersistentGoalGapStore } from "../src/channels/goal-gaps";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `goal-cont-${randomUUID()}`;
const actor = {
  id: `${prefix}-actor`,
  role: "user" as const,
  email: `${prefix}@example.test`,
};
const channelIds: string[] = [];

function channelId() {
  const id = `${prefix}-${channelIds.length}`;
  channelIds.push(id);
  return id;
}

function goalText(falta: string[]): string {
  return `Andamento do turno.\nfalta: ${falta.join("; ")}\n`;
}

afterAll(async () => {
  if (channelIds.length > 0)
    await database
      .delete(conversationGoalGapState)
      .where(inArray(conversationGoalGapState.channelId, channelIds));
  await database.$client.close();
});

test("the real activity hook runs the goal loop for two continuations and records them", async () => {
  const id = channelId();
  const goalGaps = createPersistentGoalGapStore({ database });
  const calls: number[] = [];
  const recorded: Array<{ text: string; agentId: string; sourceId: string }> =
    [];
  const continueAfter = createGoalActivityContinuation({
    goalGaps,
    channelOf: async () => ({
      goal: "Fechar o relatório",
      goalStatus: "open",
      threadId: `${id}-thread`,
    }),
    recordActivity: async (_actor, _channelId, activity, source) => {
      recorded.push({
        text: activity.text,
        agentId: activity.agentId ?? "",
        sourceId: source.id,
      });
    },
    runContinuationTurn: async ({ attempt }) => {
      calls.push(attempt);
      return {
        assistantText: attempt === 1 ? goalText(["b", "c"]) : goalText(["c"]),
      };
    },
  });

  await continueAfter(actor, id, {
    text: goalText(["a", "b", "c"]),
    agentId: `${id}-bot`,
    at: new Date(),
  });

  expect(calls).toEqual([1, 2]);
  expect(recorded).toHaveLength(2);
  expect(recorded[0]?.sourceId).toBe(
    `${GOAL_CONTINUATION_SOURCE_PREFIX}${id}:1`,
  );
  expect(recorded[0]?.agentId).toBe(`${id}-bot`);
  expect((await goalGaps.getState(id)).continuationCount).toBe(2);
});

test("Stop clicked during a continuation prevents the queued next one", async () => {
  const id = channelId();
  const goalGaps = createPersistentGoalGapStore({ database });
  const calls: number[] = [];
  const continueAfter = createGoalActivityContinuation({
    goalGaps,
    channelOf: async () => ({
      goal: "Fechar o relatório",
      goalStatus: "open",
      threadId: `${id}-thread`,
    }),
    recordActivity: async () => undefined,
    runContinuationTurn: async ({ attempt }) => {
      calls.push(attempt);
      await goalGaps.stop(id);
      return { assistantText: goalText(["b", "c"]) };
    },
  });

  await continueAfter(actor, id, {
    text: goalText(["a", "b", "c"]),
    agentId: `${id}-bot`,
    at: new Date(),
  });

  expect(calls).toEqual([1]);
  const state = await goalGaps.getState(id);
  expect(state.stoppedByUser).toBe(true);
});

test("a human message resets the counter, and pause survives a new store instance", async () => {
  const id = channelId();
  const goalGaps = createPersistentGoalGapStore({ database });
  const continueAfter = createGoalActivityContinuation({
    goalGaps,
    channelOf: async () => ({
      goal: "Fechar o relatório",
      goalStatus: "open",
      threadId: `${id}-thread`,
    }),
    recordActivity: async () => undefined,
    runContinuationTurn: async ({ attempt }) => ({
      assistantText: attempt === 1 ? goalText(["b", "c"]) : goalText(["c"]),
    }),
  });

  await continueAfter(actor, id, {
    text: goalText(["a", "b", "c"]),
    agentId: `${id}-bot`,
    at: new Date(),
  });
  expect((await goalGaps.getState(id)).continuationCount).toBe(2);

  await goalGaps.onHumanMessage(id);
  expect((await goalGaps.getState(id)).continuationCount).toBe(0);

  await goalGaps.pause(id);
  const afterRestart = createPersistentGoalGapStore({ database });
  expect((await afterRestart.getState(id)).paused).toBe(true);
  await afterRestart.resume(id);
  expect((await afterRestart.getState(id)).paused).toBe(false);
});

test("a continuation's own activity and non-app sources never start another loop", async () => {
  const id = channelId();
  const goalGaps = createPersistentGoalGapStore({ database });
  let calls = 0;
  const continueAfter = createGoalActivityContinuation({
    goalGaps,
    channelOf: async () => ({
      goal: "Fechar o relatório",
      goalStatus: "open",
      threadId: `${id}-thread`,
    }),
    recordActivity: async () => undefined,
    runContinuationTurn: async () => {
      calls += 1;
      return { assistantText: goalText(["b"]) };
    },
  });

  await continueAfter(
    actor,
    id,
    { text: goalText(["a", "b"]), agentId: `${id}-bot`, at: new Date() },
    { id: `${GOAL_CONTINUATION_SOURCE_PREFIX}${id}:1` },
  );
  await continueAfter(
    actor,
    id,
    { text: goalText(["a", "b"]), agentId: `${id}-bot`, at: new Date() },
    { id: `delivery-reply:${id}` },
  );
  expect(calls).toBe(0);
});

test("index.ts wires the continuation into channelStore.recordActivity", async () => {
  const source = await Bun.file(
    join(import.meta.dir, "../src/index.ts"),
  ).text();
  expect(source).toContain("createGoalActivityContinuation");
  expect(source).toContain("channelStore.recordActivity = async");
});

test("two store instances on two connections cannot both win the same slot", async () => {
  const id = channelId();
  const first = createPersistentGoalGapStore({ database });
  const second = createPersistentGoalGapStore({ database });
  const block = { falta: ["x", "y"], falhou: [], assumiSemChecar: [] };
  const claim = (store: ReturnType<typeof createPersistentGoalGapStore>) =>
    store.claimContinuation({
      channelId: id,
      threadId: `${id}-thread`,
      block,
      tokensUsed: 10,
    });

  const results = await Promise.all([claim(first), claim(second)]);
  // One replica takes the slot; the other either loses the CAS or sees the new no-progress state.
  expect(results.filter((result) => result.shouldContinue)).toHaveLength(1);
  expect(results.filter((result) => !result.shouldContinue)).toHaveLength(1);
  expect((await first.getState(id)).continuationCount).toBe(1);
});
