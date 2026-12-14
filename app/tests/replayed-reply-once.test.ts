import { expect, test } from "bun:test";
import { of } from "rxjs";
import { rebuildsReplayedMessages } from "@/lib/copilot/replay-rebuilds";
import { HttpAgent, type Message } from "@/lib/turno-chat";

/*
 * A BOT'S REPLY COMES OUT ONCE, HOWEVER THE PAGE CAME TO HOLD IT BEFORE A JOIN REPLAYS IT.
 *
 * Found in the two-server kill test, in WebKit: the server running a turn was killed mid-step and
 * another server carried the turn to its answer. The page, which had heard the turn up to the step,
 * read the stored thread, which held that answer whole, and then joined the thread again, which sent
 * everything after the last event the page had heard: the run that wrote the answer, from its first
 * event. The answer was drawn twice in one bubble ("…gave 1.Slow-step report …: gave 1.").
 *
 * The real SDK, its real apply pipeline, and a run source that replays what a join sends; no runtime
 * and no gateway. Ported from CopilotKit/OpenBot, #3777 (MIT).
 */

const BOT = "replay-bot";
const ASKED: Message = { id: "asked", role: "user", content: "Run the step." };
const ANSWER = "Slow-step report: the command gave 1.";
const FIRST = "Slow-step report: ";
const REST = "the command gave 1.";

type Event = Record<string, unknown>;

/**
 * An agent whose runs are the events given, one list per run, and that applies them as the SDK does.
 * A real `HttpAgent` runs its own `run` source and applies every event through `AbstractAgent`.
 */
function agentWith(runs: Event[][]): HttpAgent {
  const agent = new HttpAgent({
    agentId: BOT,
    threadId: "replay-thread",
    url: "http://127.0.0.1/none",
  });
  let run = 0;
  agent.run = ((input: { threadId: string; runId: string }) => {
    const events = runs[run] ?? [];
    run += 1;
    return of(
      ...events.map((event) => ({
        threadId: input.threadId,
        runId: input.runId,
        ...event,
      })),
    );
  }) as unknown as HttpAgent["run"];
  return agent;
}

async function run(agent: HttpAgent, runId: string): Promise<void> {
  await agent.runAgent({ runId } as Parameters<HttpAgent["runAgent"]>[0]);
}

const started = { type: "RUN_STARTED" };
const finished = { type: "RUN_FINISHED", outcome: { type: "success" } };
const begun = (messageId: string) => ({
  type: "TEXT_MESSAGE_START",
  messageId,
  role: "assistant",
});
const piece = (messageId: string, delta: string) => ({
  type: "TEXT_MESSAGE_CONTENT",
  messageId,
  delta,
});
const ended = (messageId: string) => ({
  type: "TEXT_MESSAGE_END",
  messageId,
});
const said = (messageId: string, ...deltas: string[]): Event[] => [
  begun(messageId),
  ...deltas.map((delta) => piece(messageId, delta)),
  ended(messageId),
];

const answers = (agent: HttpAgent): string[] =>
  agent.messages
    .filter((message) => message.role === "assistant")
    .map((message) => message.content)
    // A message that holds only a step has no words of its own.
    .filter(
      (content): content is string =>
        typeof content === "string" && content !== "",
    );

const thought = (messageId: string, ...deltas: string[]): Event[] => [
  { type: "REASONING_START", messageId: "thinking" },
  { type: "REASONING_MESSAGE_START", messageId, role: "reasoning" },
  ...deltas.map((delta) => ({
    type: "REASONING_MESSAGE_CONTENT",
    messageId,
    delta,
  })),
  { type: "REASONING_MESSAGE_END", messageId },
  { type: "REASONING_END", messageId: "thinking" },
];

