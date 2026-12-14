import { describe, expect, test } from "bun:test";
import type { BaseEvent } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import {
  FINISH_CHECK_EVENT,
  type FinishCheckSignal,
  NO_ANSWER_FINISH_CHECK,
} from "@openbot/shared/run-notices";
import { BuiltInAgentWithSaneHistory } from "@openbot/toolkit/chat-runtime/agents";
import { parametersFor } from "@openbot/toolkit/granted-tool";

/**
 * #608: a run that used tools and then ended without a word gets one finish check, with tools off,
 * and answers from what it already has. The check is bounded and never repeats a tool step.
 */

const usage = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

type Seen = {
  toolChoice?: string;
  last: string;
  promptLength: number;
};

function fakeModel(
  calls: Seen[],
  afterTool: "answer" | "empty",
  hangCheck = false,
) {
  return {
    specificationVersion: "v3" as const,
    provider: "fake",
    modelId: "fake",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("Only streamed here.");
    },
    doStream: async (options: {
      toolChoice?: { type: string };
      tools?: unknown[];
      prompt: { role: string; content?: unknown }[];
    }) => {
      const last = options.prompt.at(-1);
      const lastText =
        last && Array.isArray(last.content)
          ? last.content
              .map((part: { text?: unknown }) =>
                typeof part.text === "string" ? part.text : "",
              )
              .join("")
          : "";
      calls.push({
        ...(options.toolChoice ? { toolChoice: options.toolChoice.type } : {}),
        last: lastText,
        promptLength: options.prompt.length,
      });
      const step = calls.length;
      if (hangCheck && step === 3) {
        type Signal = {
          aborted: boolean;
          addEventListener?: (event: string, listener: () => void) => void;
        };
        const signal = (options as { abortSignal?: Signal }).abortSignal;
        return {
          stream: new ReadableStream({
            start(controller) {
              const stop = () =>
                controller.error(
                  new DOMException("The run was aborted.", "AbortError"),
                );
              if (signal?.aborted) return stop();
              signal?.addEventListener?.("abort", stop);
            },
          }),
        };
      }
      const parts = !options.tools?.length
        ? [
            { type: "stream-start", warnings: [] },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage,
            },
          ]
        : step === 1
          ? [
              { type: "stream-start", warnings: [] },
              {
                type: "tool-call",
                toolCallId: "call-1",
                toolName: "search",
                input: "{}",
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                usage,
              },
            ]
          : step === 2
            ? [
                { type: "stream-start", warnings: [] },
                {
                  type: "finish",
                  finishReason: { unified: "stop", raw: "stop" },
                  usage,
                },
              ]
            : afterTool === "answer"
              ? [
                  { type: "stream-start", warnings: [] },
                  { type: "text-start", id: "answer" },
                  {
                    type: "text-delta",
                    id: "answer",
                    delta: "A resposta veio depois da verificação.",
                  },
                  { type: "text-end", id: "answer" },
                  {
                    type: "finish",
                    finishReason: { unified: "stop", raw: "stop" },
                    usage,
                  },
                ]
              : [
                  { type: "stream-start", warnings: [] },
                  {
                    type: "finish",
                    finishReason: { unified: "stop", raw: "stop" },
                    usage,
                  },
                ];
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  };
}

function configuration(
  calls: Seen[],
  afterTool: "answer" | "empty",
  hangCheck = false,
) {
  return {
    model: fakeModel(calls, afterTool, hangCheck) as never,
    prompt: "Work.",
    maxSteps: 5,
    tools: [
      {
        name: "search",
        description: "Search.",
        parameters: parametersFor({ type: "object", properties: {} } as never),
        execute: async () => "A result.",
      },
    ],
  } as BuiltInAgentConfiguration;
}

async function run(
  calls: Seen[],
  afterTool: "answer" | "empty",
  heard: BaseEvent[] = [],
) {
  const agent = new BuiltInAgentWithSaneHistory(
    configuration(calls, afterTool),
    { observe: (events) => events },
  );
  agent.threadId = "thread";
  agent.setMessages([{ id: "ask", role: "user", content: "Find it." }]);
  let text = "";
  await agent.runAgent(
    {},
    {
      onEvent: ({ event }: { event: BaseEvent }) => {
        heard.push(event);
        if (event.type === "TEXT_MESSAGE_CONTENT")
          text += (event as BaseEvent & { delta: string }).delta;
      },
    },
  );
  return text;
}

