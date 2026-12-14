import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider, useCopilotKit } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { z } from "zod";
import {
  ChannelChat,
  NEWS_RETRY_DELAYS_MS,
} from "@/components/channels/channel-chat";
import i18n from "@/i18n";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { applyChannelEvent } from "@/lib/channels/use-channel-events";
import { generativeUiProviderOptions, PRODUCT_UI } from "@/lib/copilot/a2ui";
import { clearTranscriptCache } from "@/lib/copilot/transcript-cache";
import { queryClient } from "@/query-client";

type ChannelCache = InfiniteData<ChannelPage>;
const ActivityRequestSchema = z.object({
  agentId: z.string().nullable(),
  at: z.string(),
  text: z.string(),
});
type ActivityRequest = z.infer<typeof ActivityRequestSchema>;
const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "refresh-channel",
  name: "Refresh test",
  agentIds: ["refresh-bot"],
  threadId: "refresh-thread",
  active: true,
  lastMessageAt: "2026-09-09T00:00:00.000Z",
};
const initial = {
  id: "initial",
  role: "assistant",
  content: "Stored opening",
} satisfies Message;
const fresh = {
  id: "fresh",
  role: "assistant",
  content: "Fresh stored reply",
} satisfies Message;
const local: Message = {
  id: "local",
  role: "user",
  content: "Local message stays",
};
const broken = { id: "broken", role: "user", content: null };
const unavailable =
  "Couldn't load earlier messages. You can keep using this conversation.";
const oneHole =
  "One earlier message couldn't be read, so it isn't shown. Everything else is here.";
let originalFetch: typeof fetch;
let history: (threadId: string) => Promise<Response>;
let historyReads: string[];
let gatewaySnapshot: readonly Message[] = [];
let runRequests: { path: string; input: RunAgentInput }[] = [];
let activityRequests: ActivityRequest[] = [];
let runEvents: (input: RunAgentInput) => unknown[];
let core: ReturnType<typeof useCopilotKit>["copilotkit"] | undefined;
/** How long the join's stream takes to open: a slow join, as a reload of a long thread has. */
let joinDelayMs = 0;

function CoreProbe() {
  core = useCopilotKit().copilotkit;
  return null;
}
function stored(messages: unknown[]) {
  return NativeResponse.json({ messages });
}
function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    {
      headers: { "content-type": "text/event-stream" },
    },
  );
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.register();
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
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: [] });
      if (url.pathname === "/api/plugins/for/refresh-bot")
        return NativeResponse.json({ skills: [], tools: [] });
      // What the Bot's runs are offered is read from these, as the server answers them.
      if (url.pathname === "/api/agents/refresh-bot")
        return NativeResponse.json({
          agent: { id: "refresh-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === "/api/components/for-agent/refresh-bot")
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {
            "refresh-bot": { description: "Fixture", capabilities: {} },
          },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect")) {
        if (joinDelayMs > 0)
          await new Promise((resolve) => setTimeout(resolve, joinDelayMs));
        return sse([
          { type: "RUN_STARTED", threadId: channel.threadId, runId: "join" },
          { type: "MESSAGES_SNAPSHOT", messages: gatewaySnapshot },
          { type: "RUN_FINISHED", threadId: channel.threadId, runId: "join" },
        ]);
      }
      if (url.pathname.endsWith("/run")) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        const body = RunAgentInputSchema.parse(await request.json());
        runRequests.push({ path: url.pathname, input: body });
        return sse(runEvents(body));
      }
      if (/\/api\/channels\/[^/]+\/activity$/.test(url.pathname)) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        activityRequests.push(
          ActivityRequestSchema.parse(await request.json()),
        );
        return new NativeResponse(null, { status: 204 });
      }
      if (/\/api\/channels\/[^/]+\/busy$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      const match = url.pathname.match(/\/threads\/([^/]+)\/messages$/);
      if (match) {
        const threadId = match[1];
        if (!threadId) throw new Error("Missing fixture thread id");
        historyReads.push(threadId);
        return history(threadId);
      }
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
afterEach(async () => {
  cleanup();
  queryClient.clear();
  joinDelayMs = 0;
  // Each test is a fresh browser: the in-memory tail must not paint one test's conversation in the
  // next (#610 r3).
  await clearTranscriptCache();
  core = undefined;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function tree(selected: AgentChannel, generativeUi = false) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider
        runtimeUrl="http://localhost/api/runtime"
        {...generativeUiProviderOptions(generativeUi)}
      >
        <CoreProbe />
        <ChannelChat channel={selected} runtimeAgentId="refresh-bot" />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}
function cacheChannel(
  selected: AgentChannel,
  activity: ActivityFixture | null = null,
) {
  const summary: ChannelSummary = {
    ...selected,
    summary: null,
    lastMessage: activity?.text ?? null,
    lastMessageAgentId:
      activity === null
        ? "refresh-bot"
        : activity.agentId === undefined
          ? "refresh-bot"
          : activity.agentId,
    lastMessageAt: activity?.at ?? selected.lastMessageAt,
    createdAt: "2026-09-09T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
  };
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [{ channels: [summary], nextCursor: null }],
    pageParams: [""],
  });
}
function mounting(
  read: typeof history = async () => stored([initial]),
  snapshot: readonly Message[] = [],
  cachedActivity: ActivityFixture | null = null,
  generativeUi = false,
  /** False: the conversation list hasn't loaded when the conversation opens, as on a reload. */
  listed = true,
) {
  historyReads = [];
  gatewaySnapshot = snapshot;
  runRequests = [];
  activityRequests = [];
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];
  history = read;
  if (listed) cacheChannel(channel, cachedActivity);
  return render(tree(channel, generativeUi));
}
async function mounted() {
  const view = mounting();
  await view.findByText("Stored opening");
  return view;
}

/**
 * A trip form a Bot drew, as its conversation stores it: a committed surface activity whose operations
 * carry the A2UI version they were written in.
 */
