import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import i18n from "@/i18n";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { quietRunPeriod, RUN_ENDED_UNHEARD } from "@/lib/copilot/quiet-run";
import { TurnoChatProvider, useFrontendTool } from "@/lib/turno-chat";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * A run whose stream goes silent while the run goes on is joined again, and the conversation shows
 * what it missed, without a reload.
 *
 * FOUND IN THE RONDA OF 30/11, from CopilotKit/OpenBot #2419 (MIT): a long answer stopped reaching
 * the page about a minute in, on a step still "In progress", with Stop up. The stream was never
 * closed and never failed: it just brought nothing more. The run went on for thirteen minutes on
 * the server and answered, and all that time the page asked the server, heard "a run is going",
 * and waited on a stream that would bring nothing. The page now lets go of that stream and joins
 * the thread again: what it missed is replayed and the rest streams in.
 *
 * End to end in the app: the real chat and the CopilotKit core, against a runtime that answers as
 * the real one does. The run's own stream carries its first words and then goes silent; the join
 * replays the thread so far and carries what the run says next.
 */

const BOT = "silent-run-bot";
const ASKED = "Plan my week";
const OPENING = "Looking at your calendar.";
const MISSED = " Two meetings on Tuesday.";
const DONE = " Your week is planned.";
const STEP = "fixture_step";
const channel: AgentChannel = {
  id: "silent-run-channel",
  name: "Silent run",
  agentIds: [BOT],
  threadId: "silent-run-thread",
  active: true,
  lastMessageAt: "2026-11-30T00:00:00.000Z",
};
const NativeResponse = globalThis.Response;
const encoder = new TextEncoder();

let originalFetch: typeof fetch;
let originalSocket: typeof WebSocket;
let runs: RunAgentInput[] = [];
/** The thread as the runtime has stored it. */
let stored: Message[] = [];
/** Everything the run has streamed, run after run: what a join replays. */
let recorded: unknown[] = [];
/** The run live on the thread, and the joins following it. */
let live: {
  runId: string;
  followers: Set<ReadableStreamDefaultController<Uint8Array>>;
} | null = null;
/** Lets the test end the run on the server, after the page has joined again. */
let finishRun: () => void = () => {};
let stopRequests: string[] = [];
let stepsRunHere = 0;

class QuietSocket {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  send() {}
  close() {}
}

const frame = (event: unknown) =>
  encoder.encode(`data: ${JSON.stringify(event)}\n\n`);

function sse(events: unknown[]) {
  return new NativeResponse(events.map((event) => frame(event)).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function streaming(
  start: (controller: ReadableStreamDefaultController<Uint8Array>) => void,
) {
  return new NativeResponse(new ReadableStream<Uint8Array>({ start }), {
    headers: { "content-type": "text/event-stream" },
  });
}

/** One event of the live run, to every join following it. */
function record(event: unknown): void {
  recorded.push(event);
  for (const follower of live?.followers ?? []) {
    try {
      follower.enqueue(frame(event));
    } catch {
      // A join this browser cancelled is no longer a follower; a real server drops it too.
      live?.followers.delete(follower);
    }
  }
}

function remember(messages: Message[]) {
  const known = new Set(stored.map((message) => message.id));
  stored = [...stored, ...messages.filter((message) => !known.has(message.id))];
}

/** The run: its first words reach this browser's own stream, then that stream goes silent. */
function run(input: RunAgentInput): Response {
  runs.push(input);
  const messageId = `reply-${input.runId}`;
  remember(input.messages.filter((message) => message.role === "user"));
  live = { runId: input.runId, followers: new Set() };
  const opening = [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: OPENING },
  ];
  for (const event of opening) record(event);
  const ending = new Promise<void>((resolve) => {
    finishRun = resolve;
  });
  return streaming((own) => {
    for (const event of opening) own.enqueue(frame(event));
    void (async () => {
      /*
       * On the server the run goes on: a step answers, the reply continues. None of it is written
       * to the stream this browser started, which stays open and silent, as the service that
       * carries it did. A join of the thread gets the replay and then these events.
       */
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (!live) return;
      const step = `step-${input.runId}`;
      record({
        type: "TOOL_CALL_START",
        toolCallId: step,
        toolCallName: STEP,
        parentMessageId: messageId,
      });
      record({
        type: "TOOL_CALL_RESULT",
        messageId: `result-${input.runId}`,
        toolCallId: step,
        content: '{"ok":true}',
      });
      record({
        type: "TEXT_MESSAGE_CONTENT",
        messageId,
        delta: MISSED,
      });
      await ending;
      if (!live) return;
      const closing = [
        { type: "TEXT_MESSAGE_CONTENT", messageId, delta: DONE },
        { type: "TEXT_MESSAGE_END", messageId },
        {
          type: "RUN_FINISHED",
          threadId: input.threadId,
          runId: input.runId,
        },
      ];
      for (const event of closing) record(event);
      remember([
        {
          id: messageId,
          role: "assistant",
          content: OPENING + MISSED + DONE,
        },
      ]);
      const followers = live.followers;
      live = null;
      try {
        own.close();
      } catch {}
      for (const follower of followers)
        try {
          follower.close();
        } catch {}
    })();
  });
}

/** A join: the thread so far, then the live run's events as they come, until it ends. */
function connect(threadId: string): Response {
  if (!live)
    return sse([
      { type: "RUN_STARTED", threadId, runId: "join" },
      { type: "MESSAGES_SNAPSHOT", messages: stored },
      { type: "RUN_FINISHED", threadId, runId: "join" },
    ]);
  const following = live;
  return streaming((controller) => {
    const [started, ...rest] = recorded;
    controller.enqueue(frame(started));
    controller.enqueue(frame({ type: "MESSAGES_SNAPSHOT", messages: stored }));
    for (const event of rest) controller.enqueue(frame(event));
    following.followers.add(controller);
  });
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.register();
  originalFetch = globalThis.fetch;
  originalSocket = globalThis.WebSocket;
  globalThis.WebSocket = QuietSocket as unknown as typeof WebSocket;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const request = input instanceof Request ? input : new Request(url, init);
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect")) {
        const body = (await request.json()) as {
          threadId?: string;
          messages?: unknown[];
          tools?: unknown[];
        };
        /*
         * A quiet run's question is this same call with no messages and no tools: it asks whether
         * the conversation still has a run, and is answered with the run's id or none.
         */
        if (
          Array.isArray(body.messages) &&
          body.messages.length === 0 &&
          Array.isArray(body.tools) &&
          body.tools.length === 0
        )
          return NativeResponse.json({
            threadId: body.threadId ?? "",
            joinToken: "jt",
            ...(live ? { runId: live.runId } : {}),
          });
        return connect(body.threadId ?? "");
      }
      if (url.pathname.endsWith("/run")) {
        const body = RunAgentInputSchema.parse(await request.json());
        return run(body);
      }
      const stop = url.pathname.match(/\/agent\/[^/]+\/stop\/([^/]+)$/);
      if (stop) {
        stopRequests.push(decodeURIComponent(stop[1] ?? ""));
        return NativeResponse.json({ stopped: true });
      }
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname.match(/\/threads\/[^/]+\/messages$/))
        return NativeResponse.json({ messages: stored });
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: [] });
      if (url.pathname === `/api/agents/${BOT}`)
        return NativeResponse.json({
          agent: { id: BOT, visibility: "public", canManage: true },
        });
      if (url.pathname === `/api/components/for-agent/${BOT}`)
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname === `/api/plugins/for/${BOT}`)
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/^\/api\/approvals\/threads\/[^/]+$/.test(url.pathname))
        return NativeResponse.json({ asksEveryStep: false });
      return NativeResponse.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: () => undefined },
  );
});

