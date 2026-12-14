import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { BaseEvent, Message, RunAgentInput } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { of } from "rxjs";
import { requestForCall } from "@/lib/approvals";
import {
  forgetCallIdsForTests,
  renamedCall,
  serverCallId,
} from "@/lib/copilot/call-id-alias";
import { uniqueCallIds } from "@/lib/copilot/reused-call-ids";
import { HttpAgent } from "@/lib/turno-chat";
import { settleReactWork } from "./settle-react-work";

/*
 * THE BUG THIS PINS: a conversation goes mute after a "Deny".
 *
 * An MCP call is held for approval, the person denies it, the server carries the turn on in a
 * continuation this browser only watches, and the person asks for the same tool again. The server
 * stops that run for the new approval and the browser draws no card until the page is reloaded.
 *
 * The cause is `@ag-ui/client`'s apply step, which folds a TOOL_CALL_START into ANY assistant message
 * that already carries a call with that id. A provider that reuses call ids between runs never gets a
 * second message: its arguments are appended to the first call's, and the run waiting for the person
 * leaves no row for a card. Real providers do reuse ids; the QA model on the test stack repeats
 * `call_1` on every run.
 *
 * These drive a real HttpAgent with a canned event stream, so they fail on the SDK's behaviour and
 * not on anything this app writes.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => forgetCallIdsForTests());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const CALL = "call_1";

/** The messages that carry a tool call, which is the union member `Message` does not narrow to. */
function messagesWithCalls(messages: readonly Message[]) {
  return messages.filter(
    (message) =>
      ((message as { toolCalls?: unknown[] }).toolCalls ?? []).length > 0,
  ) as { toolCalls?: { id: string; function: { arguments: string } }[] }[];
}

/** One run: the call, its arguments, and the stop for an approval of it. */
function heldRun(runId: string, args: string): BaseEvent[] {
  return [
    { type: "RUN_STARTED", threadId: "t", runId },
    {
      type: "TOOL_CALL_START",
      toolCallId: CALL,
      toolCallName: "mcp__qamail__send_email",
      parentMessageId: `parent-${runId}`,
    },
    { type: "TOOL_CALL_ARGS", toolCallId: CALL, delta: args },
    { type: "TOOL_CALL_END", toolCallId: CALL },
    {
      type: "RUN_FINISHED",
      threadId: "t",
      runId,
      outcome: {
        type: "interrupt",
        interrupts: [
          {
            id: CALL,
            reason: "tool_call",
            toolCallId: CALL,
            metadata: { openbotWaiting: { kind: "approval", threadId: "t" } },
          },
        ],
      },
    },
  ] as BaseEvent[];
}