function tripForm(version: string) {
  return {
    id: "channel-trip-form",
    role: "activity",
    activityType: "generative-ui-surface",
    content: {
      surfaceId: "trip",
      target: "chat",
      catalogId: PRODUCT_UI.id,
      status: "ready",
      rejected: [],
      operations: [
        {
          version,
          createSurface: {
            surfaceId: "trip",
            catalogId: PRODUCT_UI.id,
            dataModel: { destination: "Paris" },
          },
        },
        {
          version,
          updateComponents: {
            surfaceId: "trip",
            components: [
              {
                id: "root",
                component: "Column",
                children: ["destination", "confirm"],
              },
              {
                id: "destination",
                component: "TextField",
                label: "Destination",
                value: { "@path": "/destination" },
              },
              {
                id: "confirm",
                component: "Button",
                label: "Confirm trip",
                onClick: {
                  event: {
                    name: "confirm_trip",
                    context: { destination: { "@path": "/destination" } },
                  },
                },
              },
            ],
          },
        },
      ],
    },
  } satisfies Message;
}

test("generated UI actions run the actual channel agent and thread with edited values", async () => {
  const activity = tripForm("1.0");
  const view = mounting(async () => stored([activity]), [activity], null, true);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const destination = await view.findByRole("textbox", { name: "Destination" });
  await user.clear(destination);
  await user.type(destination, "Kyoto");
  await user.click(view.getByRole("button", { name: "Confirm trip" }));
  await waitFor(() => expect(runRequests).toHaveLength(1));
  expect(runRequests[0]?.path).toBe("/api/runtime/agent/refresh-bot/run");
  expect(runRequests[0]?.input.threadId).toBe(channel.threadId);
  expect(runRequests[0]?.input.messages.at(-1)).toMatchObject({
    role: "user",
    content: "Confirm trip\n\ndestination: Kyoto",
  });
  expect(runRequests[0]?.input.forwardedProps).toMatchObject({
    copilotkit: {
      ui: {
        metadata: {
          extensions: {
            copilotkit_transport: "tool",
            copilotkit_action: {
              action: {
                name: "confirm_trip",
                surfaceId: "trip",
                sourceComponentId: "confirm",
                context: { destination: "Kyoto" },
              },
            },
          },
        },
      },
    },
  });
});
/*
 * CopilotKit 1.83 wrote A2UI 1.0's version as "v1.0", and every interface a Bot drew on it is stored
 * that way. 1.84 reads only "1.0" (CopilotKit #8155), so a conversation from before the upgrade lost
 * its interfaces when it was reopened, and the next run in it took them away again.
 */
test("an interface an agent drew before the upgrade draws when its conversation is reopened, and stays through the next run", async () => {
  const activity = tripForm("v1.0");
  const view = mounting(async () => stored([activity]), [activity], null, true);
  const destination = await view.findByRole("textbox", { name: "Destination" });
  expect((destination as HTMLInputElement).value).toBe("Paris");

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(view.getByRole("button", { name: "Confirm trip" }));
  await waitFor(() => expect(runRequests).toHaveLength(1));
  await waitFor(() => expect(currentAgent().isRunning).toBe(false));
  expect(
    (view.getByRole("textbox", { name: "Destination" }) as HTMLInputElement)
      .value,
  ).toBe("Paris");
});
function currentAgent(selected = channel) {
  const agent = core?.getAgent(`channel:${selected.id}`);
  if (!agent) throw new Error("Mounted channel agent is not registered");
  return agent;
}
type ActivityFixture = { agentId?: string | null; text?: string; at?: string };

async function announce(
  at: number,
  selected = channel,
  activity: ActivityFixture = {},
) {
  await act(async () => {
    queryClient.setQueryData<ChannelCache>(channelKeys.list(), (cache) => {
      if (!cache) throw new Error("No mounted channel cache");
      const patched = applyChannelEvent(cache, {
        channelId: selected.id,
        lastMessage: activity.text ?? "Agent announced a turn",
        lastMessageAgentId:
          activity.agentId === undefined ? "refresh-bot" : activity.agentId,
        lastMessageAt:
          activity.at ?? `2026-09-09T00:00:${String(at).padStart(2, "0")}.000Z`,
      });
      if (patched === "unknown")
        throw new Error("Announced channel missing from cache");
      return patched;
    });
  });
}
function delayedResponse() {
  let resolve: (response: Response) => void = () => {
    throw new Error("Response not initialized");
  };
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Real provider, ChannelChat, history reader, and query cache; only the HTTP boundary is synthetic.
test.each([
  { name: "partial gateway snapshot", snapshot: [initial] },
  { name: "empty gateway snapshot", snapshot: [] },
])(
  "a failed mount restore warns over $name and after a same-thread send",
  async ({ snapshot }) => {
    const view = mounting(
      async () => new NativeResponse("failed", { status: 500 }),
      snapshot,
    );
    await view.findByText(unavailable, {}, { timeout: 5000 });
    if (snapshot.length > 0)
      expect(view.getByText(initial.content)).toBeTruthy();
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.type(
      view.getByRole("textbox", { name: "Message" }),
      "Later local turn",
    );
    await user.click(view.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(runRequests).toHaveLength(1));
    expect(runRequests[0]?.path).toBe("/api/runtime/agent/refresh-bot/run");
    expect(runRequests[0]?.input.threadId).toBe(channel.threadId);
    expect(runRequests[0]?.input.messages.slice(0, snapshot.length)).toEqual([
      ...snapshot,
    ]);
    expect(runRequests[0]?.input.messages.at(-1)).toMatchObject({
      role: "user",
      content: "Later local turn",
    });
    expect(view.getByText(unavailable)).toBeTruthy();
    expect(view.queryByText(/different CopilotKit project/)).toBeNull();
  },
);

test("a finished run without new assistant text does not report a prior assistant as new activity", async () => {
  const priorReply = {
    id: "prior-run-reply",
    role: "assistant",
    content: "Earlier answer",
  } satisfies Message;
  const view = mounting(async () => stored([initial]), [initial]);
  await view.findByText(initial.content);
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    {
      type: "TEXT_MESSAGE_START",
      messageId: priorReply.id,
      role: "assistant",
    },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: priorReply.id,
      delta: priorReply.content,
    },
    { type: "TEXT_MESSAGE_END", messageId: priorReply.id },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Ask for the first answer",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(priorReply.content);
  await waitFor(() =>
    expect(
      activityRequests.filter(
        (activity) =>
          activity.agentId === "refresh-bot" &&
          activity.text === priorReply.content,
      ),
    ).toHaveLength(1),
  );

  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Ask for a no-text follow-up",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(runRequests).toHaveLength(2));
  await new Promise((resolve) => setTimeout(resolve, 1000));

  expect(
    activityRequests.filter(
      (activity) =>
        activity.agentId === "refresh-bot" &&
        activity.text === priorReply.content,
    ),
  ).toHaveLength(1);
});

