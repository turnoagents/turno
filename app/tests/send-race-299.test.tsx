import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import i18n from "@/i18n";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { TurnoChatProvider, useTurnoChat } from "@/lib/turno-chat";
import { queryClient } from "@/query-client";

type ChannelCache = InfiniteData<ChannelPage>;
type Frame = [string | null, string | null, string, string, unknown];
const NativeResponse = globalThis.Response;
const NativeWebSocket = globalThis.WebSocket;

const channel: AgentChannel = {
  id: "send-race-299-channel",
  name: "Send race 299",
  agentIds: ["race-bot"],
  threadId: "send-race-299-thread",
  active: true,
  lastMessageAt: "2026-12-06T00:00:01.000Z",
};
const TOPIC = `thread:${channel.threadId}`;

const PRIOR_USER_TEXT = "Oi";
const PRIOR_BOT_TEXT = "Tudo certo por aqui.";
const NEW_USER_TEXT = "Logo depois da resposta";
const NEW_BOT_TEXT = "Recebi sua mensagem.";

const priorStored = [
  { id: "msg-u1", role: "user", content: PRIOR_USER_TEXT },
  { id: "msg-a1", role: "assistant", content: PRIOR_BOT_TEXT },
];

type Script = (
  send: (event: string, payload: unknown) => void,
  join: number,
) => Promise<void>;

let originalFetch: typeof fetch;
let gateway: ReturnType<typeof Bun.serve>;
let script: Script = async () => {};
let joins = 0;
let runCalls: Array<{
  messages: Array<{ id?: string; role?: string; content?: unknown }>;
}> = [];
let core: ReturnType<typeof useTurnoChat>["copilotkit"] | undefined;

function CoreProbe() {
  core = useTurnoChat().copilotkit;
  return null;
}

function sending(
  send: (event: string, payload: unknown) => void,
  events: unknown[],
  from = 0,
) {
  for (const [index, event] of events.entries()) {
    send("ag_ui_event", {
      ...(event as Record<string, unknown>),
      metadata: { cpki_event_id: `event-${from + index}` },
    });
  }
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  i18n.changeLanguage("en");
  globalThis.WebSocket = NativeWebSocket;
  gateway = Bun.serve({
    port: 0,
    fetch(request, server) {
      if (server.upgrade(request, { data: undefined })) return undefined;
      return new NativeResponse("Not found", { status: 404 });
    },
    websocket: {
      message(ws, raw) {
        const [joinRef, ref, topic, event] = JSON.parse(String(raw)) as Frame;
        if (topic === "phoenix" && event === "heartbeat") {
          ws.send(
            JSON.stringify([
              null,
              ref,
              "phoenix",
              "phx_reply",
              { status: "ok", response: {} },
            ]),
          );
          return;
        }
        if (topic === TOPIC && event === "phx_join") {
          ws.send(
            JSON.stringify([
              joinRef,
              ref,
              topic,
              "phx_reply",
              { status: "ok", response: {} },
            ]),
          );
          const join = ++joins;
          const send = (name: string, payload: unknown) => {
            if (ws.readyState === 1) {
              ws.send(JSON.stringify([joinRef, null, topic, name, payload]));
            }
          };
          void script(send, join);
          return;
        }
        if (topic === TOPIC && event === "phx_leave") {
          ws.send(
            JSON.stringify([
              joinRef,
              ref,
              topic,
              "phx_reply",
              { status: "ok", response: {} },
            ]),
          );
        }
      },
    },
  });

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
      if (url.pathname === "/api/plugins/for/race-bot")
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === "/api/agents/race-bot")
        return NativeResponse.json({
          agent: { id: "race-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === "/api/components/for-agent/race-bot")
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname === "/api/approvals")
        return NativeResponse.json({
          enabled: true,
          requests: [],
          rules: [],
          teamRules: [],
          questions: [],
        });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { "race-bot": { description: "Fixture", capabilities: {} } },
          mode: "intelligence",
          intelligence: { wsUrl: `ws://127.0.0.1:${gateway.port}/client` },
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/agent/race-bot/connect"))
        return NativeResponse.json({
          threadId: channel.threadId,
          runId: null,
          joinToken: "join-token",
          realtime: {
            clientUrl: `ws://127.0.0.1:${gateway.port}/client`,
            topic: TOPIC,
          },
        });
      if (url.pathname.endsWith("/agent/race-bot/run")) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        runCalls.push({
          messages: Array.isArray(body.messages) ? body.messages : [],
        });
        const runId = `run-${runCalls.length}`;
        return NativeResponse.json({
          threadId: channel.threadId,
          runId,
          joinToken: "run-token",
          realtime: {
            clientUrl: `ws://127.0.0.1:${gateway.port}/client`,
            topic: TOPIC,
          },
        });
      }
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname)) {
        return NativeResponse.json({ messages: priorStored });
      }
      if (url.pathname === `/api/channels/${channel.id}`)
        return NativeResponse.json({ channel });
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
  queryClient.clear();
  joins = 0;
  runCalls = [];
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
  gateway.stop(true);
});

