import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider, useFrontendTool } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { clearQueues } from "@/components/channels/composer/queue-store";
import i18n from "@/i18n";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { quietRunPeriod, RUN_ENDED_UNHEARD } from "@/lib/copilot/quiet-run";
import { TURN_CUT_OFF, TURN_INTERRUPTED } from "@/lib/copilot/stopped-turn";
import { queryClient } from "@/query-client";

/**
 * A conversation whose last run failed still says so after a reload.
 *
 * The failure arrives as a RUN_ERROR, an event, and the thread's stored messages hold only what was
 * said. So the red line under the person's message lived in the screen's memory: reload, or come
 * back later, and the message sat there unanswered with nothing to say why.
 *
 * The runtime keeps every run's events and replays them, run after run, when the conversation joins
 * its thread. That replay is where the failure is read back from. This fixture plays the runtime at
 * the HTTP boundary the way the runtime behaves: `/run` streams a run and records its events, and
 * `/connect` replays every recorded run back to back, as the runners do (the in-memory runner's
 * `connect`, and the Intelligence gateway's per-run replay). Everything above that boundary is the
 * real provider, the real ChannelChat and the real transcript.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "failed-run-channel",
  name: "Failed run",
  agentIds: ["failed-run-bot"],
  threadId: "failed-run-thread",
  active: true,
  lastMessageAt: "2026-11-06T00:00:00.000Z",
};
const other: AgentChannel = {
  ...channel,
  id: "other-channel",
  name: "Another conversation",
  threadId: "other-thread",
};
/** What the model provider said when it refused the key, word for word. */
const REJECTED = "invalid x-api-key";
/** The model the picker starts on, and the account that serves it (#720). */
const PLAN_MODEL = "gpt-6-astra";
const PLAN_ACCOUNT = "plan-account";
/** The refusal sentence under the turn when the plan does not include the model. */
const NOT_IN_PLAN =
  "This model isn't in your account's plan. Choose another model, or upgrade the plan in AI accounts.";

/** How the next `/run` goes. A fresh one per test. */
type RunPlan =
  | { kind: "fails"; message: string }
  /** A provider refusal: the custom event carries the stable code before RUN_ERROR (#720). */
  | { kind: "refuses"; message: string; code: string }
  /** The agent says what it found and reads an app, then the run fails. */
  | { kind: "worksThenFails"; text: string; message: string }
  | { kind: "calls"; tool: string }
  | { kind: "answers"; text: string }
  | { kind: "stalls"; text: string }
  /** The run request never reaches a back end at all. */
  | { kind: "unreachable" }
  /** The run request is taken and nothing of it ever comes back: its server died under it. */
  | { kind: "silent" }
  /**
   * The run finishes on the server by handing this browser a step, as a run that needs the Bot's
   * computer does; this browser hears only the start of what the Bot said. The stored thread holds
   * the assistant message and its call.
   */
  | { kind: "endsUnheardOnStep"; text: string; tool: string };

let originalFetch: typeof fetch;
let plans: RunPlan[] = [];
/** What each run was sent, in order. */
let runInputs: RunAgentInput[] = [];
/** Every event the runtime has streamed for a thread, run after run: what `/connect` replays. */
let recorded = new Map<string, unknown[]>();
/** The thread's stored messages: what was said, and nothing about how a run ended. */
let stored = new Map<string, Message[]>();
let stopRequests: string[] = [];
/** The open stream of a stalled run, for the stop that ends it. */
let stalled: {
  input: RunAgentInput;
  messageId: string;
  finish: (events: unknown[]) => void;
} | null = null;

function frames(events: unknown[]) {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}
function sse(events: unknown[]) {
  return new NativeResponse(frames(events), {
    headers: { "content-type": "text/event-stream" },
  });
}
function record(threadId: string, events: unknown[]) {
  recorded.set(threadId, [...(recorded.get(threadId) ?? []), ...events]);
}
function remember(threadId: string, messages: Message[]) {
  const known = stored.get(threadId) ?? [];
  const ids = new Set(known.map((message) => message.id));
  stored.set(threadId, [
    ...known,
    ...messages.filter((message) => !ids.has(message.id)),
  ]);
}

