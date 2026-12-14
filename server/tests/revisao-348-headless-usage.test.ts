/**
 * #348 r4, G2: a headless turn (a subagent, a routine, a check-in) has no HTTP response for the
 * ledger to read, so the turn runner hands the terminal event's usage to `onRunEnd`, with the run
 * the turn spent from. The host writes it against that run.
 */
import { expect, test } from "bun:test";
import {
  type BaseEvent,
  EventType,
  HttpAgent,
  type RunAgentInput,
} from "@ag-ui/client";
import { createTurnRunner, type RunnerLike } from "@openbot/toolkit/run-turn";
import { Observable } from "rxjs";
import { serverTurnAdmission } from "../src/agents/turn-admission";

const usage = [
  {
    provider: "anthropic.messages",
    model: "claude-test",
    inputTokens: 1000,
    outputTokens: 1000,
  },
];

function turn(terminal: "finished" | "error") {
  const agent = new HttpAgent({
    agentId: "bot",
    url: "https://agent.example/ag-ui",
    fetch: async (_url, init) => {
      const input = JSON.parse(String(init.body)) as RunAgentInput;
      const events: BaseEvent[] = [
        {
          type: EventType.RUN_STARTED,
          threadId: input.threadId,
          runId: input.runId,
        } as BaseEvent,
        terminal === "finished"
          ? ({
              type: EventType.RUN_FINISHED,
              threadId: input.threadId,
              runId: input.runId,
              usage,
            } as BaseEvent)
          : ({
              type: EventType.RUN_ERROR,
              message: "stopped at the ceiling",
              code: "spending_limit_run",
              usage,
            } as BaseEvent),
      ];
      return new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const runner: RunnerLike = {
    run: ({ agent: selected, input }) =>
      new Observable((subscriber) => {
        selected
          .runAgent(input, { onEvent: ({ event }) => subscriber.next(event) })
          .then(
            () => subscriber.complete(),
            (error) => subscriber.error(error),
          );
      }),
    stop: async () => true,
  };
  const ended: Record<string, unknown>[] = [];
  const run = createTurnRunner({
    admission: serverTurnAdmission,
    intelligence: {
      getOrCreateThread: async () => undefined,
      getThreadMessages: async () => ({ messages: [] }),
      ɵacquireThreadLock: async () => undefined,
      ɵrenewThreadLock: async () => undefined,
      ɵcleanupThreadLock: async () => undefined,
    },
    runner,
    buildAgentFor: async () => agent,
    onRunEnd: (end) => {
      ended.push(end);
    },
  });
  return { ended, run };
}

test("a finished subagent turn hands its usage and the root run to onRunEnd", async () => {
  const { ended, run } = turn("finished");
  await run({
    ownerUserId: "owner",
    routineId: "subagent",
    agentId: "bot",
    threadId: "thread-child",
    runId: "run-child",
    budgetRunId: "run-root",
    instruction: "Do the part",
    // A turn with no words ends as "empty"; what matters here is what onRunEnd was told.
  }).catch(() => undefined);
  expect(ended).toHaveLength(1);
  expect(ended[0]).toMatchObject({
    agentId: "bot",
    threadId: "thread-child",
    budgetRunId: "run-root",
    outcome: "ok",
    usage,
  });
});

test("a turn the ceiling ended still hands over what it used", async () => {
  const { ended, run } = turn("error");
  await run({
    ownerUserId: "owner",
    routineId: "subagent",
    agentId: "bot",
    threadId: "thread-child-2",
    runId: "run-child-2",
    instruction: "Do the part",
  }).catch(() => undefined);
  expect(ended).toHaveLength(1);
  expect(ended[0]).toMatchObject({ outcome: "error", usage });
});
