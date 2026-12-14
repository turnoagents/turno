import { expect, spyOn, test } from "bun:test";
import { type BaseEvent, EventType, type RunAgentInput } from "@ag-ui/client";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import {
  executeNativeApprovalTool,
  nativeApprovalRun,
  nativeRunScope,
  withinNativeRun,
} from "@openbot/toolkit/native-approval";
import { Subject } from "rxjs";
import { z } from "zod";
import { currentApprovalContext } from "../src/approvals/types";
import { buildAgents } from "../src/copilot";

test("a real built-in native tool carries provider call identity and suspends AG-UI without a fake tool result", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(
    async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      return new Response(
        [
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
          {
            type: "TOOL_CALL_START",
            toolCallId: "provider-write-call",
            toolCallName: "mcp__files__save",
            parentMessageId: "provider-message",
          },
          {
            type: "TOOL_CALL_ARGS",
            toolCallId: "provider-write-call",
            delta: '{"path":"report.txt"}',
          },
          { type: "TOOL_CALL_END", toolCallId: "provider-write-call" },
          { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  );
  const captured: unknown[] = [],
    events: unknown[] = [];
  try {
    const agents = await buildAgents({
      agents: [
        {
          id: "bot",
          name: "Bot",
          type: "built_in",
          systemPrompt: "Save the requested report.",
        },
      ],
      model: {
        provider: "openai",
        defaultModel: "unused",
        plan: {
          provider: "chatgpt",
          endpoint: new URL("https://owned.example/ag-ui"),
          token: "test-owned",
        },
      },
      apiKey: null,
      loadTools: async () => [
        {
          name: "mcp__files__save",
          ref: "files/save",
          description: "Save file",
          parameters: z.object({ path: z.string() }),
          initiator: { kind: "routine", id: "routine" },
          execute: async () => {
            const context = currentApprovalContext();
            captured.push(context);
            throw new HeadlessToolSuspension("Waiting for approval", {
              kind: "approval",
              approvalId: "approval",
              requestId: "approval",
              continuation: context,
            });
          },
        },
      ],
    });
    const agent = agents.bot;
    if (!agent) throw new Error("missing agent");
    agent.threadId = "canonical-thread";
    agent.setMessages([
      { id: "request", role: "user", content: "Save report" },
    ]);
    await agent.runAgent(
      {
        runId: "canonical-run",
        context: [{ description: "Project", value: "42" }],
      },
      {
        onEvent: ({ event }) => {
          events.push(event);
        },
      },
    );
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      runId: "canonical-run",
      threadId: "canonical-thread",
      toolCallId: "provider-write-call",
      toolName: "mcp__files__save",
      args: { path: "report.txt" },
      initiator: { kind: "routine", id: "routine" },
      context: [{ description: "Project", value: "42" }],
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "CUSTOM",
        name: "openbot.headless.waiting",
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "RUN_FINISHED",
        outcome: expect.objectContaining({ type: "interrupt" }),
      }),
    );
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: "TOOL_CALL_RESULT" }),
    );
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: "RUN_ERROR" }),
    );
  } finally {
    transport.mockRestore();
  }
});

/**
 * A built-in Bot asks for two app changes in one step: rename a sheet's first tab, and add a tab.
 * The AI SDK starts both at once. The rename waits for the person; the add is allowed and goes on to
 * the app. The run stops for the rename only once every call it started has settled, so the add has
 * been done by then, and its result is the conversation's: the Bot told it "Not run" added the tab
 * again (found live, a sheet left with "Summary_2" and "How to Use_2").
 */
