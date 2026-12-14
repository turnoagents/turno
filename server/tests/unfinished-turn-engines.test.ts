import { describe, expect, test } from "bun:test";
import {
  type BaseEvent,
  EventType,
  HttpAgent,
  type RunAgentInput,
} from "@ag-ui/client";
import { HeadlessToolsMiddleware } from "@openbot/toolkit/headless-tools";
import {
  sendBackNotice,
  UNFINISHED_TURN_EVENT,
  unfinishedTurnSignal,
  unfinishedTurnSummary,
} from "../../shared/run-notices";
import {
  MOST_NUDGES,
  sendBackNudgeFor,
} from "../../toolkit/src/unkept-promise";

describe("Unfinished turn detection, send-back nudge, and summary across engines (#718)", () => {
  test("sendBackNudgeFor returns the same sendBackNotice for unkept promises across Claude Code, Codex, OpenCode, LangGraph, and Hermes replies", () => {
    const engineReplies = [
      {
        engine: "claude-code",
        reply:
          "I checked the repository layout. Let me now open the configuration file and update the route.",
      },
      {
        engine: "codex",
        reply:
          "The schema looks clean. Next I'll run the migration check and verify the output.",
      },
      {
        engine: "opencode",
        reply:
          "I found the failing import. I'm going to patch the barrel export now.",
      },
      {
        engine: "langgraph",
        reply: "The first pass is ready. Now I will compare the two snapshots.",
      },
      {
        engine: "hermes",
        reply:
          "First part inspected. Proceeding to fetch the second endpoint now.",
      },
    ];

    for (const { engine, reply } of engineReplies) {
      const nudge = sendBackNudgeFor({
        text: reply,
        parts: [],
        said: reply,
        nudges: 0,
      });
      expect(nudge, `expected nudge for ${engine}`).toBeDefined();
      expect(nudge).toContain(
        "Your turn ended before the work you were given was done.",
      );
      expect(nudge).toContain("Carry on with it now, with your own tools.");
    }
  });

  test("sendBackNudgeFor includes open routine checklist items when a turn stops with words alone", () => {
    const nudge = sendBackNudgeFor({
      text: "I finished reading the inbox.",
      parts: ["Read the inbox", "Draft the weekly digest", "Post to Slack"],
      said: "1. Done\nI finished reading the inbox.",
      nudges: 0,
    });

    expect(nudge).toBeDefined();
    expect(nudge).toBe(
      sendBackNotice(
        "These parts of the routine are still open: 2. Draft the weekly digest; 3. Post to Slack. Do them now, or close each one by its number as Done, Blocked (with the reason) or Skipped (with the reason).",
      ),
    );
  });

  test("sendBackNudgeFor stops after MOST_NUDGES consecutive send-backs or when work is concluded", () => {
    const capped = sendBackNudgeFor({
      text: "I will fetch the rest now.",
      parts: [],
      said: "I will fetch the rest now.",
      nudges: MOST_NUDGES,
    });
    expect(capped).toBeUndefined();

    const concluded = sendBackNudgeFor({
      text: "All three files have been updated and verified.",
      parts: ["Read the inbox", "Draft the weekly digest"],
      said: "1. Done\n2. Done\nAll three files have been updated and verified.",
      nudges: 0,
    });
    expect(concluded).toBeUndefined();
  });

  test("unfinishedTurnSummary and unfinishedTurnSignal cover step limit, time limit, context limit, and provider error", () => {
    const cases = [
      {
        reason: "steps" as const,
        done: ["search_files", "edit_file"],
        left: 'You ended your turn saying "Now I will run the test suite" without calling a tool.',
        expectedSubstring:
          "This turn stopped because it reached the step limit.",
      },
      {
        reason: "time" as const,
        done: ["fetch_metrics"],
        left: "The turn was interrupted before the final answer was completed.",
        expectedSubstring:
          "This turn stopped because it reached the time limit.",
      },
      {
        reason: "context" as const,
        done: [],
        left: "The turn stopped before completing the requested work.",
        expectedSubstring:
          "This turn stopped because it reached the context limit.",
      },
      {
        reason: "provider" as const,
        done: ["query_db"],
        left: 'Parts of the task you have not marked done yet: 2. "Send summary".',
        expectedSubstring:
          "This turn stopped because the model provider returned an error.",
      },
    ];

    for (const item of cases) {
      const summary = unfinishedTurnSummary(item);
      expect(summary).toContain(item.expectedSubstring);
      if (item.done.length > 0) {
        expect(summary).toContain(`What was done: ${item.done.join(", ")}.`);
      } else {
        expect(summary).toContain(
          "What was done: no steps completed before the turn stopped.",
        );
      }
      expect(summary).toContain(`What is left: ${item.left}`);

      const decoded = unfinishedTurnSignal({
        name: UNFINISHED_TURN_EVENT,
        value: item,
      });
      expect(decoded).toEqual({
        reason: item.reason,
        done: item.done,
        left: item.left,
      });
    }
  });
});