describe("the finish check (#608)", () => {
  test("a tool step followed by an empty turn gets one answer, with tools off", async () => {
    const calls: Seen[] = [];
    expect(await run(calls, "answer")).toBe(
      "A resposta veio depois da verificação.",
    );
    expect(calls).toHaveLength(3);
    expect(calls[2]?.toolChoice).toBe("none");
    expect(calls[2]?.last).toContain(NO_ANSWER_FINISH_CHECK);
  });

  test("a check that is also empty does not run a second time", async () => {
    const calls: Seen[] = [];
    expect(await run(calls, "empty")).toBe("");
    expect(calls).toHaveLength(3);
    expect(calls[2]?.toolChoice).toBe("none");
  });

  test("a turn with no tool steps is not continued", async () => {
    const calls: Seen[] = [];
    const agent = new BuiltInAgentWithSaneHistory(
      {
        ...configuration(calls, "empty"),
        maxSteps: 5,
        tools: [],
      },
      { observe: (events) => events },
    );
    agent.threadId = "thread";
    agent.setMessages([{ id: "ask", role: "user", content: "Say nothing." }]);
    await agent.runAgent({}, {});
    expect(calls.every((call) => call.toolChoice !== "none")).toBe(true);
    expect(
      calls.every((call) => !call.last.includes(NO_ANSWER_FINISH_CHECK)),
    ).toBe(true);
  });
});

describe("the finish check's own signal (#608 r2)", () => {
  const signals = (events: BaseEvent[]): FinishCheckSignal[] =>
    events
      .filter(
        (event) =>
          event.type === "CUSTOM" &&
          (event as { name?: string }).name === FINISH_CHECK_EVENT,
      )
      .map((event) => (event as { value: FinishCheckSignal }).value);

  test("starts before the check's answer and ends before the run finishes", async () => {
    const calls: Seen[] = [];
    const events: BaseEvent[] = [];
    expect(await run(calls, "answer", events)).toBe(
      "A resposta veio depois da verificação.",
    );
    expect(signals(events)).toEqual([
      { checking: true },
      { checking: false, empty: false },
    ]);
    const started = events.findIndex(
      (event) =>
        (event as { name?: string }).name === FINISH_CHECK_EVENT &&
        (event as { value?: FinishCheckSignal }).value?.checking === true,
    );
    const answered = events.findIndex(
      (event) => event.type === "TEXT_MESSAGE_CONTENT",
    );
    const finished = events.findIndex((event) => event.type === "RUN_FINISHED");
    expect(started).toBeGreaterThan(-1);
    expect(started).toBeLessThan(answered);
    expect(answered).toBeLessThan(finished);
  });

  test("a check that is also empty says so, so the turn is not silent", async () => {
    const calls: Seen[] = [];
    const events: BaseEvent[] = [];
    expect(await run(calls, "empty", events)).toBe("");
    expect(signals(events)).toEqual([
      { checking: true },
      { checking: false, empty: true },
    ]);
  });

  test("a run with no tool step has no check to signal", async () => {
    const calls: Seen[] = [];
    const events: BaseEvent[] = [];
    const agent = new BuiltInAgentWithSaneHistory(
      {
        ...configuration(calls, "empty"),
        maxSteps: 5,
        tools: [],
      },
      { observe: (events) => events },
    );
    agent.threadId = "thread";
    agent.setMessages([{ id: "ask", role: "user", content: "Say nothing." }]);
    await agent.runAgent(
      {},
      {
        onEvent: ({ event }: { event: BaseEvent }) => events.push(event),
      },
    );
    expect(signals(events)).toEqual([]);
  });
});

describe("a new message during the check (#608 r2)", () => {
  test("ends the check before its answer can land", async () => {
    const calls: Seen[] = [];
    const events: BaseEvent[] = [];
    const agent = new BuiltInAgentWithSaneHistory(
      configuration(calls, "answer", true),
      { observe: (stream) => stream },
    );
    agent.threadId = "thread";
    agent.setMessages([{ id: "ask", role: "user", content: "Find it." }]);
    let aborted = false;
    let finished = false;
    await agent
      .runAgent(
        {},
        {
          onEvent: ({ event }: { event: BaseEvent }) => {
            events.push(event);
            if (event.type === "RUN_FINISHED") finished = true;
            const value = (event as { value?: FinishCheckSignal }).value;
            if (
              (event as { name?: string }).name === FINISH_CHECK_EVENT &&
              value?.checking === true
            ) {
              aborted = true;
              agent.abortRun();
            }
          },
        },
      )
      .catch(() => undefined);
    expect(aborted).toBe(true);
    expect(finished).toBe(false);
    const said = events
      .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
      .map((event) => (event as { delta?: string }).delta ?? "")
      .join("");
    expect(said).toBe("");
  });
});