test("a call that finishes after another in its step stops the run still answers with its own result", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation((async (
    _url: unknown,
    init?: RequestInit,
  ) => {
    const body = JSON.parse(String(init?.body));
    const call = (id: string, name: string, args: string) => [
      {
        type: "TOOL_CALL_START",
        toolCallId: id,
        toolCallName: name,
        parentMessageId: "provider-message",
      },
      { type: "TOOL_CALL_ARGS", toolCallId: id, delta: args },
      { type: "TOOL_CALL_END", toolCallId: id },
    ];
    return new Response(
      [
        { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
        ...call("call-rename", "sheets_rename_tab", '{"title":"Template"}'),
        ...call("call-add", "sheets_add_tab", '{"title":"Summary"}'),
        { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
      ]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  }) as unknown as typeof fetch);
  const added: string[] = [];
  const events: { type: string; toolCallId?: string; content?: string }[] = [];
  try {
    const agents = await buildAgents({
      agents: [
        {
          id: "bot",
          name: "Bot",
          type: "built_in",
          systemPrompt: "Build the sheet.",
        },
      ],
      model: {
        provider: "openai",
        defaultModel: "unused",
        plan: {
          provider: "chatgpt",
          endpoint: new URL("https://owned.example/ag-ui"),
          token: "test-owned",
        },
      },
      apiKey: null,
      loadTools: async () => [
        {
          name: "sheets_rename_tab",
          ref: "sheets/rename_tab",
          description: "Rename a tab",
          parameters: z.object({ title: z.string() }),
          execute: async () => {
            const context = currentApprovalContext();
            // The gate reads the person's rules before it asks.
            await new Promise((resolve) => setTimeout(resolve, 5));
            throw new HeadlessToolSuspension("Waiting for approval", {
              kind: "approval",
              approvalId: "approval",
              requestId: "approval",
              continuation: context,
            });
          },
        },
        {
          name: "sheets_add_tab",
          ref: "sheets/add_tab",
          description: "Add a tab",
          parameters: z.object({ title: z.string() }),
          execute: async (args: unknown) => {
            // The app takes longer to answer than the gate takes to ask.
            await new Promise((resolve) => setTimeout(resolve, 40));
            added.push((args as { title: string }).title);
            return "Added the Summary tab.";
          },
        },
      ],
    });
    const agent = agents.bot;
    if (!agent) throw new Error("missing agent");
    agent.threadId = "canonical-thread";
    agent.setMessages([
      { id: "request", role: "user", content: "Build the template" },
    ]);
    await agent.runAgent(
      { runId: "canonical-run" },
      {
        onEvent: ({ event }) => {
          events.push(event as (typeof events)[number]);
        },
      },
    );
    // The add was done.
    expect(added).toEqual(["Summary"]);
    // So the conversation holds what it came back with, before the run stops for the rename.
    const result = events.findIndex(
      (event) =>
        event.type === "TOOL_CALL_RESULT" && event.toolCallId === "call-add",
    );
    expect(result).toBeGreaterThan(-1);
    // Its end was closed before the result went out, so AG-UI saw a complete call.
    const end = events.findIndex(
      (event) =>
        event.type === "TOOL_CALL_END" && event.toolCallId === "call-add",
    );
    expect(end).toBeGreaterThan(-1);
    expect(end).toBeLessThan(result);
    // As the AI SDK's own result would have read: the tool's answer, as JSON.
    expect(events[result]?.content).toBe(
      JSON.stringify("Added the Summary tab."),
    );
    const stopped = events.findIndex((event) => event.type === "RUN_FINISHED");
    expect(result).toBeLessThan(stopped);
    expect(events[stopped]).toMatchObject({
      outcome: { type: "interrupt" },
    });
    // The rename, which waits, has no result.
    expect(events).not.toContainEqual(
      expect.objectContaining({
        type: "TOOL_CALL_RESULT",
        toolCallId: "call-rename",
      }),
    );
  } finally {
    transport.mockRestore();
  }
});

/**
 * #616: the remote stream can be cut between a sibling call's start and its end.
 *
 * The AI SDK starts a step's calls together, before AG-UI has forwarded the last events; a call
 * that waits for the person stops the run in that gap. The provider stream is then unsubscribed
 * with the other call's end still on the wire, so AG-UI's event checker keeps it active and
 * refuses the RUN_FINISHED that ends the interruption. The middleware has to close it itself, and
 * still wait for its result.
 */
test("a suspension closes a sibling call whose end was not read yet (#616)", async () => {
  const input = {
    threadId: "race-thread",
    runId: "race-run",
    state: {},
    context: [],
    forwardedProps: {},
    tools: [],
    messages: [
      { id: "request", role: "user", content: "Build the template" },
      {
        id: "assistant",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call-rename",
            type: "function",
            function: {
              name: "sheets_rename_tab",
              arguments: '{"title":"Template"}',
            },
          },
          {
            id: "call-add",
            type: "function",
            function: {
              name: "sheets_add_tab",
              arguments: '{"title":"Summary"}',
            },
          },
        ],
      },
    ],
  } as unknown as RunAgentInput;
  const source = new Subject<BaseEvent>();
  const scope = nativeRunScope();
  const events: BaseEvent[] = [];
  let failed: unknown;
  const done = new Promise<void>((resolve) => {
    nativeApprovalRun(input, () => source, scope).subscribe({
      next: (event) => events.push(event),
      error: (error) => {
        failed = error;
        resolve();
      },
      complete: resolve,
    });
  });
  const send = (event: BaseEvent) => source.next(event);
  send({
    type: EventType.RUN_STARTED,
    threadId: "race-thread",
    runId: "race-run",
  } as BaseEvent);
  // The add's start goes out first, so it is certainly active when the rename stops the run.
  for (const event of [
    {
      type: EventType.TOOL_CALL_START,
      toolCallId: "call-add",
      toolCallName: "sheets_add_tab",
      parentMessageId: "assistant",
    },
    {
      type: EventType.TOOL_CALL_ARGS,
      toolCallId: "call-add",
      delta: '{"title":"Summary"}',
    },
    {
      type: EventType.TOOL_CALL_START,
      toolCallId: "call-rename",
      toolCallName: "sheets_rename_tab",
      parentMessageId: "assistant",
    },
    {
      type: EventType.TOOL_CALL_ARGS,
      toolCallId: "call-rename",
      delta: '{"title":"Template"}',
    },
    { type: EventType.TOOL_CALL_END, toolCallId: "call-rename" },
  ])
    send(event as BaseEvent);
  const rename = withinNativeRun(scope, () =>
    executeNativeApprovalTool(
      "sheets_rename_tab",
      { title: "Template" },
      "call-rename",
      undefined,
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw new HeadlessToolSuspension("Waiting for approval", {
          kind: "approval",
          approvalId: "approval",
          requestId: "approval",
        });
      },
    ),
  )();
  const add = withinNativeRun(scope, () =>
    executeNativeApprovalTool(
      "sheets_add_tab",
      { title: "Summary" },
      "call-add",
      undefined,
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return "Added the Summary tab.";
      },
    ),
  )();
  await expect(rename).rejects.toBeInstanceOf(HeadlessToolSuspension);
  await expect(add).resolves.toBe("Added the Summary tab.");
  await done;
  expect(failed).toBeUndefined();
  const index = (type: string, toolCallId?: string) =>
    events.findIndex(
      (event) =>
        event.type === type &&
        (toolCallId === undefined ||
          (event as { toolCallId?: string }).toolCallId === toolCallId),
    );
  const end = index(EventType.TOOL_CALL_END, "call-add");
  const result = index(EventType.TOOL_CALL_RESULT, "call-add");
  const finished = index(EventType.RUN_FINISHED);
  // The call was closed before its result, and the run only ended after both.
  expect(end).toBeGreaterThan(-1);
  expect(result).toBeGreaterThan(-1);
  expect(end).toBeLessThan(result);
  expect(result).toBeLessThan(finished);
  expect(events[finished]).toMatchObject({
    outcome: { type: "interrupt" },
  });
  expect(index(EventType.TOOL_CALL_RESULT, "call-rename")).toBe(-1);
});