function lifecycle(input: RunAgentInput, body: BaseEvent[]): BaseEvent[] {
  return [
    {
      type: EventType.RUN_STARTED,
      threadId: input.threadId,
      runId: input.runId,
    },
    ...body,
    {
      type: EventType.RUN_FINISHED,
      threadId: input.threadId,
      runId: input.runId,
    },
  ];
}

function reply(text: string): BaseEvent[] {
  return [
    {
      type: EventType.TEXT_MESSAGE_START,
      messageId: "reply",
      role: "assistant",
    },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "reply", delta: text },
    { type: EventType.TEXT_MESSAGE_END, messageId: "reply" },
  ];
}

/** A remote engine (Claude Code, Codex, OpenCode, LangGraph or Hermes) reached over AG-UI. */
function remoteTurn(
  events: (input: RunAgentInput, index: number) => BaseEvent[],
) {
  const requests: RunAgentInput[] = [];
  const agent = new HttpAgent({
    agentId: "bot",
    url: "https://agent.example/ag-ui",
    fetch: async (_url, init) => {
      const request = JSON.parse(String(init.body)) as RunAgentInput;
      requests.push(request);
      return new Response(
        events(request, requests.length - 1)
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  return { requests, agent };
}

const pingTool = {
  definition: {
    name: "ping",
    description: "Answer with pong",
    parameters: { type: "object", properties: {} },
  },
  execute: async () => "pong",
};

function toolCall(name: string, id: string): BaseEvent[] {
  return [
    {
      type: EventType.TOOL_CALL_START,
      toolCallId: id,
      toolCallName: name,
      parentMessageId: `message-${id}`,
    },
    { type: EventType.TOOL_CALL_ARGS, toolCallId: id, delta: "{}" },
    { type: EventType.TOOL_CALL_END, toolCallId: id },
  ];
}

async function runMiddleware(
  agent: HttpAgent,
  options: { maxSegments?: number; tools?: (typeof pingTool)[] } = {},
): Promise<BaseEvent[]> {
  const middleware = new HeadlessToolsMiddleware(
    options.tools ?? [],
    undefined,
    { maxSegments: options.maxSegments },
  );
  const events: BaseEvent[] = [];
  await new Promise<void>((resolve, reject) =>
    middleware
      .run(
        {
          threadId: "thread",
          runId: "run",
          messages: [
            { id: "ask", role: "user", content: "Check ENG-1 and ENG-2." },
          ],
          state: {},
          context: [],
          forwardedProps: {},
          tools: [],
        },
        agent,
      )
      .subscribe({
        next: (event) => events.push(event),
        error: reject,
        complete: resolve,
      }),
  );
  return events;
}

describe("an unfinished remote turn is sent back on the wire (#718)", () => {
  test("a promise-only engine is sent back twice, never three times, and the nudges stay off the transcript", async () => {
    const remote = remoteTurn((input, index) =>
      lifecycle(input, [
        ...reply("I'll fetch the rest now."),
        {
          type: EventType.MESSAGES_SNAPSHOT,
          messages: [
            ...input.messages,
            {
              id: `assistant-${index}`,
              role: "assistant",
              content: "I'll fetch the rest now.",
            },
          ],
        },
      ]),
    );

    const events = await runMiddleware(remote.agent, { maxSegments: 10 });

    // One request and two send-backs: the cap is consecutive twice.
    expect(remote.requests).toHaveLength(3);
    const sent = remote.requests.map((request) =>
      request.messages
        .filter(
          (message) =>
            typeof message.id === "string" &&
            message.id.startsWith("send-back:"),
        )
        .map((message) => message.id),
    );
    // One nudge at a time: the previous send-back is not replayed into the next request.
    expect(sent).toEqual([[], ["send-back:1"], ["send-back:2"]]);
    // The nudge is for the model only: no snapshot carries it out to the app.
    for (const event of events) {
      if (event.type !== EventType.MESSAGES_SNAPSHOT) continue;
      const snapshot = event as BaseEvent & {
        messages?: { id?: unknown }[];
      };
      expect(
        snapshot.messages?.some(
          (message) =>
            typeof message.id === "string" &&
            message.id.startsWith("send-back:"),
        ),
      ).toBe(false);
    }
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  });

  test("a provider error carries the reason, what was done and what is left", async () => {
    const remote = remoteTurn((input) => [
      {
        type: EventType.RUN_STARTED,
        threadId: input.threadId,
        runId: input.runId,
      },
      ...reply("I inspected the repository."),
      {
        type: EventType.RUN_ERROR,
        code: "provider_error",
        message: "The model provider returned an error: 500",
      },
    ]);

    const events = await runMiddleware(remote.agent);

    const custom = events.find(
      (event) =>
        event.type === EventType.CUSTOM && event.name === UNFINISHED_TURN_EVENT,
    ) as BaseEvent & { value?: unknown };
    expect(unfinishedTurnSignal(custom)?.reason).toBe("provider");
    const error = events.find(
      (event) => event.type === EventType.RUN_ERROR,
    ) as BaseEvent & { message?: string };
    // The provider's own sentence is kept; the structured summary travels in the CUSTOM event,
    // which is what the app draws (and what a client without that handler can summarize).
    expect(error.message).toBe("The model provider returned an error: 500");
    expect(unfinishedTurnSignal(custom)?.left).toBe("Check ENG-1 and ENG-2.");
  });

  test("a context-window error is reported as a context stop, not a generic provider one", async () => {
    const remote = remoteTurn((input) => [
      {
        type: EventType.RUN_STARTED,
        threadId: input.threadId,
        runId: input.runId,
      },
      ...reply("I read the first file."),
      {
        type: EventType.RUN_ERROR,
        code: "provider_context_too_long",
        message: "maximum context length exceeded",
      },
    ]);

    const events = await runMiddleware(remote.agent);

    const custom = events.find(
      (event) =>
        event.type === EventType.CUSTOM && event.name === UNFINISHED_TURN_EVENT,
    ) as BaseEvent & { value?: unknown };
    expect(unfinishedTurnSignal(custom)?.reason).toBe("context");
    const error = events.find(
      (event) => event.type === EventType.RUN_ERROR,
    ) as BaseEvent & { message?: string };
    expect(error.message).toContain(
      "This turn stopped because it reached the context limit.",
    );
  });

  test("the continuation limit is reported as a step stop, with the goal still to do", async () => {
    const remote = remoteTurn((input) =>
      lifecycle(input, toolCall("ping", "ping-1")),
    );

    const events = await runMiddleware(remote.agent, {
      maxSegments: 0,
      tools: [pingTool],
    });

    const custom = events.find(
      (event) =>
        event.type === EventType.CUSTOM && event.name === UNFINISHED_TURN_EVENT,
    ) as BaseEvent & { value?: unknown };
    expect(unfinishedTurnSignal(custom)?.reason).toBe("steps");
    const error = events.find(
      (event) => event.type === EventType.RUN_ERROR,
    ) as BaseEvent & { message?: string };
    expect(error.message).toContain(
      "This turn stopped because it reached the step limit.",
    );
    expect(error.message).toContain("What is left: Check ENG-1 and ENG-2.");
  });
});
