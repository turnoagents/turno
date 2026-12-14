import { expect, jest, test } from "bun:test";
import type { RunAgentInput } from "@ag-ui/client";
import {
  executeNativeApprovalTool,
  NATIVE_TOOL_KEEPALIVE_MS,
  nativeRunScope,
  withinNativeRun,
} from "../src/native-approval";

/**
 * #576: a server-side folder tool can wait minutes for the person's Mac.
 *
 * The run's stream carries nothing while it waits, and the stall watchdog reads that silence as a
 * wedged Bot. The keepalive is the difference between a run that waits for the tool's sentence and
 * one the watchdog ends before the sentence can exist.
 */
test("a native tool says it is alive while it waits (#576)", async () => {
  jest.useFakeTimers();
  try {
    const input = {
      threadId: "keepalive-thread",
      runId: "keepalive-run",
      state: {},
      context: [],
      forwardedProps: {},
      tools: [],
      messages: [
        {
          id: "assistant-call",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "call-1",
              type: "function",
              function: {
                name: "host_run_command",
                arguments: '{"command":"git status"}',
              },
            },
          ],
        },
      ],
    } as unknown as RunAgentInput;
    const heartbeats: string[] = [];
    const scope = nativeRunScope();
    // The contract `executeNativeApprovalTool` needs from the middleware's run. `waitForCall`
    // answers as the captured TOOL_CALL_END would; the heartbeat is what this test observes.
    scope.run = {
      input,
      messages: input.messages,
      state: {},
      waiting: undefined,
      pending: new Set(),
      results: new Map(),
      released: new Set(),
      waitForCall: async () => {},
      keepAlive: (toolCallId: string) => heartbeats.push(toolCallId),
      suspend: async () => {},
      abort: () => {},
    } as never;

    let release!: (value: string) => void;
    const tool = new Promise<string>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });

    const result = withinNativeRun(scope, () =>
      executeNativeApprovalTool(
        "host_run_command",
        { command: "git status" },
        "call-1",
        undefined,
        () => {
          entered();
          return tool;
        },
      ),
    )();

    await started;
    expect(heartbeats).toEqual([]);
    jest.advanceTimersByTime(NATIVE_TOOL_KEEPALIVE_MS);
    expect(heartbeats).toEqual(["call-1"]);
    jest.advanceTimersByTime(NATIVE_TOOL_KEEPALIVE_MS);
    expect(heartbeats).toEqual(["call-1", "call-1"]);

    release("clean");
    await expect(result).resolves.toBe("clean");
    // The interval is gone with the call: no more heartbeats after the result.
    jest.advanceTimersByTime(NATIVE_TOOL_KEEPALIVE_MS);
    expect(heartbeats).toEqual(["call-1", "call-1"]);
  } finally {
    jest.useRealTimers();
  }
});