test("a finished run with new assistant text still reports that assistant text as activity", async () => {
  const reply = {
    id: "current-run-reply",
    role: "assistant",
    content: "Current run answer",
  } satisfies Message;
  const view = mounting(async () => stored([initial]), [initial]);
  await view.findByText(initial.content);
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "TEXT_MESSAGE_START", messageId: reply.id, role: "assistant" },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: reply.id,
      delta: reply.content,
    },
    { type: "TEXT_MESSAGE_END", messageId: reply.id },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Ask for current answer",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(reply.content);
  await waitFor(() =>
    expect(
      activityRequests.some(
        (activity) =>
          activity.agentId === "refresh-bot" && activity.text === reply.content,
      ),
    ).toBe(true),
  );
});

test("a same-tab activity echo does not append a lagging durable partial beside the completed local reply", async () => {
  const fullReply = {
    id: "streamed-full-reply",
    role: "assistant",
    content: "I can answer this fully from the live run.",
  } satisfies Message;
  const partialEcho = {
    id: "durable-lagging-partial",
    role: "assistant",
    content: "I can answer this fully",
  } satisfies Message;
  const view = mounting(async () => stored([initial]), [initial]);
  await view.findByText(initial.content);
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    {
      type: "TEXT_MESSAGE_START",
      messageId: fullReply.id,
      role: "assistant",
    },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: fullReply.id,
      delta: fullReply.content,
    },
    { type: "TEXT_MESSAGE_END", messageId: fullReply.id },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Ask for live answer",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(fullReply.content);
  await waitFor(() =>
    expect(
      activityRequests.some(
        (activity) =>
          activity.agentId === "refresh-bot" &&
          activity.text === fullReply.content,
      ),
    ).toBe(true),
  );
  const selfActivity = activityRequests.find(
    (activity) =>
      activity.agentId === "refresh-bot" && activity.text === fullReply.content,
  );
  if (!selfActivity) throw new Error("Missing self-reported agent activity");
  history = async () => stored([initial, partialEcho]);
  /*
   * A page read can finish before the turn's own refresh starts, so the opening read and that
   * refresh are two requests in that order. What this test owns is that the self echo adds no
   * third: the count stays where the turn left it.
   */
  const readsBeforeEcho = historyReads.length;
  await announce(1, channel, selfActivity);
  expect(historyReads).toHaveLength(readsBeforeEcho);

  expect(view.getByText(fullReply.content)).toBeTruthy();
  expect(view.queryByText(partialEcho.content)).toBeNull();
  expect(currentAgent().messages.map((message) => message.id)).toContain(
    fullReply.id,
  );
  expect(currentAgent().messages.map((message) => message.id)).not.toContain(
    partialEcho.id,
  );
});

test("a same-timestamp different activity after a self echo still refreshes durable history", async () => {
  const fullReply = {
    id: "local-live-reply",
    role: "assistant",
    content: "Local reply already rendered",
  } satisfies Message;
  const relayed = {
    id: "same-time-relayed-reply",
    role: "assistant",
    content: "Same timestamp relayed reply",
  } satisfies Message;
  const view = mounting(async () => stored([initial]), [initial]);
  await view.findByText(initial.content);
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    {
      type: "TEXT_MESSAGE_START",
      messageId: fullReply.id,
      role: "assistant",
    },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: fullReply.id,
      delta: fullReply.content,
    },
    { type: "TEXT_MESSAGE_END", messageId: fullReply.id },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Ask before same-time relay",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(fullReply.content);
  await waitFor(() =>
    expect(
      activityRequests.some(
        (activity) =>
          activity.agentId === "refresh-bot" &&
          activity.text === fullReply.content,
      ),
    ).toBe(true),
  );
  const selfActivity = activityRequests.find(
    (activity) =>
      activity.agentId === "refresh-bot" && activity.text === fullReply.content,
  );
  if (!selfActivity) throw new Error("Missing self-reported agent activity");

  await announce(1, channel, selfActivity);
  const readsBeforeRelay = historyReads.length;
  history = async () => stored([initial, relayed]);
  await announce(1, channel, {
    ...selfActivity,
    agentId: "relay-bot",
    text: "Different same-time relay",
  });

  await view.findByText(relayed.content);
  expect(historyReads).toHaveLength(readsBeforeRelay + 1);
  expect(currentAgent().messages.map((message) => message.id)).toContain(
    relayed.id,
  );
});

