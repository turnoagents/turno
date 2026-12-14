import { toVisibleChatItems } from "@/components/channels/chat-messages";
import { stepDetails } from "@/components/channels/tool-activity";
import * as liveWindow from "@/lib/copilot/live-window";

/*
 * THE TWO COSTS #3343 NAMES, FOLLOWED ON A TURN SHAPED AS THE SOAK'S: the SDK copies the agent's
 * conversation at every event, and the transcript reads every step again at every draw. The page
 * runs `holdLiveWindow` as the conversation does, copies what the agent holds at each of a step's
 * events, then draws every item and reads every step's details, as `WorkLine` does. Measured by
 * `live-turn-memory.test.ts` with V8's sampling heap profiler, before and after the port.
 *
 * `?mode=before` draws what the agent holds (the pre-#3343 page); `?mode=after` draws the settled
 * steps in front of it (`withSettled`). `?steps=` sets the turn's length.
 */

const params = new URLSearchParams(location.search);
const steps = Number(params.get("steps") ?? 300);
const after = params.get("mode") !== "before";

const GET = "mcp__fireflies__fireflies_get_transcript";
const threadId = `live-turn-memory-${after ? "after" : "before"}`;
const agentId = "bot-1";

type Message = {
  id: string;
  role: string;
  content: string;
  toolCallId?: string;
  toolCalls?: {
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }[];
};

function connectorResult(step: number, chars = 18_000): string {
  const transcript =
    `[0001:00] Speaker 1: the plan for the quarter is to keep the forecast honest. `.repeat(
      Math.ceil(chars / 80),
    );
  return JSON.stringify(
    `Ran: read only, nothing was changed.\n<untrusted_data source="connector result">\n${transcript.slice(0, chars)}\n</untrusted_data>\n[OpenBot: this answer is 1,000,000 characters long. This is part ${step} of 56: read the next with read_result_part.]`,
  );
}

function step(at: number): Message[] {
  return [
    {
      id: `c${at}`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: `call_${at}`,
          type: "function",
          function: { name: GET, arguments: '{"transcriptId":"MEETING1"}' },
        },
      ],
    },
    {
      id: `r${at}`,
      role: "tool",
      toolCallId: `call_${at}`,
      content: connectorResult(at),
    },
  ];
}

type Subscriber = {
  onEvent?: (params: {
    messages: Message[];
  }) => { messages?: Message[] } | undefined;
};

let messages: Message[] = [
  { id: "ask", role: "user", content: "Read this week's meetings." },
];
const subscribers = new Set<Subscriber>();
const agent = {
  get messages() {
    return messages;
  },
  setMessages(next: Message[]) {
    messages = next;
  },
  subscribe(subscriber: Subscriber) {
    subscribers.add(subscriber);
    return { unsubscribe: () => subscribers.delete(subscriber) };
  },
};

async function run() {
  const live = await import("@/lib/copilot/live-window");
  const settled = (live as { withSettled?: unknown }).withSettled as
    | ((thread: string, held: Message[]) => Message[])
    | undefined;
  const forget = (live as { forgetCutResults?: () => void }).forgetCutResults;
  forget?.();
  liveWindow.holdLiveWindow(agent as never, {
    allowed: () => true,
    threadId,
    agentId,
  });
  const draw = (held: Message[]) =>
    after && settled ? settled(threadId, held) : held;

  const started = performance.now();
  let held = 0;
  let drawn = 0;
  for (let at = 1; at <= steps; at += 1) {
    for (const message of step(at)) {
      messages = [...messages, message];
      for (const subscriber of subscribers) {
        const answer = subscriber.onEvent?.({ messages });
        if (answer?.messages) messages = answer.messages;
      }
      // The SDK copies the conversation as it applies every event.
      structuredClone(messages);
      // The transcript draws every item and reads every step at every draw.
      const items = toVisibleChatItems(draw(messages) as never);
      for (const item of items)
        if (item.kind === "tool") stepDetails(item as never);
      held = messages.length;
      drawn = draw(messages).length;
    }
  }
  (window as unknown as { __bench: unknown }).__bench = {
    mode: after ? "after" : "before",
    steps,
    ms: Math.round(performance.now() - started),
    held,
    drawn,
  };
  (window as unknown as { __done?: boolean }).__done = true;
}

(window as unknown as { __start?: () => Promise<void> }).__start = run;