/** An agent that answers a run by replaying the events handed to it. */
function replaying(events: Record<string, BaseEvent[]>) {
  const agent = new HttpAgent({ url: "http://127.0.0.1/none" });
  const sent: Message[][] = [];
  agent.run = (raw: unknown) => {
    const input = raw as RunAgentInput;
    sent.push(input.messages as Message[]);
    return of(
      ...(events[input.runId] ?? [
        { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
        {
          type: "RUN_FINISHED",
          threadId: input.threadId,
          runId: input.runId,
          outcome: { type: "success" },
        },
      ]),
    ) as ReturnType<HttpAgent["run"]>;
  };
  return { agent, sent };
}

async function twoRuns(middleware: boolean) {
  const { agent, sent } = replaying({
    "run-1": heldRun("run-1", '{"to":"a@example.com"}'),
    "run-2": heldRun("run-2", '{"to":"b@example.com"}'),
  });
  // Installed first, as the app installs it: before the run that reuses an id.
  if (middleware) uniqueCallIds(agent);

  agent.setMessages([{ id: "u1", role: "user", content: "first" }]);
  await agent.runAgent({ runId: "run-1" } as Parameters<
    typeof agent.runAgent
  >[0]);
  // The person answered the first card, and the server carried the turn on.
  agent.pendingInterrupts = [];
  await agent.runAgent({ runId: "run-2" } as Parameters<
    typeof agent.runAgent
  >[0]);
  return { agent, sent };
}

test("without the rename, a reused call id is merged into the first message (the bug)", async () => {
  const { agent } = await twoRuns(false);
  const carrying = messagesWithCalls(agent.messages as Message[]);
  expect(carrying.length).toBe(1);
});

test("each run keeps its own message, arguments and row for its card", async () => {
  const { agent } = await twoRuns(true);
  const carrying = messagesWithCalls(agent.messages as Message[]);

  expect(carrying.length).toBe(2);
  const [first, second] = carrying.map(
    (message) =>
      (
        message as {
          toolCalls?: { id: string; function: { arguments: string } }[];
        }
      ).toolCalls?.[0],
  );
  // The first call's arguments are not polluted by the second run's.
  expect(first?.function.arguments).toBe('{"to":"a@example.com"}');
  expect(second?.function.arguments).toBe('{"to":"b@example.com"}');
  expect(first?.id).toBe(CALL);
  expect(second?.id).not.toBe(CALL);
  // The second row can still find the server's request, filed under the provider's id.
  expect(renamedCall(second?.id ?? "")).toBe(true);
  expect(serverCallId(second?.id ?? "")).toBe(CALL);
  // The wait is still the server's, with the id it issued.
  expect(agent.pendingInterrupts.map((interrupt) => interrupt.id)).toEqual([
    CALL,
  ]);
});

test("the card of the second run finds the request the server filed under the reused id", async () => {
  // The rename has to have happened for the alias to be known; two runs make it so.
  const { agent } = await twoRuns(true);
  const renamed = (agent.messages as Message[])
    .filter(
      (message) => (message as { toolCalls?: unknown[] }).toolCalls?.length,
    )
    .map(
      (message) =>
        (message as { toolCalls?: { id: string }[] }).toolCalls?.[0]?.id ?? "",
    )
    .at(-1);
  const filed = (runId: string, id: string, status: string) => ({
    id,
    status,
    createdAt: "2026-11-13T10:00:00Z",
    action: { toolCallId: CALL, runId },
  });
  const requests = [
    filed("run-1", "first", "completed"),
    filed("run-2", "second", "pending"),
  ];
  // The row of the second run is keyed by the renamed id; the inbox knows only the provider's.
  expect(renamed).not.toBe(CALL);
  expect(requestForCall(requests, renamed ?? "", "run-2")?.id).toBe("second");
  expect(requestForCall(requests, renamed ?? "", "run-1")).toBeUndefined();
});

test("what leaves this browser carries the provider's ids again", async () => {
  const { agent, sent } = await twoRuns(true);
  // A third turn sends the whole conversation, both runs' calls included.
  agent.pendingInterrupts = [];
  await agent.runAgent({ runId: "run-3" } as Parameters<
    typeof agent.runAgent
  >[0]);
  const outgoing = sent.at(-1) ?? [];
  const calls = outgoing.flatMap(
    (message) => (message as { toolCalls?: { id: string }[] }).toolCalls ?? [],
  );
  const results = outgoing.flatMap((message) =>
    message.role === "tool" ? [message.toolCallId] : [],
  );
  expect(calls.map((call) => call.id)).toEqual([CALL, CALL]);
  expect(results.every((id) => id === CALL)).toBe(true);
});

test("a run with fresh ids is passed through untouched", async () => {
  const { agent, sent } = replaying({
    "run-1": heldRun("run-1", '{"to":"a@example.com"}'),
  });
  uniqueCallIds(agent);
  agent.setMessages([{ id: "u1", role: "user", content: "first" }]);
  await agent.runAgent({ runId: "run-1" } as Parameters<
    typeof agent.runAgent
  >[0]);
  const call = (agent.messages as Message[]).find(
    (message) => (message as { toolCalls?: unknown[] }).toolCalls?.length,
  ) as { toolCalls?: { id: string }[] } | undefined;
  const callId = call?.toolCalls?.[0]?.id;
  expect(callId).toBe(CALL);
  expect(sent[0].every((message) => message.id === "u1")).toBe(true);
});

test("a persisted alias still finds its approval after page state is lost", () => {
  forgetCallIdsForTests();
  const call = "call_1~rrun-2";
  const pending = {
    id: "second",
    status: "pending",
    createdAt: "2026-11-13T10:05:00Z",
    action: { toolCallId: "call_1", runId: "run-2" },
  };
  expect(serverCallId(call)).toBe("call_1");
  expect(requestForCall([pending], call, "run-2")?.id).toBe("second");
  expect(requestForCall([pending], call, "run-1")).toBeUndefined();
});

test("after reload both approve and deny continuations restore persisted tool ids", async () => {
  for (const decision of ["approve", "deny"]) {
    forgetCallIdsForTests();
    const { agent, sent } = replaying({});
    uniqueCallIds(agent);
    agent.setMessages([
      {
        id: "m1",
        role: "assistant",
        toolCalls: [
          {
            id: "call_1~rrun-2",
            type: "function",
            function: { name: "tool", arguments: "{}" },
          },
        ],
      },
      {
        id: "result",
        role: "tool",
        toolCallId: "call_1~rrun-2",
        content: decision,
      },
    ] as Message[]);
    await agent.runAgent({ runId: `next-${decision}` } as Parameters<
      typeof agent.runAgent
    >[0]);
    const [request = []] = sent;
    expect(
      (request[0] as { toolCalls: { id: string }[] }).toolCalls[0]?.id,
    ).toBe("call_1");
    expect((request[1] as { toolCallId: string }).toolCallId).toBe("call_1");
  }
});