test.each([
  { name: "different timestamp", override: { at: "2026-09-09T00:00:10.000Z" } },
  {
    name: "different text",
    override: { text: "A different agent-authored update" },
  },
  { name: "different agent", override: { agentId: "relay-bot" } },
])(
  "a $name activity after a self report still refreshes durable history",
  async ({ override }) => {
    const fullReply = {
      id: "local-live-reply",
      role: "assistant",
      content: "Local reply already rendered",
    } satisfies Message;
    const relayed = {
      id: "relayed-durable-reply",
      role: "assistant",
      content: "Relayed durable reply",
    } satisfies Message;
    const view = mounting(async () => stored([initial]), [initial]);
    await view.findByText(initial.content);
    runEvents = (input) => [
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      {
        type: "TEXT_MESSAGE_START",
        messageId: fullReply.id,
        role: "assistant",
      },
      {
        type: "TEXT_MESSAGE_CONTENT",
        messageId: fullReply.id,
        delta: fullReply.content,
      },
      { type: "TEXT_MESSAGE_END", messageId: fullReply.id },
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ];

    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.type(
      view.getByRole("textbox", { name: "Message" }),
      "Ask before relay",
    );
    await user.click(view.getByRole("button", { name: "Send message" }));
    await view.findByText(fullReply.content);
    await waitFor(() =>
      expect(
        activityRequests.some(
          (activity) =>
            activity.agentId === "refresh-bot" &&
            activity.text === fullReply.content,
        ),
      ).toBe(true),
    );
    const selfActivity = activityRequests.find(
      (activity) =>
        activity.agentId === "refresh-bot" &&
        activity.text === fullReply.content,
    );
    if (!selfActivity) throw new Error("Missing self-reported agent activity");

    history = async () => stored([initial, relayed]);
    const readsBeforeRelay = historyReads.length;
    await announce(1, channel, { ...selfActivity, ...override });
    await view.findByText(relayed.content);
    expect(historyReads).toHaveLength(readsBeforeRelay + 1);
    expect(currentAgent().messages.map((message) => message.id)).toContain(
      relayed.id,
    );
  },
);

test("a ready durable mount adds the newer turn beyond the gateway snapshot", async () => {
  const view = mounting(async () => stored([initial, fresh]), [initial]);
  await view.findByText(fresh.content);
  expect(view.getByText(initial.content)).toBeTruthy();
  expect(view.queryByText(unavailable)).toBeNull();
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    "initial",
    "fresh",
  ]);
});

test.each([false, true])(
  "mount keeps a readable gateway tool result while restoring newer durable replies (longer store: %s)",
  async (longerStore) => {
    const toolCall = {
      id: "tool-call",
      role: "assistant",
      toolCalls: [
        {
          id: "call",
          type: "function",
          function: { name: "inspect", arguments: "{}" },
        },
      ],
    } satisfies Message;
    const toolResult = {
      id: "tool-result",
      role: "tool",
      toolCallId: "call",
      content: "Readable gateway tool output",
    } satisfies Message;
    const latest = {
      id: "latest",
      role: "assistant",
      content: "Latest durable reply",
    } satisfies Message;
    const later = longerStore ? [fresh, latest] : [fresh];
    const snapshot = [initial, toolCall, toolResult];
    const view = mounting(
      async () =>
        stored([
          initial,
          toolCall,
          { ...toolResult, content: { unsupported: "stored result shape" } },
          ...later,
        ]),
      snapshot,
    );
    await view.findByText(fresh.content);
    if (longerStore) expect(view.getByText(latest.content)).toBeTruthy();
    expect(view.getByText(oneHole)).toBeTruthy();
    expect(currentAgent().messages).toEqual([...snapshot, ...later]);
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.type(
      view.getByRole("textbox", { name: "Message" }),
      "Continue restored conversation",
    );
    await user.click(view.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(runRequests).toHaveLength(1));
    expect(runRequests[0]?.input.threadId).toBe(channel.threadId);
    expect(runRequests[0]?.input.messages.slice(0, -1)).toEqual([
      ...snapshot,
      ...later,
    ]);
  },
);

/*
 * A STALL RELEASES THE SEND GATE AT ONCE, AND IS WAITED FOR RATHER THAN ASKED AGAIN (#578 r2).
 * The read on opening stops holding the message after its deadline, and the message goes then, as
 * it always has. The read itself goes on to the ceiling. A read that was only slow — a link busy
 * with a 95MB picture, a long conversation the store takes seconds to build — used to be cut off
 * there and asked again, four times more, each cut off the same way: the conversation opened empty
 * and said "Couldn't load earlier messages", and the store built its history once for every ask.
 * Now the one read is waited for, and what it brings is merged when it lands.
 */
test("a stalled mount history read releases the send gate at once, and is waited for rather than asked again", async () => {
  const pending = delayedResponse();
  // Each request its own answer, as a server gives: one body can be read only once.
  const view = mounting(
    (_threadId) => pending.promise.then((response) => response.clone()),
    [initial],
  );
  await waitFor(() => expect(historyReads).toHaveLength(1));
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Send while history stalls",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));

  // Released by the first read's deadline, as before, and no notice: the read is still on its way.
  await waitFor(() => expect(runRequests).toHaveLength(1), { timeout: 4000 });
  expect(view.queryByText(unavailable)).toBeNull();
  expect(runRequests[0]?.path).toBe("/api/runtime/agent/refresh-bot/run");
  expect(runRequests[0]?.input.threadId).toBe(channel.threadId);
  expect(runRequests[0]?.input.messages.slice(0, -1)).toEqual([initial]);
  expect(runRequests[0]?.input.messages.at(-1)).toMatchObject({
    role: "user",
    content: "Send while history stalls",
  });

  /*
   * PAST EVERY RETRY A READ CUT OFF AT ITS DEADLINE USED TO MAKE. The opening's read is still the
   * only one: nothing asked again because it was slow. (A read once the turn sent meanwhile is over
   * is for what that turn stored, which `useFollowTurn` decides in the real app; this screen does
   * not follow a run it did not see start.)
   */
  await act(() => new Promise((resolve) => setTimeout(resolve, 5000)));
  expect(historyReads).toHaveLength(1);
  expect(view.queryByText(unavailable)).toBeNull();

  // The store answers at last, with the history and the message sent meanwhile: it is merged.
  const sent = runRequests[0]?.input.messages.at(-1);
  if (sent?.role !== "user") throw new Error("Missing UI user message");
  await act(async () => pending.resolve(stored([initial, fresh, sent])));
  await view.findByText(fresh.content);
  expect(view.queryByText(unavailable)).toBeNull();
  const transcript = view.container.textContent ?? "";
  expect(transcript.indexOf(fresh.content)).toBeLessThan(
    transcript.indexOf("Send while history stalls"),
  );
}, 20_000);

