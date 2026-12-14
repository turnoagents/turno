import { describe, expect, test } from "bun:test";
import {
  createGoalGapController,
  createGoalGapTurnRunner,
  createPersistentGoalGapStore,
} from "../src/channels/goal-gaps";
import { createChannelRoutes } from "../src/channels/routes";

function makeRequireUser(userId = "user-1") {
  return async (
    context: { set: (key: string, value: unknown) => void },
    next: () => Promise<void>,
  ) => {
    context.set("actor", { id: userId, role: "user", email: "u@acme.example" });
    await next();
  };
}

function goalText(falta: string[]): string {
  // The server parser reads `falta: a; b; c` (or a JSON goal-gaps block); a YAML list is not a block.
  return `Andamento do turno.\nfalta: ${falta.join("; ")}\n`;
}

describe("#704 goal-gaps — Sentinel P3 fixes, persistent CAS, turn runner, and routes", () => {
  test("Sentinel P3 #1: defaultMaxContinuations is hard-clamped to <= 2", () => {
    const controller = createGoalGapController({
      defaultMaxContinuations: 999,
    });
    const state = controller.getState("thread-1");
    expect(state.maxContinuations).toBe(2);

    controller.setBudget("thread-1", { maxContinuations: 50 });
    expect(controller.getState("thread-1").maxContinuations).toBe(2);
  });

  test("Sentinel P3 #2: reaching exact tokenBudget or costCapUsd stops before overshooting", () => {
    const controller = createGoalGapController({
      defaultTokenBudget: 1000,
      defaultCostCapUsd: 0.5,
    });
    const r1 = controller.evaluateTurn({
      channelId: "ch-1",
      threadId: "th-1",
      block: {
        feito: ["a"],
        falta: ["b", "c"],
        proximo: "b",
        dependsOnHuman: false,
      },
      tokensUsed: 1000,
      costUsd: 0.1,
    });
    expect(r1.shouldContinue).toBe(false);
    expect(r1.stopReason).toBe("budget_exceeded");
  });

  test("real turn runner: open goal runs initial turn + 2 continuations then stops with max_continuations", async () => {
    const store = createPersistentGoalGapStore();
    const runner = createGoalGapTurnRunner({
      store,
      hasOpenGoal: async () => true,
    });

    const script = [
      goalText(["item 1", "item 2", "item 3"]),
      goalText(["item 2", "item 3"]),
      goalText(["item 3"]),
      goalText(["item 4"]), // must never run
    ];

    const result = await runner.runTurnWithGoalContinuation({
      channelId: "ch-open",
      threadId: "th-open",
      runAgentTurn: async (attempt) => ({
        assistantText: script[attempt]!,
        tokensUsed: 100,
        costUsd: 0.01,
      }),
    });

    expect(result.calls).toBe(3); // 1 initial + 2 auto-continuations
    expect(result.lastResult?.shouldContinue).toBe(false);
    expect(result.lastResult?.stopReason).toBe("max_continuations");
  });

  test("real turn runner: stops immediately on no_progress when falta does not shrink", async () => {
    const store = createPersistentGoalGapStore();
    const runner = createGoalGapTurnRunner({
      store,
      hasOpenGoal: async () => true,
    });

    const result = await runner.runTurnWithGoalContinuation({
      channelId: "ch-noprog",
      threadId: "th-noprog",
      runAgentTurn: async () => ({
        assistantText: goalText(["item 1", "item 2"]),
        tokensUsed: 100,
      }),
    });

    expect(result.calls).toBe(2);
    expect(result.lastResult?.stopReason).toBe("no_progress");
  });

  test("real turn runner: Stop pressed mid-flight prevents queued continuation from firing", async () => {
    const store = createPersistentGoalGapStore();
    const runner = createGoalGapTurnRunner({
      store,
      hasOpenGoal: async () => true,
    });

    const result = await runner.runTurnWithGoalContinuation({
      channelId: "ch-stop",
      threadId: "th-stop",
      runAgentTurn: async (attempt) => {
        if (attempt === 0) {
          // User clicks Stop before the queued continuation begins
          queueMicrotask(() => {
            void store.stop("ch-stop");
          });
        }
        return {
          assistantText: goalText(attempt === 0 ? ["a", "b", "c"] : ["b", "c"]),
          tokensUsed: 50,
        };
      },
    });

    expect(result.calls).toBe(1);
    const snap = await store.getState("ch-stop");
    expect(snap.stoppedByUser).toBe(true);
  });

  test("real turn runner: human message resets continuation count", async () => {
    const store = createPersistentGoalGapStore();
    const runner = createGoalGapTurnRunner({
      store,
      hasOpenGoal: async () => true,
    });

    await runner.runTurnWithGoalContinuation({
      channelId: "ch-reset",
      threadId: "th-reset",
      runAgentTurn: async (attempt) => ({
        assistantText: goalText(
          attempt === 0 ? ["a", "b", "c"] : attempt === 1 ? ["b", "c"] : ["c"],
        ),
        tokensUsed: 50,
      }),
    });
    expect((await store.getState("ch-reset")).continuationCount).toBe(2);

    await runner.onHumanMessage("ch-reset");
    expect((await store.getState("ch-reset")).continuationCount).toBe(0);
  });

  test("concurrency race: 2 simultaneous claimContinuation calls cannot both win the same slot", async () => {
    const store = createPersistentGoalGapStore();
    const block = {
      feito: ["done 1"],
      falta: ["remaining 1", "remaining 2"],
      proximo: "remaining 1",
      dependsOnHuman: false,
    };

    const [a, b] = await Promise.all([
      store.claimContinuation({
        channelId: "ch-race",
        threadId: "th-race",
        block,
        tokensUsed: 100,
      }),
      store.claimContinuation({
        channelId: "ch-race",
        threadId: "th-race",
        block,
        tokensUsed: 100,
      }),
    ]);

    const winners = [a, b].filter((r) => r.shouldContinue);
    const losers = [a, b].filter((r) => !r.shouldContinue);
    expect(winners.length).toBe(1);
    expect(losers.length).toBe(1);
    expect(losers[0]?.raceLost).toBe(true);
    expect((await store.getState("ch-race")).continuationCount).toBe(1);
  });

  test("HTTP routes: member can read/patch/pause/resume/stop goal state; non-member gets 404", async () => {
    const goalGaps = createPersistentGoalGapStore();
    const fakeStore = {
      get: async (actor: { id: string }, channelId: string) =>
        actor.id === "user-1" && channelId === "ch-1"
          ? {
              id: "ch-1",
              name: "Bot",
              agentIds: ["a1"],
              threadId: "th-1",
              active: true,
              projectId: null,
              lastMessageAt: null,
              mainAgentId: "a1",
            }
          : null,
    } as never;

    const memberRoutes = createChannelRoutes(
      fakeStore,
      makeRequireUser("user-1") as never,
      undefined,
      undefined,
      undefined,
      undefined,
      goalGaps,
    );

    const getRes = await memberRoutes.request("/ch-1/goal/state");
    expect(getRes.status).toBe(200);
    expect(((await getRes.json()) as { enabled: boolean }).enabled).toBe(true);

    const patchRes = await memberRoutes.request("/ch-1/goal/state", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as { enabled: boolean }).enabled).toBe(
      false,
    );

    const pauseRes = await memberRoutes.request("/ch-1/goal/pause", {
      method: "POST",
    });
    expect(pauseRes.status).toBe(200);
    expect(((await pauseRes.json()) as { paused: boolean }).paused).toBe(true);

    const resumeRes = await memberRoutes.request("/ch-1/goal/resume", {
      method: "POST",
    });
    expect(resumeRes.status).toBe(200);
    expect(((await resumeRes.json()) as { paused: boolean }).paused).toBe(
      false,
    );

    const stopRes = await memberRoutes.request("/ch-1/goal/stop", {
      method: "POST",
    });
    expect(stopRes.status).toBe(200);
    expect(
      ((await stopRes.json()) as { stoppedByUser: boolean }).stoppedByUser,
    ).toBe(true);

    // Non-member is denied with 404
    const outsiderRoutes = createChannelRoutes(
      fakeStore,
      makeRequireUser("intruder-2") as never,
      undefined,
      undefined,
      undefined,
      undefined,
      goalGaps,
    );
    for (const [method, path] of [
      ["GET", "/ch-1/goal/state"],
      ["PATCH", "/ch-1/goal/state"],
      ["POST", "/ch-1/goal/stop"],
      ["POST", "/ch-1/goal/pause"],
      ["POST", "/ch-1/goal/resume"],
    ] as const) {
      const res = await outsiderRoutes.request(path, {
        method,
        ...(method === "PATCH"
          ? {
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ enabled: false }),
            }
          : {}),
      });
      expect(res.status).toBe(404);
    }
  });

  test("Sentinel P2.2: PATCH /goal/state validates criteria and subGoals arrays", async () => {
    const goalGaps = createPersistentGoalGapStore();
    const fakeStore = {
      get: async () => ({
        id: "ch-1",
        name: "Bot",
        agentIds: ["a1"],
        threadId: "th-1",
        active: true,
        projectId: null,
        lastMessageAt: null,
        mainAgentId: "a1",
      }),
    } as never;
    const routes = createChannelRoutes(
      fakeStore,
      makeRequireUser("user-1") as never,
      undefined,
      undefined,
      undefined,
      undefined,
      goalGaps,
    );

    const badCriteria = await routes.request("/ch-1/goal/state", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ criteria: [{ id: "", text: 123, met: "yes" }] }),
    });
    expect(badCriteria.status).toBe(400);

    const badSubGoals = await routes.request("/ch-1/goal/state", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        subGoals: [{ id: "s1", title: "ok", status: "invalid" }],
      }),
    });
    expect(badSubGoals.status).toBe(400);

    const validPatch = await routes.request("/ch-1/goal/state", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        criteria: [{ id: "c1", text: "Pass tests", met: false }],
        subGoals: [{ id: "s1", title: "Write tests", status: "open" }],
      }),
    });
    expect(validPatch.status).toBe(200);
  });

  test("Sentinel P2.3: closing goal mid-loop stops queued continuation immediately", async () => {
    const store = createPersistentGoalGapStore();
    let isOpen = true;
    const runner = createGoalGapTurnRunner({
      store,
      hasOpenGoal: async () => isOpen,
    });

    const result = await runner.runTurnWithGoalContinuation({
      channelId: "ch-close-mid",
      threadId: "th-close-mid",
      runAgentTurn: async (attempt) => {
        if (attempt === 0) {
          // Goal concluded while turn 0 was running
          isOpen = false;
        }
        return {
          assistantText: goalText(attempt === 0 ? ["a", "b", "c"] : ["b", "c"]),
          tokensUsed: 100,
        };
      },
    });

    expect(result.calls).toBe(1);
  });
});