test("a reply the stored thread held whole, then replayed from its start by a join, comes out once", async () => {
  const agent = agentWith([
    // The person's turn, cut off with the Bot mid-step.
    [
      started,
      {
        type: "TOOL_CALL_START",
        toolCallId: "step",
        toolCallName: "computer_run_command",
      },
      { type: "TOOL_CALL_ARGS", toolCallId: "step", delta: "{}" },
      { type: "TOOL_CALL_END", toolCallId: "step" },
      finished,
    ],
    // Another server carries the turn on to its answer.
    [started, ...said("answer", FIRST, REST), finished],
    // And a join replays that run from its first event, onto a copy the store put here whole.
    [started, ...said("answer", FIRST, REST), finished],
  ]);
  rebuildsReplayedMessages(agent);
  agent.setMessages([ASKED]);
  await run(agent, "cut-off");
  await run(agent, "carried-on");
  expect(answers(agent)).toEqual([ANSWER]);

  // The page reads the stored thread first, which holds that answer whole...
  agent.setMessages([
    ASKED,
    ...agent.messages.filter((message) => message.id !== ASKED.id),
    { id: "answer", role: "assistant", content: ANSWER },
  ]);
  expect(answers(agent)).toContain(ANSWER);

  // ...and then joins again, and is sent the run that carried the turn on, from its start.
  await run(agent, "replayed");
  expect(answers(agent)).toEqual([ANSWER]);
});

test("a piece the held copy already has at exactly that place is not added again", () => {
  // The SDK's own subscriber contract, driven directly: a join that resumes part way through a
  // reply, after a store read put the whole of it in place. The SDK would append the piece again;
  // the rule stops it at the subscriber boundary (`stopPropagation`).
  let events: {
    onTextMessageStartEvent?: (input: {
      event: { messageId: string };
      messages: Message[];
    }) => unknown;
    onTextMessageContentEvent?: (input: {
      event: { messageId: string; delta: string };
      textMessageBuffer: string;
    }) => unknown;
  } = {};
  const agent = {
    messages: [] as Message[],
    subscribe: (subscriber: typeof events) => {
      events = subscriber;
      return { unsubscribe: () => {} };
    },
  } as unknown as HttpAgent;
  rebuildsReplayedMessages(agent);

  expect(events.onTextMessageStartEvent).toBeDefined();
  events.onTextMessageStartEvent!({
    event: { messageId: "answer" },
    messages: [],
  });
  // The stream heard up to here.
  expect(events.onTextMessageContentEvent).toBeDefined();
  expect(
    events.onTextMessageContentEvent!({
      event: { messageId: "answer", delta: FIRST },
      textMessageBuffer: "",
    }),
  ).toBeUndefined();
  // The store's copy holds the whole answer; the piece at this place is already in it.
  expect(
    events.onTextMessageContentEvent!({
      event: { messageId: "answer", delta: REST },
      textMessageBuffer: ANSWER,
    }),
  ).toEqual({ stopPropagation: true });
});

test("a reply heard live that goes on under the same id after a step keeps every part", async () => {
  const agent = agentWith([
    [started, ...said("answer", FIRST), ...said("answer", REST), finished],
  ]);
  rebuildsReplayedMessages(agent);
  agent.setMessages([ASKED]);
  await run(agent, "live");
  expect(answers(agent)).toEqual([ANSWER]);
});

test("reasoning the stored thread held whole, then replayed from its start by a join, comes out once", async () => {
  const THOUGHT = "Run the step, then report it.";
  const agent = agentWith([
    [started, ...thought("thought", THOUGHT)],
    // The page reads the stored thread, which holds that thought whole...
    [
      started,
      ...thought("thought", THOUGHT),
      ...said("answer", ANSWER),
      finished,
    ],
  ]);
  rebuildsReplayedMessages(agent);
  agent.setMessages([ASKED]);
  await run(agent, "going");
  agent.setMessages([
    ASKED,
    { id: "thought", role: "reasoning", content: THOUGHT },
  ] as Message[]);

  // ...and then joins again, and is sent the run that carried the turn on, from its start.
  await run(agent, "carried-on");
  expect(
    agent.messages
      .filter((message) => message.role === "reasoning")
      .map((message) => message.content),
  ).toEqual([THOUGHT]);
});