test("an unmounted history read cannot append messages to its former agent", async () => {
  const pending = delayedResponse();
  const view = mounting(() => pending.promise, [initial]);
  await waitFor(() => expect(historyReads).toHaveLength(1));
  const formerAgent = currentAgent();
  view.unmount();
  await act(async () => pending.resolve(stored([initial, fresh])));
  expect(formerAgent.messages).toEqual([initial]);
});

test("explicit valid-empty durable history finishes without a failure notice", async () => {
  const view = mounting(async () => stored([]));
  await waitFor(() => expect(historyReads).toHaveLength(1));
  await waitFor(() =>
    expect(
      view
        .getByRole("textbox", { name: "Message" })
        .getAttribute("contenteditable"),
    ).toBe("true"),
  );
  expect(view.queryByText(unavailable)).toBeNull();
  expect(currentAgent().messages).toEqual([]);
});

test("headless unreadable-only history updates the notice while preserving local messages", async () => {
  const view = await mounted();
  await act(async () => currentAgent().addMessage(local));
  history = async () => stored([broken]);
  await announce(1);
  await view.findByText(oneHole);
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    "initial",
    "local",
  ]);
});

test("a successful same-message refresh is not overwritten by later unavailable retries", async () => {
  const view = await mounted();
  await act(async () => currentAgent().addMessage(local));
  const beforeRefresh = historyReads.length;
  let refreshReads = 0;
  const lastRetry = delayedResponse();
  history = async () => {
    refreshReads += 1;
    if (refreshReads === 1) return stored([initial, broken]);
    if (refreshReads === 2)
      return new NativeResponse("failed", { status: 500 });
    return lastRetry.promise;
  };

  await announce(1);
  await view.findByText(oneHole);
  /*
   * The refresh retries at 0, 750 and 1500 ms after each read, so its last read lands about 2250 ms
   * after the first. This used to sleep 2300 ms and then count, a margin of about 45 ms: on a busy
   * runner the retry timers fire late, the sleep ended before the third read, and the count came out
   * 2. So it waits for the third read itself, then answers it here, inside act, so the failure that
   * read reports has been handled before the notice is checked.
   */
  await waitFor(() => expect(historyReads.length - beforeRefresh).toBe(3), {
    timeout: 4000,
  });
  await act(async () => {
    lastRetry.resolve(new NativeResponse("failed", { status: 500 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(historyReads.length - beforeRefresh).toBe(3);
  expect(view.getByText(oneHole)).toBeTruthy();
  expect(view.queryByText(unavailable)).toBeNull();
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    "initial",
    "local",
  ]);
}, 5000);

test("a cached agent activity before mount retries stale durable history and restores the later message", async () => {
  const later = {
    id: "cached-activity-reply",
    role: "assistant",
    content: "Cached activity durable reply",
  } satisfies Message;
  let reads = 0;
  const view = mounting(
    async () => {
      reads += 1;
      return stored(reads < 3 ? [initial] : [initial, later]);
    },
    [initial],
    {
      agentId: "refresh-bot",
      at: "2026-09-10T12:00:00.000Z",
      text: "Cached agent activity",
    },
  );

  await view.findByText(later.content, {}, { timeout: 3000 });

  expect(reads).toBe(3);
  expect(historyReads).toEqual([
    channel.threadId,
    channel.threadId,
    channel.threadId,
  ]);
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    "initial",
    later.id,
  ]);
  expect(view.queryByText(unavailable)).toBeNull();
});

test("a first ready stale refresh still retries and renders a later stored message", async () => {
  const view = await mounted();
  const beforeRefresh = historyReads.length;
  let refreshReads = 0;
  history = async () => {
    refreshReads += 1;
    return stored(refreshReads === 1 ? [initial] : [initial, fresh]);
  };

  await announce(1);
  await view.findByText(fresh.content);

  expect(historyReads.length - beforeRefresh).toBe(2);
  expect(view.queryByText(unavailable)).toBeNull();
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    "initial",
    "fresh",
  ]);
}, 3000);

test("mixed history, exhausted failure, and recovery update the notice without duplicating messages", async () => {
  const view = await mounted();
  await act(async () => currentAgent().addMessage(local));
  history = async () => stored([initial, fresh, broken]);
  await announce(1);
  await view.findByText("Fresh stored reply");
  await view.findByText(oneHole);
  const beforeFailure = historyReads.length;
  history = async () => new NativeResponse("failed", { status: 500 });
  await announce(2);
  // What's new couldn't be read, tried again by itself first: said as that, not as history lost.
  await view.findByRole("button", { name: "Try again" }, { timeout: 12_000 });
  expect(historyReads.length - beforeFailure).toBe(
    1 + NEWS_RETRY_DELAYS_MS.length,
  );
  expect(view.queryByText(unavailable)).toBeNull();
  expect(view.getByText(oneHole)).toBeTruthy();
  history = async () => stored([initial, fresh]);
  await announce(3);
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Try again" })).toBeNull(),
  );
  await waitFor(() => expect(view.queryByText(oneHole)).toBeNull());
  expect(view.queryByText(unavailable)).toBeNull();
  expect(currentAgent().messages.map((message) => message.id)).toEqual([
    "initial",
    "local",
    "fresh",
  ]);
}, 20_000);

/*
 * A REPLY FROM ANOTHER TAB COMES IN EVEN WHEN THE STORE CAN'T GIVE IT AT FIRST. Found on a
 * 3,300-message conversation: a reply sent from another tab shows here only through the read of
 * what's new, the store was busy, the read failed, and the conversation said "Couldn't load earlier
 * messages" under a working history and never asked again, so the reply never showed. A read of
 * what's new is tried again by itself, waiting longer each time, as a query is and as Claude Code
 * retries a dropped request; only when every try fails is it said, in its own words, with Try again.
 *
 * Ported from CopilotKit/OpenBot #3872 (MIT); see THIRD_PARTY_NOTICES.md.
 */
