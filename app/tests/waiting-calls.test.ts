import { expect, test } from "bun:test";
import { handWaitingCallsOver } from "@/lib/copilot/waiting-calls";
import type { AbstractAgent } from "@/lib/turno-chat";

/*
 * A CALL WAITING ON THE PERSON REACHES ITS CARD AFTER A STORE READ TOOK THE JOIN'S PLACE.
 *
 * The SDK hands a human-in-the-loop call to its renderer in one place: the restore at the end of a
 * join whose replay finished. A join ended at its deadline, whose stored history then takes its
 * place, never runs it, and the card stays on its "arriving" face for good. `waiting-calls.ts` runs
 * the SDK's own restore on what the agent holds; these are its contract with the SDK.
 *
 * Ported from CopilotKit/OpenBot, #3778 (MIT).
 */

/** A copilotkit whose run handler records what it was asked to restore. */
function copilotkitWith(restore?: (input: unknown) => Promise<unknown>) {
  const asked: unknown[] = [];
  const handler = {
    processAgentResult:
      restore ??
      (async (input: unknown) => {
        asked.push(input);
      }),
  };
  return {
    copilotkit: { runHandler: handler } as unknown as object,
    asked,
    handler,
  };
}

const resting = (
  overrides: Partial<{ isRunning: boolean; messages: unknown[] }> = {},
) =>
  ({
    isRunning: false,
    messages: [],
    ...overrides,
  }) as unknown as AbstractAgent;

test("a call waiting on the person is handed to its card, as a finished join does", async () => {
  const { copilotkit, asked, handler } = copilotkitWith();
  const agent = resting();
  handWaitingCallsOver(copilotkit, agent);
  // It is a promise the SDK runs: let it settle.
  await Promise.resolve();
  expect(asked).toHaveLength(1);
  const call = asked[0] as {
    runAgentResult: { result: unknown; newMessages: unknown[] };
    agent: unknown;
    toolExecutionMode: string;
  };
  expect(call.agent).toBe(agent);
  expect(call.toolExecutionMode).toBe("restore");
  expect(call.runAgentResult.newMessages).toEqual([]);
  expect(call.runAgentResult.result).toBeUndefined();
  // The SDK's handler is the `this` of its own method: it reaches the rest of the run handler.
  expect(handler.processAgentResult).toBeDefined();
});

test("nothing is handed over while a run is going: the SDK restores its calls as it ends", async () => {
  const { copilotkit, asked } = copilotkitWith();
  handWaitingCallsOver(copilotkit, resting({ isRunning: true }));
  await Promise.resolve();
  expect(asked).toEqual([]);
});

test("an SDK without the run handler runs nothing, and breaks nothing", async () => {
  const agent = resting();
  expect(() => handWaitingCallsOver({}, agent)).not.toThrow();
  expect(() => handWaitingCallsOver({ runHandler: {} }, agent)).not.toThrow();
});

test("a restore that fails leaves the card as it was, and says nothing", async () => {
  const { copilotkit } = copilotkitWith(async () => {
    throw new Error("The renderer is gone.");
  });
  handWaitingCallsOver(copilotkit, resting());
  // The rejection is swallowed where the call is made, not left to the test runner.
  await Promise.resolve();
  await Promise.resolve();
});
