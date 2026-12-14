import { afterEach, expect, test } from "bun:test";
import { HttpAgent, type RunAgentInput } from "@ag-ui/client";
import { InMemoryAgentRunner, ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { of } from "rxjs";

afterEach(() => ɵGLOBAL_STORE.clear());

test("two runs that reuse a tool call id keep separate arguments in reloaded history", async () => {
  const threadId = "reused-tool-call";
  const runner = new InMemoryAgentRunner();
  const agent = new HttpAgent({ url: "http://localhost/unused" });
  const received: RunAgentInput[] = [];
  const streamed: unknown[] = [];
  agent.run = (input: RunAgentInput) => {
    received.push(input);
    if (input.runId === "approval-result")
      return of(
        { type: "RUN_STARTED", threadId, runId: input.runId },
        {
          type: "TOOL_CALL_RESULT",
          toolCallId: "call_1",
          messageId: "approved-result",
          role: "tool",
          content: "approved",
        },
        { type: "RUN_FINISHED", threadId, runId: input.runId },
      ) as ReturnType<HttpAgent["run"]>;
    return of(
      { type: "RUN_STARTED", threadId, runId: input.runId },
      {
        type: "TOOL_CALL_START",
        toolCallId: "call_1",
        toolCallName: "lookup",
        parentMessageId: `a-${input.runId}`,
      },
      {
        type: "TOOL_CALL_ARGS",
        toolCallId: "call_1",
        delta: input.runId === "r1" ? '{"q":1}' : '{"q":2}',
      },
      { type: "TOOL_CALL_END", toolCallId: "call_1" },
      { type: "RUN_FINISHED", threadId, runId: input.runId },
    ) as ReturnType<HttpAgent["run"]>;
  };
  for (const runId of ["r1", "r2"]) {
    const messages = runner.getThreadMessages(threadId);
    agent.setMessages(messages);
    const input = {
      threadId,
      runId,
      messages,
      state: {},
      tools: [],
      context: [],
      forwardedProps: {},
    };
    await new Promise<void>((resolve, reject) =>
      runner.run({ threadId, agent, input }).subscribe({
        next: (event) => streamed.push(event),
        complete: resolve,
        error: reject,
      }),
    );
  }
  const calls = runner
    .getThreadMessages(threadId)
    .flatMap((m) => ("toolCalls" in m ? (m.toolCalls ?? []) : []));
  expect(calls.map((c) => c.function.arguments)).toEqual([
    '{"q":1}',
    '{"q":2}',
  ]);
  expect(calls.map((c) => c.id)).toEqual(["call_1", "call_1~rr2"]);
  expect(
    streamed
      .filter((event) => (event as { type: string }).type === "TOOL_CALL_START")
      .map((event) => (event as { toolCallId: string }).toolCallId),
  ).toEqual(["call_1", "call_1"]);
  // A later run must send the provider its own IDs even after a history reload.
  const reloaded = runner.getThreadMessages(threadId);
  const wireMessages = reloaded.map((message) => ({
    ...message,
    ...("toolCalls" in message && message.toolCalls
      ? {
          toolCalls: message.toolCalls.map((call) => ({
            ...call,
            id: "call_1",
          })),
        }
      : {}),
  }));
  agent.setMessages(wireMessages);
  const next = {
    threadId,
    runId: "r3",
    messages: wireMessages,
    state: {},
    tools: [],
    context: [],
    forwardedProps: {},
  };
  await new Promise<void>((resolve, reject) =>
    runner
      .run({ threadId, agent, input: next })
      .subscribe({ complete: resolve, error: reject }),
  );
  const providerIds = received[2]?.messages.flatMap((m) =>
    "toolCalls" in m ? (m.toolCalls ?? []).map((c) => c.id) : [],
  );
  expect(providerIds).toEqual(["call_1", "call_1"]);
  const savedAgain = runner
    .getThreadMessages(threadId)
    .flatMap((m) =>
      "toolCalls" in m ? (m.toolCalls ?? []).map((c) => c.id) : [],
    );
  expect(savedAgain).toEqual(["call_1", "call_1~rr2", "call_1~rr3"]);
  const beforeApproval = runner.getThreadMessages(threadId);
  agent.setMessages(beforeApproval);
  await new Promise<void>((resolve, reject) =>
    runner
      .run({
        threadId,
        agent,
        input: { ...next, runId: "approval-result", messages: beforeApproval },
      })
      .subscribe({ complete: resolve, error: reject }),
  );
  const result = runner
    .getThreadMessages(threadId)
    .find((message) => message.id === "approved-result");
  expect(result && "toolCallId" in result && result.toolCallId).toBe(
    "call_1~rr3",
  );
});

test("an original provider ID containing ~r is never truncated", async () => {
  const threadId = "provider-with-marker";
  const runner = new InMemoryAgentRunner();
  const agent = new HttpAgent({ url: "http://localhost/unused" });
  const rawId = "provider~rnot-an-alias";
  const observed: string[] = [];
  agent.run = (input: RunAgentInput) =>
    of(
      { type: "RUN_STARTED", threadId, runId: input.runId },
      {
        type: "TOOL_CALL_START",
        toolCallId: rawId,
        toolCallName: "lookup",
        parentMessageId: "m1",
      },
      { type: "TOOL_CALL_ARGS", toolCallId: rawId, delta: "{}" },
      { type: "TOOL_CALL_END", toolCallId: rawId },
      { type: "RUN_FINISHED", threadId, runId: input.runId },
    ) as ReturnType<HttpAgent["run"]>;
  const input = {
    threadId,
    runId: "r1",
    messages: [],
    state: {},
    tools: [],
    context: [],
    forwardedProps: {},
  };
  await new Promise<void>((resolve, reject) =>
    runner.run({ threadId, agent, input }).subscribe({
      next: (event) => {
        if (event.type === "TOOL_CALL_START") observed.push(event.toolCallId);
      },
      complete: resolve,
      error: reject,
    }),
  );
  expect(observed).toEqual([rawId]);
  const saved = runner.getThreadMessages(threadId);
  agent.setMessages(saved);
  const previousRun = agent.run;
  agent.run = (request) => {
    observed.push(
      ...request.messages.flatMap((m) =>
        "toolCalls" in m ? (m.toolCalls ?? []).map((c) => c.id) : [],
      ),
    );
    return previousRun(request);
  };
  await new Promise<void>((resolve, reject) =>
    runner
      .run({
        threadId,
        agent,
        input: { ...input, runId: "r2", messages: saved },
      })
      .subscribe({ complete: resolve, error: reject }),
  );
  expect(observed).toEqual([rawId, rawId]);
});