test("a reply sent from another tab comes in by itself when the store fails the first reads of what's new", async () => {
  const view = await mounted();
  const before = historyReads.length;
  let reads = 0;
  history = async () => {
    reads += 1;
    return reads <= 3
      ? new NativeResponse("busy", { status: 503 })
      : stored([initial, fresh]);
  };
  await announce(1, channel, { text: fresh.content });
  await view.findByText(fresh.content, {}, { timeout: 12_000 });
  expect(historyReads.length - before).toBe(4);
  // Nothing said: the reads tried again by themselves did the job.
  expect(view.queryByText(unavailable)).toBeNull();
  expect(view.queryByRole("button", { name: "Try again" })).toBeNull();
}, 20_000);

test("a read of what's new that fails every try says so with Try again, and Try again brings the reply in", async () => {
  const view = await mounted();
  history = async () => new NativeResponse("busy", { status: 503 });
  await announce(1, channel, { text: fresh.content });
  const tryAgain = await view.findByRole(
    "button",
    { name: "Try again" },
    { timeout: 12_000 },
  );
  // Over the view, not in the column above the box, where it took room and moved the rows.
  expect(tryAgain.closest("[data-newer-messages]")).not.toBeNull();
  expect(tryAgain.closest("[data-slot=message-scroller]")).not.toBeNull();
  // The history on screen is all there: nothing says it isn't.
  expect(view.queryByText(unavailable)).toBeNull();
  expect(view.getByText(initial.content)).toBeTruthy();

  history = async () => stored([initial, fresh]);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(tryAgain);
  await view.findByText(fresh.content);
  expect(view.queryByRole("button", { name: "Try again" })).toBeNull();
}, 20_000);

test("a slower refresh cannot replace a newer notice or append obsolete history", async () => {
  const view = await mounted();
  const old = delayedResponse();
  history = () => old.promise;
  await announce(1);
  await waitFor(() => expect(historyReads).toHaveLength(2));
  history = async () => stored([initial, fresh, broken]);
  await announce(2);
  await view.findByText("Fresh stored reply");
  await act(async () =>
    old.resolve(
      stored([
        { id: "obsolete", role: "assistant", content: "Obsolete history" },
      ]),
    ),
  );
  expect(view.getByText(oneHole)).toBeTruthy();
  expect(view.queryByText("Obsolete history")).toBeNull();
});

test("a cancelled channel refresh cannot replace the next channel's notice or messages", async () => {
  const view = await mounted();
  const old = delayedResponse();
  history = () => old.promise;
  await announce(1);
  await waitFor(() => expect(historyReads).toHaveLength(2));
  const next = { ...channel, id: "next-channel", threadId: "next-thread" };
  history = async () => stored([initial, broken]);
  cacheChannel(next);
  view.rerender(tree(next));
  await view.findByText(oneHole);
  await act(async () =>
    old.resolve(
      stored([
        { id: "obsolete", role: "assistant", content: "Wrong channel history" },
      ]),
    ),
  );
  expect(view.getByText(oneHole)).toBeTruthy();
  expect(currentAgent(next).messages.map((message) => message.id)).toEqual([
    "initial",
  ]);
  expect(view.queryByText("Wrong channel history")).toBeNull();
});

test.each(["unavailable", "unreadable", "readable"])(
  "a delayed %s mount read cannot overwrite the notice from a newer agent refresh",
  async (outcome) => {
    const old = delayedResponse();
    const view = mounting(() => old.promise);
    await waitFor(() => expect(historyReads).toHaveLength(1));
    history = async () => stored([fresh, broken]);
    /*
     * Once the opening is over, its read still out: what's heard before then is the opening's to
     * bring in (see the reload test below), and asked for meanwhile it was a second copy of it.
     */
    await act(() => new Promise((resolve) => setTimeout(resolve, 3_500)));
    await announce(1);
    await waitFor(() =>
      expect(currentAgent().messages.map((message) => message.id)).toEqual([
        "fresh",
      ]),
    );
    await act(async () =>
      old.resolve(
        outcome === "unavailable"
          ? new NativeResponse("failed", { status: 500 })
          : outcome === "unreadable"
            ? stored([broken, { ...broken, id: "old-hole" }])
            : stored([
                fresh,
                { id: "obsolete", role: "assistant", content: "Old reply" },
              ]),
      ),
    );
    await view.findByText(oneHole);
    expect(currentAgent().messages.map((message) => message.id)).toEqual([
      "fresh",
    ]);
  },
  15_000,
);

test.each([false, true])(
  "recovery restores durable order after a UI send (known prefix: %s)",
  async (prefixPresent) => {
    const view = mounting(async () =>
      prefixPresent
        ? stored([initial])
        : new NativeResponse("failed", { status: 500 }),
    );
    await view.findByText(
      prefixPresent ? initial.content : unavailable,
      {},
      { timeout: 5000 },
    );
    const user = userEvent.setup({ document: view.container.ownerDocument });
    const editor = view.getByRole("textbox", { name: "Message" });
    await user.type(editor, "Local turn after mount completed");
    await user.click(view.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(runRequests).toHaveLength(1));
    const sent = runRequests[0]?.input.messages.at(-1);
    if (sent?.role !== "user") throw new Error("Missing UI user message");
    history = async () => stored([initial, sent, fresh]);
    await announce(1);
    await view.findByText(fresh.content);
    expect(view.queryByText(unavailable)).toBeNull();
    const transcript = view.container.textContent ?? "";
    expect(transcript.indexOf(initial.content)).toBeLessThan(
      transcript.indexOf("Local turn after mount completed"),
    );
    expect(transcript.indexOf("Local turn after mount completed")).toBeLessThan(
      transcript.indexOf(fresh.content),
    );
    await user.type(editor, "Capture restored ordering");
    await user.click(view.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(runRequests).toHaveLength(2));
    expect(runRequests[1]?.input.threadId).toBe(channel.threadId);
    expect(runRequests[1]?.input.messages.slice(0, 3)).toEqual([
      initial,
      sent,
      fresh,
    ]);
    expect(currentAgent().messages.map((message) => message.id)).toEqual(
      runRequests[1]?.input.messages.map((message) => message.id),
    );
  },
);

