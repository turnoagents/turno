/**
 * Sentinel attacks for delivery 54, #704 side.
 *
 * The delivery proves the controller and the runner separately. These attacks put the real route,
 * a second store instance (the replica the runner uses) and the real loop together, and probe the
 * two things the delivery's report admits or leaves open: a goal closed mid-continuation and the
 * token/cost budget that the real path feeds zero.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import {
  channelMemberships,
  channels as channelsTable,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema/core";
import { conversationGoalGapState } from "../src/db/schema/group";
import {
  conversationGoalLine,
  loadConversationGoal,
} from "../src/channels/goal";
import { createChannelRoutes } from "../src/channels/routes";
import { createGoalActivityContinuation } from "../src/channels/goal-continuation";
import {
  createGoalGapController,
  createGoalGapTurnRunner,
  createPersistentGoalGapStore,
} from "../src/channels/goal-gaps";
import { modelCalls } from "../src/db/schema/costs";
import { createUsageStore } from "../src/usage/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `ataque-54-goal-${randomUUID()}`;
const member = `${prefix}-member`;
const outsider = `${prefix}-outsider`;
const channels: string[] = [];

function channelId() {
  const id = `${prefix}-${channels.length}`;
  channels.push(id);
  return id;
}

const block = (falta: string[]) => ({ falta, falhou: [], assumiSemChecar: [] });
const goalText = (falta: string[]) =>
  `Andamento.\nfalta: ${falta.join("; ")}\n`;

function fakeChannelStore() {
  return {
    get: async (actor: { id: string }, id: string) =>
      actor.id === member && channels.includes(id)
        ? {
            id,
            name: "Bot do canal",
            agentIds: [`${id}-bot`],
            threadId: `${id}-thread`,
            active: true,
            projectId: null,
            lastMessageAt: null,
            mainAgentId: `${id}-bot`,
          }
        : null,
    recordActivity: async () => undefined,
  } as never;
}

function routesFor(
  actorId: string,
  goalGaps: ReturnType<typeof createPersistentGoalGapStore>,
) {
  return createChannelRoutes(
    fakeChannelStore(),
    async (context, next) => {
      context.set("actor", {
        id: actorId,
        email: `${actorId}@example.test`,
        role: "user",
      });
      await next();
    },
    undefined,
    undefined,
    undefined,
    undefined,
    goalGaps,
  );
}

afterAll(async () => {
  if (channels.length > 0) {
    await database
      .delete(conversationGoalGapState)
      .where(inArray(conversationGoalGapState.channelId, channels));
    await database
      .delete(channelsTable)
      .where(inArray(channelsTable.id, channels));
  }
  await database.delete(users).where(eq(users.id, member));
  await database.$client.close();
});

describe("hard locks and budgets", () => {
  test("default and per-thread continuation caps cannot exceed 2", () => {
    const controller = createGoalGapController({
      defaultMaxContinuations: 999,
    });
    expect(controller.getState("t").maxContinuations).toBe(2);
    controller.setBudget("t", { maxContinuations: 50 });
    expect(controller.getState("t").maxContinuations).toBe(2);
  });

  test("exactly at the token or cost budget stops before the next turn", () => {
    const tokens = createGoalGapController({ defaultTokenBudget: 100 });
    const atTokens = tokens.evaluateTurn({
      channelId: "c",
      threadId: "t",
      block: block(["a", "b"]),
      tokensUsed: 100,
    });
    expect(atTokens.shouldContinue).toBe(false);
    expect(atTokens.stopReason).toBe("budget_exceeded");

    const cost = createGoalGapController({
      defaultTokenBudget: 10_000,
      defaultCostCapUsd: 0.5,
    });
    const atCost = cost.evaluateTurn({
      channelId: "c",
      threadId: "t",
      block: block(["a", "b"]),
      tokensUsed: 1,
      costUsd: 0.5,
    });
    expect(atCost.shouldContinue).toBe(false);
    expect(atCost.stopReason).toBe("budget_exceeded");
  });

  test("two stores on the same database fill the two slots and refuse a third", async () => {
    const id = channelId();
    const a = createPersistentGoalGapStore({ database });
    const b = createPersistentGoalGapStore({ database });
    const firstBlocks = block(["a", "b", "c"]);
    const [left, right] = await Promise.all([
      a.claimContinuation({
        channelId: id,
        threadId: "t",
        block: firstBlocks,
        tokensUsed: 10,
      }),
      b.claimContinuation({
        channelId: id,
        threadId: "t",
        block: firstBlocks,
        tokensUsed: 10,
      }),
    ]);
    expect(
      [left, right].filter((result) => result.shouldContinue),
    ).toHaveLength(1);
    expect((await a.getState(id)).continuationCount).toBe(1);

    const second = await a.claimContinuation({
      channelId: id,
      threadId: "t",
      block: block(["b", "c"]),
      tokensUsed: 10,
    });
    expect(second.shouldContinue).toBe(true);
    expect((await b.getState(id)).continuationCount).toBe(2);

    const third = await b.claimContinuation({
      channelId: id,
      threadId: "t",
      block: block(["c"]),
      tokensUsed: 10,
    });
    expect(third.shouldContinue).toBe(false);
    expect(third.stopReason).toBe("max_continuations");
    expect((await a.getState(id)).continuationCount).toBe(2);
  });

  test("a tampered max_continuations row is clamped back to 2", async () => {
    const id = channelId();
    const store = createPersistentGoalGapStore({ database });
    await store.getState(id);
    await database
      .update(conversationGoalGapState)
      .set({ maxContinuations: 9 })
      .where(eq(conversationGoalGapState.channelId, id));
    expect((await store.getState(id)).maxContinuations).toBe(2);
    expect(
      (
        await store.claimContinuation({
          channelId: id,
          threadId: "t",
          block: block(["a", "b", "c"]),
          tokensUsed: 1,
        })
      ).shouldContinue,
    ).toBe(true);
    expect(
      (
        await store.claimContinuation({
          channelId: id,
          threadId: "t",
          block: block(["b", "c"]),
          tokensUsed: 1,
        })
      ).shouldContinue,
    ).toBe(true);
    const third = await store.claimContinuation({
      channelId: id,
      threadId: "t",
      block: block(["c"]),
      tokensUsed: 1,
    });
    expect(third.shouldContinue).toBe(false);
    expect((await store.getState(id)).continuationCount).toBe(2);
  });
});

describe("the real route and the runner share state across replicas", () => {
  test("Stop, Pause and disabling the goal over HTTP stop the runner on a second store", async () => {
    for (const [path, method, body] of [
      ["goal/stop", "POST", undefined],
      ["goal/pause", "POST", undefined],
      ["goal/state", "PATCH", { enabled: false }],
    ] as const) {
      const id = channelId();
      const routeStore = createPersistentGoalGapStore({ database });
      const runnerStore = createPersistentGoalGapStore({ database });
      const routes = routesFor(member, routeStore);
      const response = await routes.request(`/${id}/${path}`, {
        method,
        ...(body
          ? {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }
          : {}),
      });
      expect(response.status).toBe(200);

      const calls: number[] = [];
      const runner = createGoalGapTurnRunner({
        store: runnerStore,
        hasOpenGoal: async () => true,
      });
      await runner.runTurnWithGoalContinuation({
        channelId: id,
        threadId: `${id}-thread`,
        runAgentTurn: async (attempt) => {
          calls.push(attempt);
          return {
            assistantText: goalText(
              attempt === 0 ? ["a", "b", "c"] : ["b", "c"],
            ),
            tokensUsed: 10,
          };
        },
      });
      expect({ path, calls }).toEqual({ path, calls: [0] });
    }
  });

  test("a human message reported on the real activity route resets the counter the runner reads", async () => {
    const id = channelId();
    const routeStore = createPersistentGoalGapStore({ database });
    const runnerStore = createPersistentGoalGapStore({ database });
    const runner = createGoalGapTurnRunner({
      store: runnerStore,
      hasOpenGoal: async () => true,
    });
    await runner.runTurnWithGoalContinuation({
      channelId: id,
      threadId: `${id}-thread`,
      runAgentTurn: async (attempt) => ({
        assistantText: goalText(
          attempt === 0 ? ["a", "b", "c"] : attempt === 1 ? ["b", "c"] : ["c"],
        ),
        tokensUsed: 10,
      }),
    });
    expect((await runnerStore.getState(id)).continuationCount).toBe(2);

    const routes = routesFor(member, routeStore);
    const response = await routes.request(`/${id}/activity`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Uma mensagem humana",
        agentId: null,
        at: new Date().toISOString(),
      }),
    });
    expect(response.status).toBe(204);
    expect((await runnerStore.getState(id)).continuationCount).toBe(0);
  });

  test("a non-member gets 404 on all five goal routes and changes nothing", async () => {
    const id = channelId();
    const goalGaps = createPersistentGoalGapStore({ database });
    const routes = routesFor(outsider, goalGaps);
    for (const [method, path] of [
      ["GET", `/${id}/goal/state`],
      ["PATCH", `/${id}/goal/state`],
      ["POST", `/${id}/goal/stop`],
      ["POST", `/${id}/goal/pause`],
      ["POST", `/${id}/goal/resume`],
    ] as const) {
      const response = await routes.request(path, {
        method,
        ...(method === "PATCH"
          ? {
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ enabled: false }),
            }
          : {}),
      });
      expect(response.status).toBe(404);
    }
    const state = await goalGaps.getState(id);
    expect(state.enabled).toBe(true);
    expect(state.paused).toBe(false);
    expect(state.stoppedByUser).toBe(false);
  });
});

describe("criteria, sub-goals and pause reach the prompt the agent actually sees", () => {
  test("P2: paused, criteria and subGoals stored by the route are missing from loadConversationGoal", async () => {
    const id = channelId();
    const threadId = `${id}-thread`;
    await database
      .insert(users)
      .values({ id: member, email: `${member}@example.test` })
      .onConflictDoNothing();
    await database.insert(channelsTable).values({
      id,
      name: "Canal do objetivo",
      description: "",
      goal: "Fechar o relatório",
      goalStatus: "open",
    });
    await database
      .insert(channelMemberships)
      .values({ channelId: id, userId: member });
    await database
      .insert(intelligenceChannelMappings)
      .values({ userId: member, channelId: id, threadId });
    await database.insert(conversationGoalGapState).values({
      channelId: id,
      paused: true,
      criteria: [{ text: "Aprovar o contrato", met: false }],
      subGoals: [{ title: "Coletar os dados", status: "pending" }],
    });

    const loaded = await loadConversationGoal(database, member)(threadId);
    const line = loaded ? conversationGoalLine(loaded) : "";
    console.info(JSON.stringify({ type: "ataque-54-goal-line", loaded, line }));
    // Safe expectation: the state the route stores is the state the agent is told.
    expect(loaded?.paused).toBe(true);
    expect(loaded?.criteria?.[0]?.text).toBe("Aprovar o contrato");
    expect(line).toContain("pausado");
    expect(line).toContain("Aprovar o contrato");
  });
});

describe("the real loop after a goal closes or with the budget the real path feeds", () => {
  test("P2: closing the goal during the first continuation does not fire a second one", async () => {
    const id = channelId();
    const goalGaps = createPersistentGoalGapStore({ database });
    let goal: string | null = "Fechar o relatório";
    const calls: number[] = [];
    const continueAfter = createGoalActivityContinuation({
      goalGaps,
      channelOf: async () => ({
        goal,
        goalStatus: "open" as const,
        threadId: `${id}-thread`,
      }),
      recordActivity: async () => undefined,
      runContinuationTurn: async ({ attempt }) => {
        calls.push(attempt);
        if (attempt === 1) goal = null; // the person marks the goal done here
        return {
          assistantText: goalText(attempt === 1 ? ["b", "c"] : ["c"]),
        };
      },
    });
    await continueAfter(
      { id: member, role: "user", email: `${member}@example.test` } as never,
      id,
      { text: goalText(["a", "b", "c"]), agentId: `${id}-bot`, at: new Date() },
    );
    console.info(
      JSON.stringify({
        type: "ataque-54-goal-done",
        calls,
        state: await goalGaps.getState(id),
      }),
    );
    // Safe expectation: once the goal is gone, the queued continuation does not run.
    expect(calls).toEqual([1]);
  });

  test("P2: the budget brakes the loop when the turn reports its real usage", async () => {
    const id = channelId();
    const goalGaps = createPersistentGoalGapStore({
      database,
      defaultTokenBudget: 1,
      defaultCostCapUsd: 0.001,
    });
    const calls: number[] = [];
    const continueAfter = createGoalActivityContinuation({
      goalGaps,
      channelOf: async () => ({
        goal: "Fechar o relatório",
        goalStatus: "open" as const,
        threadId: `${id}-thread`,
      }),
      recordActivity: async () => undefined,
      // The shape index.ts wires after task 60: the turn returns the usage it really spent.
      runContinuationTurn: async ({ attempt }) => {
        calls.push(attempt);
        return {
          assistantText: goalText(attempt === 1 ? ["b", "c"] : ["c"]),
          tokensUsed: 2,
          costUsd: 0.002,
        };
      },
    });
    await continueAfter(
      { id: member, role: "user", email: `${member}@example.test` } as never,
      id,
      { text: goalText(["a", "b", "c"]), agentId: `${id}-bot`, at: new Date() },
    );
    const state = await goalGaps.getState(id);
    console.info(
      JSON.stringify({
        type: "ataque-54-goal-budget",
        calls,
        tokensSpent: state.tokensSpent,
        tokenBudget: state.tokenBudget,
        costSpentUsd: state.costSpentUsd,
      }),
    );
    // The budget of one token is gone after the first continuation, so no second one runs.
    expect(calls).toEqual([1]);
    expect(state.tokensSpent).toBeGreaterThan(0);
  });

  test("usageForRun reads the same model_calls the turn writes", async () => {
    const id = channelId();
    const agentId = `${id}-bot`;
    const runId = `goal-gap:${id}:1:${randomUUID()}`;
    await database
      .insert(users)
      .values({ id: member, email: `${member}@example.test` })
      .onConflictDoNothing();
    await database.insert(modelCalls).values([
      {
        userId: member,
        agentId,
        runId,
        provider: "openai",
        model: "gpt-test",
        source: "company_key",
        inputTokens: 100,
        outputTokens: 20,
        costMicroUsd: 1_500,
        priced: true,
      },
      {
        userId: member,
        agentId,
        runId,
        provider: "openai",
        model: "gpt-test",
        source: "company_key",
        inputTokens: 50,
        outputTokens: 10,
        costMicroUsd: 500,
        priced: true,
      },
    ]);
    const usage = createUsageStore({ database: database as never });
    expect(await usage.usageForRun(agentId, runId)).toEqual({
      tokensUsed: 180,
      costUsd: 0.002,
    });
  });

  test("two replicas looping the same channel still stop at two continuations", async () => {
    const id = channelId();
    const storeA = createPersistentGoalGapStore({ database });
    const storeB = createPersistentGoalGapStore({ database });
    const calls: number[] = [];
    const activity = {
      text: goalText(["a", "b", "c"]),
      agentId: `${id}-bot`,
      at: new Date(),
    };
    const hook = (goalGaps: ReturnType<typeof createPersistentGoalGapStore>) =>
      createGoalActivityContinuation({
        goalGaps,
        channelOf: async () => ({
          goal: "Fechar o relatório",
          goalStatus: "open" as const,
          threadId: `${id}-thread`,
        }),
        recordActivity: async () => undefined,
        runContinuationTurn: async ({ attempt }) => {
          calls.push(attempt);
          return {
            assistantText: goalText(attempt === 1 ? ["b", "c"] : ["c"]),
          };
        },
      });
    const actor = {
      id: member,
      role: "user" as const,
      email: `${member}@example.test`,
    };
    await Promise.all([
      hook(storeA)(actor, id, activity),
      hook(storeB)(actor, id, { ...activity, text: goalText(["a", "b", "c"]) }),
    ]);
    const state = await storeA.getState(id);
    console.info(
      JSON.stringify({ type: "ataque-54-goal-replicas", calls, state }),
    );
    expect(calls.length).toBeLessThanOrEqual(2);
    expect(state.continuationCount).toBeLessThanOrEqual(2);
  });
});
