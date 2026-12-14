import { describe, expect, test } from "bun:test";
import {
  BOT_PAUSED_REASON,
  configureBotLifecycle,
  isBotPaused,
  resetBotLifecycleForTests,
} from "../src/agents/lifecycle";
import { createPausedRunGate, pausedRunRefusal } from "../src/copilot";
import { createRoutineRunner } from "../src/routines/runner";
import type { RoutineStore } from "../src/routines/store";

/**
 * #377, D19 (CEO, 21/11) — pausing a Bot stops everything, and every way work starts refuses with
 * a reason instead of swallowing the request.
 *
 * THE ONE THE NIGHT MISSED WAS THE CONVERSATION. Routines, hops and deliveries already asked
 * `isBotPaused` where headless work starts; a message a person typed did not, so a paused Bot went
 * on answering. The refusal now lives on the server's `agent/run`, which is what the composer
 * posts to — hiding the screen would not stop a client that posts to it directly.
 */

const PERSON = "person-1";
const BOT = "bot-1";

/** A lifecycle database whose single Bot is paused or not. */
function withPause(paused: boolean): void {
  const row = [{ pausedAt: paused ? new Date("2026-11-21T10:00:00Z") : null }];
  const query = {
    from: () => query,
    where: () => query,
    limit: async () => row,
  };
  configureBotLifecycle({
    database: { select: () => query } as unknown as Parameters<
      typeof configureBotLifecycle
    >[0]["database"],
  });
}

describe("the conversation's run, refused on the server (#377, D19)", () => {
  test("a paused Bot answers a message with a 409 that names the code", () => {
    expect(pausedRunRefusal(true)).toEqual({
      status: 409,
      body: {
        error: "agent_paused",
        code: "agent_paused",
        message: "This agent is paused. Resume it to keep talking.",
      },
    });
  });

  test("a running Bot is admitted, so the gate adds nothing to a normal turn", () => {
    expect(pausedRunRefusal(false)).toBeNull();
  });

  test("the code is the one the conversation draws its sentence and Resume button from", () => {
    // If either side renames it, a refused turn is left with no way to lift the pause.
    expect(pausedRunRefusal(true)?.body.code).toBe("agent_paused");
  });

  test("the gate refuses a message to a paused Bot with the 409 the screen reads", async () => {
    const gate = createPausedRunGate(async () => true);
    const refusal = await gate(PERSON, BOT);

    expect(refusal?.status).toBe(409);
    expect(await refusal?.json()).toEqual({
      error: "agent_paused",
      code: "agent_paused",
      message: "This agent is paused. Resume it to keep talking.",
    });
  });

  test("the gate lets a running Bot through, so nothing changes for a normal turn", async () => {
    const gate = createPausedRunGate(async () => false);
    expect(await gate(PERSON, BOT)).toBeNull();
  });

  test("a pause read that fails does not turn every message into a 409", async () => {
    const gate = createPausedRunGate(async () => {
      throw new Error("database unavailable");
    });
    expect(await gate(PERSON, BOT)).toBeNull();
  });

  test("the answer follows the person's own pause, read per run", async () => {
    withPause(true);
    expect(await isBotPaused(PERSON, BOT)).toBe(true);
    const gate = createPausedRunGate(isBotPaused);
    expect((await gate(PERSON, BOT))?.status).toBe(409);

    withPause(false);
    expect(await isBotPaused(PERSON, BOT)).toBe(false);
    expect(await createPausedRunGate(isBotPaused)(PERSON, BOT)).toBeNull();
    resetBotLifecycleForTests();
  });
});

describe("a routine firing for a paused Bot (#377, D19)", () => {
  test("is skipped with the pause reason and never starts a turn", async () => {
    withPause(true);
    const finished: unknown[][] = [];
    let turns = 0;
    const runner = createRoutineRunner({
      routineStore: {
        async runContext() {
          return {
            routineId: "routine-1",
            ownerUserId: PERSON,
            agentId: BOT,
            channelId: "channel-1",
            instruction: "Diga oi.",
            enabled: true,
          };
        },
        async finishRun(...args: unknown[]) {
          finished.push(args);
        },
        async claimExecutionChannel() {
          return true;
        },
      } as unknown as RoutineStore,
      channelStore: {
        async create() {
          return { id: "done-1", threadId: "thread-1" };
        },
      } as never,
      runTurn: async () => {
        turns += 1;
        return { replyText: "" };
      },
    });

    await runner.run("routine_run_1");

    expect(turns).toBe(0);
    expect(finished).toEqual([["routine_run_1", "skipped", BOT_PAUSED_REASON]]);
    resetBotLifecycleForTests();
  });
});