test.each(["mount", "refresh"])(
  "%s restores a shorter durable snapshot around local messages without replacing their content",
  async (phase) => {
    const toolCall = {
      id: "tool-call",
      role: "assistant",
      toolCalls: [
        {
          id: "call",
          type: "function",
          function: { name: "inspect", arguments: "{}" },
        },
      ],
    } satisfies Message;
    const toolResult = {
      id: "tool-result",
      role: "tool",
      toolCallId: "call",
      content: "Local tool output",
    } satisfies Message;
    const streaming = {
      id: "streaming",
      role: "assistant",
      content: "Current streamed text",
    } satisfies Message;
    const secondAnchor = {
      id: "second-anchor",
      role: "user",
      content: "Current anchor content",
    } satisfies Message;
    const prefix = {
      id: "prefix",
      role: "assistant",
      content: "Missing durable prefix",
    } satisfies Message;
    const interior = {
      id: "interior",
      role: "assistant",
      content: "Missing durable interior",
    } satisfies Message;
    const snapshot = [
      local,
      initial,
      toolCall,
      toolResult,
      secondAnchor,
      streaming,
    ];
    const durable = [
      prefix,
      { ...initial, content: "Stale opening content" },
      interior,
      { ...secondAnchor, content: "Stale anchor content" },
      fresh,
    ];
    const view = mounting(
      async () => stored(phase === "mount" ? durable : []),
      snapshot,
    );
    if (phase === "refresh") {
      await view.findByText(streaming.content);
      history = async () => stored(durable);
      await announce(1);
    }
    await view.findByText(interior.content);
    expect(currentAgent().messages).toEqual([
      local,
      prefix,
      initial,
      toolCall,
      toolResult,
      interior,
      secondAnchor,
      streaming,
      fresh,
    ]);
    history = async () =>
      stored([prefix, initial, interior, secondAnchor, interior]);
    await announce(2);
    await waitFor(() => expect(historyReads.length).toBeGreaterThanOrEqual(3));
    expect(currentAgent().messages).toEqual([
      local,
      prefix,
      initial,
      toolCall,
      toolResult,
      interior,
      secondAnchor,
      streaming,
      fresh,
    ]);
  },
);

test.each(["mount", "refresh"])(
  "%s without shared IDs keeps local order and appends unique durable messages",
  async (phase) => {
    const view = mounting(
      async () => stored(phase === "mount" ? [fresh, fresh] : []),
      [initial, local],
    );
    if (phase === "refresh") {
      await view.findByText(initial.content);
      history = async () => stored([fresh, fresh]);
      await announce(1);
    }
    await view.findByText(fresh.content);
    expect(currentAgent().messages).toEqual([initial, local, fresh]);
  },
);

test("a turn that shares a file reads the stored turn and draws its card (#559)", async () => {
  const replyId = "reply-with-file";
  const reply = {
    id: replyId,
    role: "assistant",
    content: "Here is the file you asked for.",
  } satisfies Message;
  const delivered = {
    ...reply,
    content: [
      { type: "text", text: reply.content },
      {
        type: "file",
        fileId: "file-1",
        name: "qa-sentinel.txt",
        size: 60,
        mimeType: "text/plain",
        kind: "code",
      },
    ],
  } as unknown as Message;
  let journaled = false;
  const view = mounting(
    async () => stored(journaled ? [initial, delivered] : [initial]),
    [initial],
  );
  await view.findByText(initial.content);
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    {
      type: "TOOL_CALL_START",
      toolCallId: "call-1",
      toolCallName: "share_file",
      parentMessageId: replyId,
    },
    { type: "TOOL_CALL_END", toolCallId: "call-1" },
    { type: "TEXT_MESSAGE_START", messageId: replyId, role: "assistant" },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: replyId,
      delta: reply.content,
    },
    { type: "TEXT_MESSAGE_END", messageId: replyId },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];
  journaled = true;
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Share the QA file",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(reply.content);
  /*
   * The card is drawn from the `file` part the server writes on the stored turn; the live message
   * has only the words and the tool step. Without reading the turn back after it ends, the file
   * stayed in the panel and the message promised an attachment with no card.
   */
  await view.findByTestId("delivered-file-file-1", undefined, {
    timeout: 3000,
  });
});

/*
 * #578 r2: a long conversation opens with its history, asked for once.
 *
 * The store builds a long conversation's whole history for every read, which takes seconds. Every
 * read used to be cut off at 1.5 s and asked again — five times on one opening — so the
 * conversation opened empty with "Couldn't load earlier messages" and the store built the same
 * history once for each ask. Now the opening's one read is waited for (up to 15 s), and what it
 * brings is merged when it lands.
 */
test("a long conversation whose history takes seconds to read opens with it, reading it once", async () => {
  const turns = 150;
  const long = Array.from({ length: turns }, (_, index) => [
    { id: `long-user-${index}`, role: "user", content: `Question ${index}` },
    {
      id: `long-reply-${index}`,
      role: "assistant",
      content: `Answer number ${index} to the question.`,
    },
  ]).flat();
  const last = `Answer number ${turns - 1} to the question.`;
  const view = mounting(async () => {
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    return stored(long);
  }, []);

  await view.findByText(last, {}, { timeout: 8_000 });
  await act(() => new Promise((resolve) => setTimeout(resolve, 1_000)));

  expect(view.getByText(`Question ${turns - 1}`)).toBeTruthy();
  expect(view.container.textContent).not.toContain(unavailable);
  expect(historyReads).toHaveLength(1);
}, 20_000);