function seedRoster() {
  const summary: ChannelSummary = {
    ...channel,
    summary: null,
    lastMessage: PRIOR_BOT_TEXT,
    lastMessageAgentId: "race-bot",
    lastMessageAt: "2026-12-06T00:00:01.000Z",
    createdAt: "2026-12-06T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
  };
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [{ channels: [summary], nextCursor: null }],
    pageParams: [null],
  });
}

function opened() {
  return render(
    <QueryClientProvider client={queryClient}>
      <TurnoChatProvider
        runtimeUrl="http://localhost/api/runtime"
        showDevConsole={false}
      >
        <CoreProbe />
        <ChannelChat channel={channel} runtimeAgentId="race-bot" />
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
}

test("a message sent while a re-join connect is in flight waits for the join and is not erased (#299)", async () => {
  let releaseSecondJoin: () => void = () => {};
  let secondJoinStartedResolve: () => void = () => {};
  const secondJoinStarted = new Promise<void>((resolve) => {
    secondJoinStartedResolve = resolve;
  });

  script = async (send, join) => {
    if (join === 1) {
      sending(send, [{ type: "MESSAGES_SNAPSHOT", messages: priorStored }]);
      send("replay_complete", { latestEventId: "event-0" });
      send("stream_idle", { latestEventId: "event-0" });
      return;
    }
    if (join === 2) {
      secondJoinStartedResolve();
      await new Promise<void>((resolve) => {
        releaseSecondJoin = resolve;
      });
      sending(send, [{ type: "MESSAGES_SNAPSHOT", messages: priorStored }], 10);
      send("replay_complete", { latestEventId: "event-10" });
      send("stream_idle", { latestEventId: "event-10" });
      return;
    }
    sending(
      send,
      [
        { type: "RUN_STARTED", threadId: channel.threadId, runId: "run-1" },
        { type: "TEXT_MESSAGE_START", messageId: "msg-a2", role: "assistant" },
        {
          type: "TEXT_MESSAGE_CONTENT",
          messageId: "msg-a2",
          delta: NEW_BOT_TEXT,
        },
        { type: "TEXT_MESSAGE_END", messageId: "msg-a2" },
        { type: "RUN_FINISHED", threadId: channel.threadId, runId: "run-1" },
      ],
      20,
    );
    send("stream_idle", { latestEventId: "event-24" });
  };

  seedRoster();
  const view = opened();
  await view.findByText(PRIOR_BOT_TEXT, undefined, { timeout: 5000 });
  await waitFor(() => expect(joins).toBe(1), { timeout: 5000 });

  const bc = new BroadcastChannel("openbot-stream-lease");
  bc.postMessage({
    kind: "claim",
    entry: {
      id: "other-tab:1",
      pageId: "other-tab",
      standing: "active",
      seq: 999,
      at: Date.now(),
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  bc.close();

  await secondJoinStarted;
  expect(joins).toBe(2);

  const box = await view.findByRole("textbox", { name: "Message" });
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(box, NEW_USER_TEXT);
  await user.click(view.getByRole("button", { name: "Send message" }));

  await new Promise((resolve) => setTimeout(resolve, 150));
  const runFiredDuringJoin = runCalls.length;

  await act(async () => {
    releaseSecondJoin();
  });

  await waitFor(() => expect(runCalls.length).toBe(1), { timeout: 5000 });
  expect(runFiredDuringJoin).toBe(0);
  const sentTexts = runCalls[0]?.messages
    .filter((m) => m.role === "user")
    .map((m) => String(m.content));
  expect(sentTexts).toContain(NEW_USER_TEXT);
  expect(
    await view.findByText(NEW_USER_TEXT, undefined, { timeout: 5000 }),
  ).toBeTruthy();
  expect(
    await view.findByText(NEW_BOT_TEXT, undefined, { timeout: 5000 }),
  ).toBeTruthy();
  const agentMsgs = core?.getAgent(`channel:${channel.id}`)?.messages ?? [];
  expect(
    agentMsgs.filter(
      (m) => m.role === "user" && String(m.content) === NEW_USER_TEXT,
    ),
  ).toHaveLength(1);
}, 15_000);