beforeEach(() => {
  runs = [];
  stored = [];
  recorded = [];
  live = null;
  finishRun = () => {};
  stopRequests = [];
  stepsRunHere = 0;
  sessionStorage.clear();
  queryClient.clear();
  queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: channel.lastMessageAt ?? "",
            pinned: false,
            lastReadAt: null,
          } satisfies ChannelSummary,
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
});
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalSocket;
  GlobalRegistrator.unregister();
});

/** A step the browser answers, as the computer's tools are: it must not run for a run the server
 * is carrying itself. */
function BrowserStep() {
  useFrontendTool({
    name: STEP,
    description: "A step the browser carries out.",
    handler: async () => {
      stepsRunHere += 1;
      return { ok: true };
    },
  });
  return null;
}

function app() {
  return (
    <QueryClientProvider client={queryClient}>
      <TurnoChatProvider runtimeUrl="http://localhost/api/runtime">
        <BrowserStep />
        <ChannelChat channel={channel} runtimeAgentId={BOT} />
      </TurnoChatProvider>
    </QueryClientProvider>
  );
}

test("a run whose stream goes silent while it goes on is joined again, and the page shows what it missed", async () => {
  const period = quietRunPeriod.ms;
  quietRunPeriod.ms = 150;
  try {
    const view = render(app());
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.type(
      await view.findByRole("textbox", { name: "Message" }),
      ASKED,
    );
    await user.click(view.getByRole("button", { name: "Send message" }));

    // The run's first words arrive on the stream this browser started.
    expect(
      await view.findByText(OPENING, { exact: false }, { timeout: 5000 }),
    ).toBeTruthy();

    /*
     * That stream is silent past the quiet period, and the runtime says the run is going. The page
     * lets go of it and joins the thread again: the replay and the join bring the step and the rest
     * of the reply, while Stop is still up.
     */
    expect(
      await view.findByText(
        MISSED.trim(),
        { exact: false },
        { timeout: 10_000 },
      ),
    ).toBeTruthy();
    expect(view.getByRole("button", { name: "Stop the agent" })).toBeTruthy();
    expect(view.queryByTestId("transcript-stopped")).toBeNull();
    expect(view.queryByText(RUN_ENDED_UNHEARD)).toBeNull();
    expect(stopRequests).toHaveLength(0);
    // The step the run asked of the page was not taken here: the server is running it.
    expect(stepsRunHere).toBe(0);

    finishRun();
    expect(
      await view.findByText(DONE.trim(), { exact: false }, { timeout: 10_000 }),
    ).toBeTruthy();
    await waitFor(
      () =>
        expect(
          view.queryByRole("button", { name: "Stop the agent" }),
        ).toBeNull(),
      { timeout: 10_000 },
    );
    expect(view.queryByTestId("transcript-stopped")).toBeNull();
    expect(view.queryByText(RUN_ENDED_UNHEARD)).toBeNull();
    // One run, the server's: the rejoin started no second run.
    expect(runs).toHaveLength(1);
    expect(stopRequests).toHaveLength(0);
  } finally {
    quietRunPeriod.ms = period;
  }
}, 30_000);
