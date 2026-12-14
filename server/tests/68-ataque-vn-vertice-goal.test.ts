/**
 * Sentinel attack suite for the integrated Vértice delivery 54+60 (#704) on top of 778ff2d27.
 *
 * The earlier 54 suite is reused as a regression. This file aims at the real channel path:
 * paused/criteria stored in Postgres must reach the prompt the agent sees, a paused goal must not
 * continue from the activity hook, a queued continuation must not run after "Parar", and the
 * budget must use the run's real model_calls.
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
import { createGoalActivityContinuation } from "../src/channels/goal-continuation";
import { createPersistentGoalGapStore } from "../src/channels/goal-gaps";
import { createChannelRoutes } from "../src/channels/routes";
import { createUsageStore } from "../src/usage/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `ataque-vn-goal-${randomUUID()}`;
const member = `${prefix}-member`;
const bots = [`${prefix}-bot`];
const madeChannels: string[] = [];

function newChannelId() {
  const id = `${prefix}-${madeChannels.length}`;
  madeChannels.push(id);
  return id;
}

const goalText = (falta: string[]) =>
  `Andamento.\nfalta: ${falta.join("; ")}\n`;

async function seedChannel(options?: { paused?: boolean }) {
  const id = newChannelId();
  const threadId = `${id}-thread`;
  await database
    .insert(channelsTable)
    .values({
      id,
      name: "Canal do objetivo",
      description: "",
      goal: "Fechar o relatório",
      goalStatus: "open",
    })
    .onConflictDoNothing();
  await database
    .insert(channelMemberships)
    .values({ channelId: id, userId: member })
    .onConflictDoNothing();
  await database
    .insert(intelligenceChannelMappings)
    .values({ userId: member, channelId: id, threadId })
    .onConflictDoNothing();
  if (options?.paused) {
    await database
      .insert(conversationGoalGapState)
      .values({
        channelId: id,
        paused: true,
        criteria: [{ text: "Aprovar o contrato", met: false }],
        subGoals: [{ title: "Coletar os dados", status: "pending" }],
      })
      .onConflictDoNothing();
  }
  return { id, threadId };
}

const actor = () =>
  ({ id: member, role: "user", email: `${member}@example.test` }) as never;

function fakeChannelStore() {
  return {
    get: async (who: { id: string }, id: string) =>
      who.id === member && madeChannels.includes(id)
        ? {
            id,
            name: "Canal do objetivo",
            agentIds: bots,
            threadId: `${id}-thread`,
            active: true,
            projectId: null,
            lastMessageAt: null,
            mainAgentId: bots[0],
          }
        : null,
    recordActivity: async () => undefined,
  } as never;
}

function channelRoutes(
  goalGaps: ReturnType<typeof createPersistentGoalGapStore>,
) {
  return createChannelRoutes(
    fakeChannelStore(),
    async (context, next) => {
      context.set("actor", {
        id: member,
        email: `${member}@example.test`,
        role: "user",
      } as never);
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
  if (madeChannels.length > 0) {
    await database
      .delete(conversationGoalGapState)
      .where(inArray(conversationGoalGapState.channelId, madeChannels));
    await database
      .delete(intelligenceChannelMappings)
      .where(inArray(intelligenceChannelMappings.channelId, madeChannels));
    await database
      .delete(channelMemberships)
      .where(inArray(channelMemberships.channelId, madeChannels));
    await database
      .delete(channelsTable)
      .where(inArray(channelsTable.id, madeChannels));
  }
  await database.delete(users).where(eq(users.id, member));
  await database.$client.close();
});

describe("#704 on the real channel path", () => {
  test("the route that pauses the goal is the row the prompt reads", async () => {
    await database
      .insert(users)
      .values({ id: member, email: `${member}@example.test` })
      .onConflictDoNothing();
    const { id, threadId } = await seedChannel();
    const goalGaps = createPersistentGoalGapStore({ database });
    const routes = channelRoutes(goalGaps);
    const patched = await routes.request(`/${id}/goal/state`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        paused: true,
        criteria: [{ id: "crit-1", text: "Aprovar o contrato", met: false }],
        subGoals: [{ id: "sub-1", title: "Coletar os dados", status: "open" }],
      }),
    });
    expect(patched.status).toBe(200);
    const loaded = await loadConversationGoal(database, member)(threadId);
    const line = loaded ? conversationGoalLine(loaded) : "";
    console.info(
      JSON.stringify({
        type: "ataque-vn-goal-route-to-prompt",
        status: patched.status,
        state: await goalGaps.getState(id),
        line,
      }),
    );
    expect((await goalGaps.getState(id)).paused).toBe(true);
    expect(loaded?.paused).toBe(true);
    expect(loaded?.criteria?.[0]?.text).toBe("Aprovar o contrato");
    expect(line).toContain("pausado");
    expect(line).toContain("Aprovar o contrato");
  });

  test("paused, criteria and sub-goals stored in Postgres reach the prompt line", async () => {
    await database
      .insert(users)
      .values({ id: member, email: `${member}@example.test` })
      .onConflictDoNothing();
    const { threadId } = await seedChannel({ paused: true });
    const loaded = await loadConversationGoal(database, member)(threadId);
    const line = loaded ? conversationGoalLine(loaded) : "";
    console.info(JSON.stringify({ type: "ataque-vn-goal-line", loaded, line }));
    expect(loaded?.paused).toBe(true);
    expect(loaded?.criteria?.[0]?.text).toBe("Aprovar o contrato");
    expect(loaded?.subGoals?.[0]?.title).toBe("Coletar os dados");
    expect(line).toContain("pausado");
    expect(line).toContain("Aprovar o contrato");
    expect(line).toContain("Coletar os dados");
    // A paused goal must not invite the model to keep reporting gaps as if it were running.
    expect(line).not.toContain("Ao final da resposta");
  });

  test("pause survives a fresh store instance (the replica that does not hold the in-memory state)", async () => {
    const { id } = await seedChannel();
    const first = createPersistentGoalGapStore({ database });
    await first.pause(id);
    const replica = createPersistentGoalGapStore({ database });
    expect((await replica.getState(id)).paused).toBe(true);
  });

  test("a paused goal does not continue from the activity hook", async () => {
    const { id } = await seedChannel({ paused: true });
    const goalGaps = createPersistentGoalGapStore({ database });
    const calls: number[] = [];
    const continueAfter = createGoalActivityContinuation({
      goalGaps,
      channelOf: async () => ({
        goal: "Fechar o relatório",
        goalStatus: "open" as const,
        threadId: `${id}-thread`,
      }),
      recordActivity: async () => undefined,
      runContinuationTurn: async ({ attempt }) => {
        calls.push(attempt);
        return { assistantText: goalText(["b"]) };
      },
    });
    await continueAfter(actor(), id, {
      text: goalText(["a", "b"]),
      agentId: bots[0]!,
      at: new Date(),
    });
    console.info(
      JSON.stringify({
        type: "ataque-vn-goal-paused-hook",
        calls,
        state: await goalGaps.getState(id),
      }),
    );
    expect(calls).toEqual([]);
    expect((await goalGaps.getState(id)).continuationCount).toBe(0);
  });

  test("Parar takes effect for a continuation already queued behind another activity report", async () => {
    const { id } = await seedChannel();
    const goalGaps = createPersistentGoalGapStore({ database });
    const calls: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const continueAfter = createGoalActivityContinuation({
      goalGaps,
      channelOf: async () => ({
        goal: "Fechar o relatório",
        goalStatus: "open" as const,
        threadId: `${id}-thread`,
      }),
      recordActivity: async () => undefined,
      runContinuationTurn: async ({ attempt }) => {
        calls.push(attempt);
        if (attempt === 1) {
          started();
          await gate;
        }
        return { assistantText: goalText(["b"]) };
      },
    });
    const first = continueAfter(actor(), id, {
      text: goalText(["a", "b"]),
      agentId: bots[0]!,
      at: new Date(),
    });
    await running;
    const queued = continueAfter(actor(), id, {
      text: goalText(["a", "b"]),
      agentId: bots[0]!,
      at: new Date(),
    });
    await goalGaps.stop(id);
    release();
    await Promise.all([first, queued]);
    console.info(
      JSON.stringify({
        type: "ataque-vn-goal-stop-queued",
        calls,
        state: await goalGaps.getState(id),
      }),
    );
    // The in-flight continuation already ran; the queued report must not add another turn.
    expect(calls).toEqual([1]);
    expect((await goalGaps.getState(id)).stoppedByUser).toBe(true);
  });

  test("the real usage of a run brakes a one-token budget", async () => {
    const { id } = await seedChannel();
    const runId = `goal-gap:${id}:1:${randomUUID()}`;
    await createUsageStore({ database }).record({
      userId: member,
      agentId: bots[0]!,
      runId,
      fxE4: 5_000,
      entries: [
        {
          provider: "openai",
          model: "gpt-test",
          source: "company_key",
          inputTokens: 120,
          outputTokens: 60,
          costMicroUsd: 2_000,
          priced: true,
        },
      ],
    });
    const usage = await createUsageStore({ database }).usageForRun(
      bots[0]!,
      runId,
    );
    console.info(JSON.stringify({ type: "ataque-vn-goal-usage", usage }));
    expect(usage).toEqual({ tokensUsed: 180, costUsd: 0.002 });

    const goalGaps = createPersistentGoalGapStore({
      database,
      defaultTokenBudget: 1,
      defaultCostCapUsd: 1,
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
      runContinuationTurn: async ({ attempt }) => {
        calls.push(attempt);
        return {
          assistantText: goalText(["b"]),
          tokensUsed: usage.tokensUsed,
          costUsd: usage.costUsd,
        };
      },
    });
    await continueAfter(actor(), id, {
      text: goalText(["a", "b"]),
      agentId: bots[0]!,
      at: new Date(),
    });
    const state = await goalGaps.getState(id);
    console.info(
      JSON.stringify({
        type: "ataque-vn-goal-budget",
        calls,
        tokensSpent: state.tokensSpent,
        tokenBudget: state.tokenBudget,
      }),
    );
    // The first continuation spends 180 tokens; the next claim sees the budget of 1 and stops.
    expect(calls).toEqual([1]);
    expect(state.tokensSpent).toBeGreaterThanOrEqual(180);
  });
});