/** One run, as the runtime streams it and records it. */
function run(input: RunAgentInput): Response {
  const plan = plans.shift();
  if (!plan) throw new Error("A run nobody planned for");
  const started = {
    type: "RUN_STARTED",
    threadId: input.threadId,
    runId: input.runId,
  };
  const messageId = `reply-${input.runId}`;
  // The person's message is stored whatever the run comes to.
  remember(
    input.threadId,
    input.messages.filter((message) => message.role === "user"),
  );
  if (plan.kind === "calls") {
    // A step the browser carries out, as a Bot's run ends on one: the call, then RUN_FINISHED.
    const toolCallId = `call-${input.runId}`;
    const events = [
      started,
      {
        type: "TOOL_CALL_START",
        toolCallId,
        toolCallName: plan.tool,
        parentMessageId: `asks-${input.runId}`,
      },
      { type: "TOOL_CALL_ARGS", toolCallId, delta: "{}" },
      { type: "TOOL_CALL_END", toolCallId },
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ];
    record(input.threadId, events);
    return sse(events);
  }
  if (plan.kind === "endsUnheardOnStep") {
    const toolCallId = `call-${input.runId}`;
    const head = plan.text.slice(0, Math.floor(plan.text.length / 2));
    // The run as it went on the server: what the Bot said, its step, and RUN_FINISHED.
    record(input.threadId, [
      started,
      { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId, delta: plan.text },
      { type: "TEXT_MESSAGE_END", messageId },
      {
        type: "TOOL_CALL_START",
        toolCallId,
        toolCallName: plan.tool,
        parentMessageId: messageId,
      },
      { type: "TOOL_CALL_ARGS", toolCallId, delta: "{}" },
      { type: "TOOL_CALL_END", toolCallId },
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ]);
    remember(input.threadId, [
      {
        id: messageId,
        role: "assistant",
        content: plan.text,
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: { name: plan.tool, arguments: "{}" },
          },
        ],
      },
    ]);
    // What reached this browser: the start, the first half of what the Bot said, and then nothing.
    const heard = [
      started,
      { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId, delta: head },
    ];
    return new NativeResponse(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(frames(heard)));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  }
  if (plan.kind === "unreachable") throw new TypeError("Failed to fetch");
  if (plan.kind === "silent") {
    /*
     * Taken and never answered: the stream opens and nothing is ever written to it. A Stop still
     * closes it, as the runtime's own does, so the turn can be let go of here.
     */
    let closeSilent: (() => void) | null = null;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        closeSilent = () => controller.close();
      },
    });
    stalled = {
      input,
      messageId: `silent-${input.runId}`,
      finish: () => {
        closeSilent?.();
      },
    };
    return new NativeResponse(body, {
      headers: { "content-type": "text/event-stream" },
    });
  }
  if (plan.kind === "worksThenFails") {
    const said = `said-${input.runId}`;
    const read = `read-${input.runId}`;
    const events = [
      started,
      { type: "TEXT_MESSAGE_START", messageId: said, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: said, delta: plan.text },
      { type: "TEXT_MESSAGE_END", messageId: said },
      {
        type: "TOOL_CALL_START",
        toolCallId: read,
        toolCallName: "mcp__composio-hubspot__HUBSPOT_SEARCH_DEALS",
        parentMessageId: said,
      },
      { type: "TOOL_CALL_ARGS", toolCallId: read, delta: "{}" },
      { type: "TOOL_CALL_END", toolCallId: read },
      {
        type: "TOOL_CALL_RESULT",
        messageId: `result-${input.runId}`,
        toolCallId: read,
        content: '{"deals":2}',
      },
      { type: "RUN_ERROR", message: plan.message, code: "agent_error" },
    ];
    record(input.threadId, events);
    return sse(events);
  }
  if (plan.kind === "fails") {
    const events = [
      started,
      { type: "RUN_ERROR", message: plan.message, code: "agent_error" },
    ];
    record(input.threadId, events);
    return sse(events);
  }
  if (plan.kind === "refuses") {
    const events = [
      started,
      {
        type: "CUSTOM",
        name: "openbot.error",
        value: { code: plan.code, message: plan.message },
      },
      { type: "RUN_ERROR", message: plan.message, code: "agent_error" },
    ];
    record(input.threadId, events);
    return sse(events);
  }
  const reply = [
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: plan.text },
  ];
  if (plan.kind === "answers") {
    const events = [
      started,
      ...reply,
      { type: "TEXT_MESSAGE_END", messageId },
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ];
    record(input.threadId, events);
    remember(input.threadId, [
      { id: messageId, role: "assistant", content: plan.text },
    ]);
    return sse(events);
  }
  // Stalls: streams the start of an answer and waits, as a Bot still thinking does.
  const opening = [started, ...reply];
  let close: (events: unknown[]) => void = () => {
    throw new Error("Stream not started");
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode(frames(opening)));
      close = (events) => {
        controller.enqueue(encoder.encode(frames(events)));
        controller.close();
      };
    },
  });
  stalled = {
    input,
    messageId,
    finish: (events) => {
      record(input.threadId, [...opening, ...events]);
      remember(input.threadId, [
        { id: messageId, role: "assistant", content: plan.text },
      ]);
      close(events);
    },
  };
  return new NativeResponse(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

beforeAll(() => {
  // At an origin, as a page is: a Stop is posted to a URL resolved against it.
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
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
      const request = () =>
        input instanceof Request ? input : new Request(url, init);
      if (url.pathname === "/api/agents")
        return NativeResponse.json({
          agents: [
            {
              id: "failed-run-bot",
              name: "Failed run",
              title: "A Bot for the failed-run tests",
              roleDescription: "",
              avatarSeed: "failed-run",
              visibility: "private",
              endpoint: null,
              builtIn: true,
              runsOnOpenBotModel: true,
              hasAuth: false,
              hasCallbackToken: false,
              hidden: false,
              pinned: false,
              systemOwned: false,
              canManage: true,
              mine: true,
              isolated: false,
              isolationActive: false,
              isolationOffReason: null,
              model: {
                provider: "openai",
                model: PLAN_MODEL,
                accountId: PLAN_ACCOUNT,
                effort: null,
              },
            },
          ],
        });
      if (url.pathname === "/api/plugins/for/failed-run-bot")
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === "/api/agents/failed-run-bot") {
        const asked = request();
        if (asked.method === "PATCH")
          return NativeResponse.json({ agent: { id: "failed-run-bot" } });
        return NativeResponse.json({
          agent: {
            id: "failed-run-bot",
            visibility: "public",
            canManage: true,
            model: {
              provider: "openai",
              model: PLAN_MODEL,
              accountId: PLAN_ACCOUNT,
              effort: null,
            },
          },
        });
      }
      if (url.pathname === "/api/models")
        return NativeResponse.json({
          provider: "openai",
          source: "chatgpt",
          exposure: "all",
          default: PLAN_MODEL,
          choosable: true,
          usable: true,
          accountBacked: true,
          accounts: [
            {
              id: PLAN_ACCOUNT,
              label: "Plan account",
              provider: "openai",
              modelsListed: true,
            },
          ],
          models: [
            {
              id: PLAN_MODEL,
              label: "GPT-6 Astra",
              provider: "openai",
              account: {
                id: PLAN_ACCOUNT,
                label: "Plan account",
                via: "subscription",
              },
            },
            {
              id: "gpt-6-luna",
              label: "GPT-6 Luna",
              provider: "openai",
              account: {
                id: PLAN_ACCOUNT,
                label: "Plan account",
                via: "subscription",
              },
            },
          ],
        });
      if (url.pathname === "/api/channels/failed-run-channel/model") {
        const asked = request();
        if (asked.method === "PUT")
          return NativeResponse.json(await asked.json());
        return NativeResponse.json({ model: PLAN_MODEL, effort: null });
      }
      if (url.pathname === "/api/components/for-agent/failed-run-bot")
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {
            "failed-run-bot": { description: "Fixture", capabilities: {} },
          },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect")) {
        const body = (await request().json()) as {
          threadId?: string;
          messages?: unknown[];
        };
        /*
         * A quiet run's question is this same call with no messages and no tools: it asks whether the
         * conversation still has a run, and is answered with the run's id or none. The chat's own
         * join is the one with the conversation in it, and that one is replayed.
         */
        /*
         * A quiet run's question is built by `askRunLiveness`: no messages AND no tools. The chat's
         * own join carries the tools the agent is offered, even on a thread with nothing in it.
         */
        const tools = (body as { tools?: unknown[] }).tools;
        if (
          Array.isArray(body.messages) &&
          body.messages.length === 0 &&
          Array.isArray(tools) &&
          tools.length === 0
        )
          return new NativeResponse(
            JSON.stringify({ threadId: body.threadId ?? "", joinToken: "jt" }),
            { headers: { "content-type": "application/json" } },
          );
        const replay = recorded.get(body.threadId ?? "") ?? [];
        /*
         * A quiet run's question, which is this same call: with nothing recorded for the thread the
         * runtime answers that no run is going. `sse` of an empty list is the replay a conversation
         * with nothing in it gets; the watch reads the word "runId" only from a JSON answer, so this
         * one is answered as the runtime does when the turn is over.
         */
        return sse(replay);
      }
      if (url.pathname.endsWith("/run")) {
        const input = RunAgentInputSchema.parse(await request().json());
        runInputs.push(input);
        return run(input);
      }
      /*
       * A stop, as the runtime carries it out: the runner closes what the run left open and ends it
       * with RUN_FINISHED, outcome cancelled, never a RUN_ERROR (`finalizeRunEvents` in
       * @copilotkit/shared, with `stopRequested`).
       */
      const stop = url.pathname.match(/\/agent\/[^/]+\/stop\/([^/]+)$/);
      if (stop) {
        stopRequests.push(decodeURIComponent(stop[1] ?? ""));
        const open = stalled;
        stalled = null;
        open?.finish([
          { type: "TEXT_MESSAGE_END", messageId: open.messageId },
          {
            type: "RUN_FINISHED",
            threadId: open.input.threadId,
            runId: open.input.runId,
            outcome: { type: "cancelled" },
          },
        ]);
        return NativeResponse.json({ stopped: true });
      }
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      const thread = url.pathname.match(/\/threads\/([^/]+)\/messages$/);
      if (thread)
        return NativeResponse.json({
          messages: stored.get(decodeURIComponent(thread[1] ?? "")) ?? [],
        });
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
afterEach(() => {
  cleanup();
  clearQueues();
  queryClient.clear();
  plans = [];
  runInputs = [];
  recorded = new Map();
  stored = new Map();
  stopRequests = [];
  stalled = null;
  stepsRun = 0;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** A step the browser answers, as the computer's tools are: it runs here and the turn goes on. */
const STEP = "fixture_step";
let stepsRun = 0;
function BrowserStep() {
  useFrontendTool({
    name: STEP,
    description: "A step the browser carries out.",
    handler: async () => {
      stepsRun += 1;
      return { ok: false, reason: "The button is not on the page any more." };
    },
  });
  return null;
}

function conversation(selected: AgentChannel) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/runtime">
        <BrowserStep />
        {/* Keyed as the channel route keys it, so another conversation is a fresh mount. */}
        <ChannelChat
          channel={selected}
          key={selected.id}
          runtimeAgentId="failed-run-bot"
        />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}
/** A page load: a fresh provider, so nothing is carried over from the last one but the server. */
function open(selected = channel) {
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [
      {
        channels: [channel, other].map((row) => ({
          ...row,
          summary: null,
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-11-06T00:00:00.000Z",
          pinned: false,
          lastReadAt: null,
        })),
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  return render(conversation(selected));
}
async function send(view: ReturnType<typeof open>, text: string) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.clear(box);
  await user.type(box, text);
  await user.click(view.getByRole("button", { name: "Send message" }));
  return user;
}
/** Settled: the history is in and the composer is open again. */
async function settled(view: ReturnType<typeof open>, said: string) {
  // All, not one: words a failed send put back in the box are kept as the conversation's draft and
  // open with it again (usability audit, 05/12), beside the same words in the transcript.
  await view.findAllByText(said);
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Stop the agent" })).toBeNull(),
  );
}

test.each(["a reload", "coming back from another conversation"])(
  "a conversation whose last run failed shows that failure again after %s, as it did live",
  async (how) => {
    plans = [{ kind: "fails", message: REJECTED }];
    const live = open();
    await send(live, "Summarise my inbox");
    const shown = await live.findByTestId("transcript-stopped");
    expect(within(shown).getByRole("alert").textContent).toBe(REJECTED);
    const liveMarkup = shown.outerHTML;

    let back: ReturnType<typeof open>;
    if (how === "a reload") {
      live.unmount();
      back = open();
    } else {
      live.rerender(conversation(other));
      await waitFor(() =>
        expect(live.queryByTestId("transcript-stopped")).toBeNull(),
      );
      live.rerender(conversation(channel));
      back = live;
    }
    await settled(back, "Summarise my inbox");
    const restored = await back.findByTestId("transcript-stopped");
    // In its own words, in the same place, drawn the same way.
    expect(within(restored).getByRole("alert").textContent).toBe(REJECTED);
    expect(restored.outerHTML).toBe(liveMarkup);
  },
);

test("a failure that a later run answered is not shown after a reload", async () => {
  plans = [
    { kind: "fails", message: REJECTED },
    { kind: "answers", text: "Here is your inbox summary." },
  ];
  const live = open();
  await send(live, "Summarise my inbox");
  await live.findByTestId("transcript-stopped");
  await send(live, "Try again");
  await live.findByText("Here is your inbox summary.");
  expect(live.queryByTestId("transcript-stopped")).toBeNull();

  live.unmount();
  const back = open();
  await settled(back, "Here is your inbox summary.");
  // The replay has to be all the way in before its silence means anything.
  await waitFor(() => expect(back.queryByText("Try again")).not.toBeNull());
  expect(back.queryByTestId("transcript-stopped")).toBeNull();
  expect(back.queryByText(REJECTED)).toBeNull();
});

test("a run the person stopped is not shown as a failure, live or after a reload", async () => {
  plans = [{ kind: "stalls", text: "Reading your inbox" }];
  const live = open();
  const user = await send(live, "Summarise my inbox");
  await live.findByText("Reading your inbox");
  await user.click(await live.findByRole("button", { name: "Stop the agent" }));
  await waitFor(() => expect(stopRequests).toEqual([channel.threadId]));
  await waitFor(() =>
    expect(live.queryByRole("button", { name: "Stop the agent" })).toBeNull(),
  );
  expect(live.queryByTestId("transcript-stopped")).toBeNull();

  live.unmount();
  const back = open();
  await settled(back, "Summarise my inbox");
  await back.findByText("Reading your inbox");
  expect(back.queryByTestId("transcript-stopped")).toBeNull();
});

/** The transcript rows holding `text`; the composer is not one of them. */
function rowsWith(view: ReturnType<typeof open>, text: string): Element[] {
  return [...view.container.querySelectorAll("[data-message-id]")].filter(
    (row) => (row.textContent ?? "").includes(text),
  );
}

/** What is typed in the composer: the editor the words live in. */
function typed(view: ReturnType<typeof open>): string {
  return (
    view.container.querySelector("[contenteditable]")?.textContent ?? ""
  ).trim();
}

/*
 * Found with the server killed and started again in the middle of a long turn: the back end ends
 * that run "Runner connection dropped", and the conversation opened again said only that.
 *
 * Ported from the upstream's #1950.
 */
test("a conversation whose server dropped its run says the turn was cut off after a reload, with Carry on", async () => {
  plans = [{ kind: "fails", message: "Runner connection dropped" }];
  const live = open();
  await send(live, "Write the plan as six files");
  await live.findByTestId("transcript-stopped");
  live.unmount();
  const back = open();
  await settled(back, "Write the plan as six files");
  const restored = await back.findByTestId("transcript-stopped");
  /*
   * THE BACK END ENDED THIS RUN; IT HAD NOT STOPPED ANSWERING (#2658). The words used to say the
   * server went quiet, which was false: it answered, and ended the run for the runner it lost.
   */
  expect(within(restored).getByRole("alert").textContent).toBe(
    i18n.t(TURN_INTERRUPTED),
  );
  within(restored).getByRole("button", { name: i18n.t("Carry on") });
  within(restored).getByRole("button", {
    name: i18n.t("Dismiss this notice"),
  });
});

/*
 * FOUND IN A USER STUDY ON OPENBOT CLOUD, 2026-12-01 (#2716). A turn was interrupted, and the
 * person tried to put the notice under it away. It would not go: the notice had nothing to dismiss
 * it with, and Escape did nothing.
 *
 * AWAY MEANS AWAY AFTER THE CONVERSATION IS OPENED AGAIN, not just behind a local flag: opening it
 * replays how its last run ended, so a notice hidden on screen alone came straight back. The
 * dismissal is keyed to the turn it is about, and the next turn is a new turn.
 */
test.each(["Dismiss", "Escape"] as const)(
  "a notice put away with %s stays away when the conversation is opened again",
  async (how) => {
    localStorage.clear();
    plans = [
      { kind: "fails", message: "Runner connection dropped" },
      { kind: "fails", message: REJECTED },
    ];
    const live = open();
    await send(live, "Write the plan as six files");
    const shown = await live.findByTestId("transcript-stopped");
    const user = userEvent.setup({ document: live.container.ownerDocument });
    if (how === "Dismiss") {
      await user.click(
        within(shown).getByRole("button", {
          name: i18n.t("Dismiss this notice"),
        }),
      );
    } else {
      // Escape, from the notice's own buttons and with nothing in a field being typed in.
      within(shown)
        .getByRole("button", { name: i18n.t("Carry on") })
        .focus();
      await user.keyboard("{Escape}");
    }
    expect(live.queryByTestId("transcript-stopped")).toBeNull();
    // The turn itself is untouched: what it said stays on screen.
    expect(
      live.getAllByText("Write the plan as six files").length,
    ).toBeGreaterThan(0);

    live.unmount();
    const back = open();
    await settled(back, "Write the plan as six files");
    // The replay has to be all the way in before its silence means anything.
    await waitFor(() =>
      expect(
        back.queryAllByText("Write the plan as six files").length,
      ).toBeGreaterThan(0),
    );
    expect(back.queryByTestId("transcript-stopped")).toBeNull();

    // The next turn is a turn of its own, and its notice is shown.
    await send(back, "Try again");
    const next = await back.findByTestId("transcript-stopped");
    expect(within(next).getByRole("alert").textContent).toBe(REJECTED);
    localStorage.clear();
  },
);

/*
 * FOUND ON A PERSON'S 1.1.2 DESKTOP. The server stopped and started again in the middle of a long
 * turn of file saves. The run that would have carried the last save's result back was never made,
 * and its failure was dropped as if the person had pressed Stop: the turn ended with nothing said.
 *
 * Ported from the upstream's #1950.
 */
test("a turn whose back end stops answering after a browser step says so, and offers to carry on", async () => {
  plans = [
    { kind: "calls", tool: STEP },
    { kind: "unreachable" },
    { kind: "answers", text: "Picking up where I stopped." },
  ];
  const live = open();
  await send(live, "Write the plan as six files");
  const shown = await live.findByTestId("transcript-stopped");
  expect(within(shown).getByRole("alert").textContent).toBe(
    i18n.t(TURN_CUT_OFF),
  );
  expect(stepsRun).toBe(1);
  await waitFor(() =>
    expect(live.queryByRole("button", { name: "Stop the agent" })).toBeNull(),
  );
  // The message went and the agent worked on it, so it is not handed back to send again.
  expect(typed(live)).toBe("");
  const user = userEvent.setup({ document: live.container.ownerDocument });
  await user.click(
    within(shown).getByRole("button", { name: i18n.t("Carry on") }),
  );
  await live.findByText("Picking up where I stopped.");
  await waitFor(() =>
    expect(live.queryByTestId("transcript-stopped")).toBeNull(),
  );
});

/*
 * FOUND IN DOGFOODING. An agent looked up HubSpot deals for five minutes, then its run failed, and
 * the person's message came back in the box, ready to send again. Sent again, it runs the whole
 * request from the start and repeats what already ran. A turn that never got going still hands its
 * words back, so they can be sent once it can.
 *
 * Ported from the upstream's #1782.
 */
test("a turn that failed after it had done some work keeps its message sent, and the box stays empty", async () => {
  const FAILED =
    "The agent's reply came back incomplete, so it stopped. Ask it to carry on.";
  plans = [
    {
      kind: "worksThenFails",
      text: "Looking up deals at S1 and later.",
      message: FAILED,
    },
  ];
  const live = open();
  await send(live, "Find all HubSpot deals at S1 and later");
  const stopped = await live.findByTestId("transcript-stopped");
  expect(within(stopped).getByRole("alert").textContent).toBe(FAILED);
  await waitFor(() =>
    expect(live.queryByRole("button", { name: "Stop the agent" })).toBeNull(),
  );
  expect(typed(live)).toBe("");
  // Once, where it was sent.
  expect(
    live.getAllByText("Find all HubSpot deals at S1 and later"),
  ).toHaveLength(1);
});

test("a turn that failed before it did anything hands the words back to send again", async () => {
  plans = [{ kind: "fails", message: REJECTED }];
  const live = open();
  await send(live, "Summarise my inbox");
  await live.findByTestId("transcript-stopped");
  await waitFor(() => expect(typed(live)).toBe("Summarise my inbox"));
});

/*
 * FOUND ON WEBKIT with the server killed right after the browser sent the run carrying a save's
 * result: nothing of that run ever came, the watch was still resting from the run before, and the
 * server's "no run going" read as the step still being taken. "Thinking" for good, with Stop up.
 *
 * Ported from the upstream's #1958.
 */
test("a run started after a browser step that never answers ends the turn once the runtime has no run", async () => {
  const period = quietRunPeriod.ms;
  quietRunPeriod.ms = 200;
  try {
    plans = [{ kind: "calls", tool: STEP }, { kind: "silent" }];
    const live = open();
    await send(live, "Write the plan as six files");
    const shown = await live.findByTestId(
      "transcript-stopped",
      {},
      // The quiet period, and then the stored thread read back (up to five and a half seconds).
      { timeout: 15_000 },
    );
    expect(within(shown).getByRole("alert").textContent).toBe(
      i18n.t(RUN_ENDED_UNHEARD),
    );
    within(shown).getByRole("button", { name: i18n.t("Carry on") });
    await waitFor(() =>
      expect(live.queryByRole("button", { name: "Stop the agent" })).toBeNull(),
    );
  } finally {
    quietRunPeriod.ms = period;
  }
}, 20_000);

test("a turn that fails in a run after its browser steps says so, as one that fails at once does", async () => {
  // The Bot works through browser steps, each answered here and sent back in a run of its own, and
  // the run after the last of them fails. That turn used to end on its steps with nothing said.
  const OUT_OF_TIME = "The Claude query timed out after 300s.";
  plans = [
    { kind: "calls", tool: STEP },
    { kind: "calls", tool: STEP },
    { kind: "fails", message: OUT_OF_TIME },
  ];
  const live = open();
  await send(live, "Sign me up on the garden form");
  const shown = await live.findByTestId("transcript-stopped");
  expect(within(shown).getByRole("alert").textContent).toBe(OUT_OF_TIME);
  expect(stepsRun).toBe(2);
  await waitFor(() =>
    expect(live.queryByRole("button", { name: "Stop the agent" })).toBeNull(),
  );
});

test("a stopped answer keeps its words, says Cancelled and offers Try again, live and after a reload (#380)", async () => {
  plans = [
    { kind: "stalls", text: "Reading your inbox" },
    { kind: "answers", text: "Here is your inbox summary." },
  ];
  const live = open();
  const user = await send(live, "Summarise my inbox");
  await live.findByText("Reading your inbox");
  await user.click(await live.findByRole("button", { name: "Stop the agent" }));
  await waitFor(() => expect(stopRequests).toEqual([channel.threadId]));
  await waitFor(() =>
    expect(live.queryByRole("button", { name: "Stop the agent" })).toBeNull(),
  );
  // What had arrived is still there, and the line says it was cut short.
  expect(live.getByText("Reading your inbox")).toBeTruthy();
  const row = await live.findByRole("status");
  expect(row.getAttribute("data-run-status")).toBe("cancelled");
  expect(row.textContent).toContain("Cancelled");
  expect(live.getByRole("button", { name: "Try again" })).toBeTruthy();

  // A reload replays the run's own events: the partial words and the same line.
  live.unmount();
  const back = open();
  await settled(back, "Summarise my inbox");
  await back.findByText("Reading your inbox");
  const restored = await back.findByRole("status");
  expect(restored.getAttribute("data-run-status")).toBe("cancelled");
  expect(back.getByRole("button", { name: "Try again" })).toBeTruthy();

  // Trying again asks the same question once more, and the next run clears the line.
  const again = userEvent.setup({ document: back.container.ownerDocument });
  await again.click(back.getByRole("button", { name: "Try again" }));
  await back.findByText("Here is your inbox summary.");
  await waitFor(() => expect(back.queryByRole("status")).toBeNull());
});

test("a run that finished on a step this browser never heard carries on, and the step is taken", async () => {
  const period = quietRunPeriod.ms;
  quietRunPeriod.ms = 200;
  try {
    const SAID =
      "I'll finish the report and put the derivations and numerical checks in the attached PDF.";
    const DONE = "The report is finished, with the derivations in the PDF.";
    plans = [
      { kind: "endsUnheardOnStep", text: SAID, tool: STEP },
      { kind: "calls", tool: STEP },
      { kind: "answers", text: DONE },
    ];
    const live = open();
    await send(live, "Please carry on where you stopped.");
    await live.findByText(DONE, {}, { timeout: 15_000 });
    await waitFor(
      () =>
        expect(live.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
      { timeout: 15_000 },
    );
    expect(live.queryByTestId("transcript-stopped")).toBeNull();
    expect(live.queryByText(RUN_ENDED_UNHEARD)).toBeNull();
    expect(live.queryByRole("button", { name: "Carry on" })).toBeNull();
    expect(stepsRun).toBe(1);
    expect(runInputs).toHaveLength(3);
    const first = runInputs[0]?.runId;
    const toldNotRun = runInputs[1]?.messages.find(
      (message) =>
        message.role === "tool" && message.toolCallId === `call-${first}`,
    );
    expect(toldNotRun?.content).toContain("no result came back for this call");
    expect(
      runInputs[1]?.messages.filter(
        (message) =>
          message.role === "user" &&
          message.content === "Please carry on where you stopped.",
      ),
    ).toHaveLength(1);
    expect(typed(live)).toBe("");
  } finally {
    quietRunPeriod.ms = period;
  }
}, 30_000);

test("a second step a turn never heard keeps the notice and its Carry on, rather than carrying on again", async () => {
  const period = quietRunPeriod.ms;
  quietRunPeriod.ms = 200;
  try {
    plans = [
      { kind: "endsUnheardOnStep", text: "Building the PDF now.", tool: STEP },
      {
        kind: "endsUnheardOnStep",
        text: "Trying the PDF build again.",
        tool: STEP,
      },
    ];
    const live = open();
    await send(live, "Build the report");
    const shown = await live.findByTestId(
      "transcript-stopped",
      {},
      { timeout: 25_000 },
    );
    expect(within(shown).getByRole("alert").textContent).toBe(
      RUN_ENDED_UNHEARD,
    );
    within(shown).getByRole("button", { name: "Carry on" });
    expect(runInputs).toHaveLength(2);
    expect(stepsRun).toBe(0);
  } finally {
    quietRunPeriod.ms = period;
  }
}, 30_000);

/*
 * #720 — A MODEL OR KEY REFUSAL IS ANSWERED BY CHANGING THE MODEL.
 *
 * Found in the #714 check: the notice under the failed turn kept only "Dismiss", so the person had
 * to dismiss it and type again; and it stayed on screen after the model was switched, beside a
 * conversation that had moved on. The two halves are asserted here, and on the mounted app in
 * `e2e/tests/modelo-recusado-720.test.ts`.
 */
test("a model refusal offers Try again, and the button repeats the last request (#720)", async () => {
  plans = [
    {
      kind: "refuses",
      message: NOT_IN_PLAN,
      code: "provider_model_not_in_plan",
    },
    { kind: "answers", text: "Oi! Sou o modelo falso do e2e." },
  ];
  const live = open();
  await send(live, "diga ok");
  const notice = await live.findByTestId("transcript-stopped");
  expect(within(notice).getByRole("alert").textContent).toBe(
    i18n.t(NOT_IN_PLAN),
  );
  const user = userEvent.setup({ document: live.container.ownerDocument });
  await user.click(
    within(notice).getByRole("button", { name: i18n.t("Retry") }),
  );
  await live.findByText("Oi! Sou o modelo falso do e2e.");
  await waitFor(() =>
    expect(live.queryByTestId("transcript-stopped")).toBeNull(),
  );
  // The retry ran the turn over the message that was already there: one line, not two.
  expect(rowsWith(live, "diga ok")).toHaveLength(1);
  // The restored draft was exactly the request Retry sent, so it does not stay to be sent twice.
  expect(typed(live)).toBe("");
});

test("a draft the person edited is kept when Retry sends the request (#720)", async () => {
  plans = [
    {
      kind: "refuses",
      message: NOT_IN_PLAN,
      code: "provider_model_not_in_plan",
    },
    { kind: "answers", text: "Oi! Sou o modelo falso do e2e." },
  ];
  const live = open();
  await send(live, "diga ok");
  const notice = await live.findByTestId("transcript-stopped");
  // The failed send put the words back; the person adds their own line to them.
  const user = userEvent.setup({ document: live.container.ownerDocument });
  const box = live.getByRole("textbox", { name: "Message" });
  await user.type(box, " com calma");
  await user.click(
    within(notice).getByRole("button", { name: i18n.t("Retry") }),
  );
  await live.findByText("Oi! Sou o modelo falso do e2e.");
  expect(rowsWith(live, "diga ok")).toHaveLength(1);
  expect(typed(live)).toBe("diga ok com calma");
});

test("switching the model puts the old refusal notice away (#720)", async () => {
  plans = [
    {
      kind: "refuses",
      message: NOT_IN_PLAN,
      code: "provider_model_not_in_plan",
    },
  ];
  const live = open();
  await send(live, "diga ok");
  await live.findByTestId("transcript-stopped");

  const user = userEvent.setup({ document: live.container.ownerDocument });
  await user.click(live.getByRole("button", { name: /AI model: GPT-6 Astra/ }));
  await user.click(await live.findByRole("option", { name: /GPT-6 Luna/ }));
  await waitFor(() =>
    expect(live.queryByTestId("transcript-stopped")).toBeNull(),
  );
});

test("a refusal notice keeps Try again after a reload (#720)", async () => {
  plans = [
    {
      kind: "refuses",
      message: NOT_IN_PLAN,
      code: "provider_model_not_in_plan",
    },
    { kind: "answers", text: "Oi! Sou o modelo falso do e2e." },
  ];
  const live = open();
  await send(live, "diga ok");
  await live.findByTestId("transcript-stopped");

  live.unmount();
  const back = open();
  await settled(back, "diga ok");
  const restored = await back.findByTestId("transcript-stopped");
  expect(within(restored).getByRole("alert").textContent).toBe(
    i18n.t(NOT_IN_PLAN),
  );
  const user = userEvent.setup({ document: back.container.ownerDocument });
  await user.click(
    within(restored).getByRole("button", { name: i18n.t("Retry") }),
  );
  await back.findByText("Oi! Sou o modelo falso do e2e.");
  // One line after the reload as well: the retry did not append a second copy.
  expect(rowsWith(back, "diga ok")).toHaveLength(1);
  // The draft restored by the failed send is what the reload brought back; Retry takes it too.
  expect(typed(back)).toBe("");
});