/*
 * A RELOAD OF A LONG CONVERSATION READS ITS HISTORY ONCE, AND SHOWS IT LOADING UNTIL IT IS IN. Found
 * on a 3,300-message conversation whose store took seconds to answer: the conversation list loaded a
 * moment after the conversation opened, its Bot's last line was taken for news, and a second read of
 * the same newest page went out beside the opening's. That read also took the history over from the
 * opening, which then dropped its loading state with nothing to show: an empty conversation for
 * seconds, then the history. The list's line is the opening's to bring in, as it is when the list is
 * there first.
 *
 * Ported from CopilotKit/OpenBot #3872 (MIT).
 */
test("a reload whose conversation list loads after it opens reads the history once, and shows it loading until it is in", async () => {
  // The join of a long thread is slow: the list lands while it is still replaying.
  joinDelayMs = 600;
  const view = mounting(
    () =>
      new Promise<Response>((resolve) =>
        setTimeout(() => resolve(stored([initial, fresh])), 4_000),
      ),
    [],
    null,
    false,
    false,
  );
  // The list lands a moment later, with the Bot's last line, as the sidebar's read does.
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  await act(async () =>
    cacheChannel(channel, {
      text: fresh.content,
      at: "2026-09-09T00:00:00.000Z",
    }),
  );
  // Every moment until the history is in, the conversation says it is loading: never empty.
  const loading = () =>
    view.queryByRole("status", { name: "Loading this conversation" });
  for (let waited = 0; !view.queryByText(fresh.content); waited += 100) {
    if (waited > 8_000) throw new Error("the history never came in");
    expect(loading()).not.toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  }
  expect(loading()).toBeNull();
  // One read of the history, and none after it for the list's line it already holds.
  await act(() => new Promise((resolve) => setTimeout(resolve, 2_500)));
  expect(historyReads).toEqual([channel.threadId]);
}, 20_000);

test("a share_file turn keeps reading until the stored file part arrives (#546)", async () => {
  const replyId = "reply-file-late";
  const liveText = "The report is attached.";
  const reply = {
    id: replyId,
    role: "assistant",
    content: liveText,
  } satisfies Message;
  const longer = {
    ...reply,
    content: `${liveText} It is ready to download.`,
  } satisfies Message;
  const delivered = {
    ...reply,
    content: [
      { type: "text", text: longer.content },
      {
        type: "file",
        fileId: "file-late",
        name: "report.txt",
        size: 12,
        mimeType: "text/plain",
        kind: "code",
      },
    ],
  } as unknown as Message;
  let afterSend = false;
  let pullReads = 0;
  /*
   * THE STORE ANSWERS TWICE, AS IT DOES IN PRODUCTION: the first read brings the answer with more
   * words and no card, the second brings the `file` part the turn journaled a beat later. The
   * screen used to merge the first read, stop, and leave the message promising an attachment with
   * nothing to open until a reload.
   */
  const view = mounting(async () => {
    if (!afterSend) return stored([initial]);
    pullReads += 1;
    return stored(pullReads >= 2 ? [initial, delivered] : [initial, longer]);
  }, [initial]);
  await view.findByText(initial.content);
  runEvents = (input) => [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    {
      type: "TOOL_CALL_START",
      toolCallId: "call-late",
      toolCallName: "share_file",
      parentMessageId: replyId,
    },
    { type: "TOOL_CALL_END", toolCallId: "call-late" },
    { type: "TEXT_MESSAGE_START", messageId: replyId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: replyId, delta: liveText },
    { type: "TEXT_MESSAGE_END", messageId: replyId },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];
  afterSend = true;
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Share the report",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(/The report is attached/);
  await view.findByTestId("delivered-file-file-late", undefined, {
    timeout: 5000,
  });
});

/**
 * A reload in the middle of an answer (#610 r3).
 *
 * The browser is refreshed while the Bot is still writing. On the way back the only truth is the
 * stored thread: the full answer has to be there, once — not the piece that had arrived before the
 * refresh, and not the piece plus the whole. Twelve iterations: the upstream's per-conversation
 * agent cache was reverted because this failed in five of twelve without it (0 of 12 on this path).
 */
test("a reload in the middle of an answer shows the stored answer once, twelve times (#610 r3)", async () => {
  let passed = 0;
  const failures: string[] = [];
  for (let round = 0; round < 12; round += 1) {
    try {
      const answerId = `reload-answer-${round}`;
      const question = `Pergunta ${round}`;
      const partial = `Resposta ${round}`;
      const full = `Resposta completa ${round}`;
      const userTurn: Message = {
        id: `reload-user-${round}`,
        role: "user",
        content: question,
      };
      const answer: Message = {
        id: answerId,
        role: "assistant",
        content: full,
      };
      let storedThread: Message[] = [initial];
      const first = mounting(async () => stored(storedThread));
      await first.findByText("Stored opening");
      // The answer starts and never ends: the refresh happens while it is being written.
      runEvents = (input) => [
        { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
        {
          type: "TEXT_MESSAGE_START",
          messageId: answerId,
          role: "assistant",
        },
        {
          type: "TEXT_MESSAGE_CONTENT",
          messageId: answerId,
          delta: partial,
        },
      ];
      const user = userEvent.setup({ document: first.container.ownerDocument });
      await user.type(
        first.getByRole("textbox", { name: "Message" }),
        question,
      );
      await user.click(first.getByRole("button", { name: "Send message" }));
      await first.findByText(partial);
      // The refresh: the page goes away and comes back to the same conversation.
      cleanup();
      queryClient.clear();
      storedThread = [initial, userTurn, answer];
      const again = mounting(async () => stored(storedThread));
      await again.findByText(full);
      expect(again.getAllByText(full)).toHaveLength(1);
      expect(again.queryByText(partial, { exact: true })).toBeNull();
      cleanup();
      queryClient.clear();
      passed += 1;
    } catch (error) {
      failures.push(
        `round ${round}: ${error instanceof Error ? error.message : String(error)}`,
      );
      cleanup();
      queryClient.clear();
    }
  }
  expect({ passed, failures }).toEqual({ passed: 12, failures: [] });
}, 120_000);
