import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import type { ConversationModel, ModelCatalogue } from "@/lib/models/queries";
import { TurnoChatProvider } from "@/lib/turno-chat";
import { queryClient } from "@/query-client";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";
import { settleReactWork } from "./settle-react-work";

/**
 * A MODEL AND A THINKING EFFORT PICKED BEFORE A CONVERSATION EXISTS, SAVED BEFORE ITS FIRST RUN.
 *
 * On `/channel/new` there is no conversation to save a pick on, so the picker holds it until the
 * first message creates one, and the pick is saved before that message runs. Both halves have to
 * arrive: a model saved without its effort runs the first message at the wrong effort, and nobody
 * would see it.
 *
 * Everything below the HTTP boundary is real: the route, its composer and picker, the start
 * sequence, the hand-over to `ChannelChat` and the run request. Only `fetch` is a fixture, and its
 * model endpoints answer and refuse as `GET`/`PUT /api/channels/:id/model` and `GET /api/models` do.
 */

const NativeResponse = globalThis.Response;
const BOT = "terra-bot";

const botBase: AgentProfile = {
  avatarSeed: "seed",
  builtIn: true,
  canManage: true,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  mine: true,
  name: "Terra agent",
  roleDescription: "Answers on OpenBot's model.",
  systemOwned: false,
  title: "Analyst",
  visibility: "private",
  id: BOT,
  runsOnOpenBotModel: true,
};
let bot: AgentProfile = botBase;

const channel: AgentChannel = {
  id: "new-model-channel",
  name: "Terra agent",
  agentIds: [BOT],
  threadId: "new-model-thread",
  active: true,
  lastMessageAt: "2026-11-05T00:00:00.000Z",
};

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-5.5",
  choosable: true,
  usable: true,
  accounts: [
    {
      id: "acc-opencode",
      label: "OpenCode Go",
      via: "subscription",
      provider: "opencode-go",
      modelsListed: true,
    },
    {
      id: "acc-cc",
      label: "CommandCode",
      via: "key",
      provider: "commandcode",
      modelsListed: true,
    },
    {
      id: "acc-plan",
      label: "Claude plan",
      via: "subscription",
      provider: "claude-code",
      modelsListed: true,
    },
  ],
  models: [
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    },
    {
      id: "gpt-5.5",
      label: "GPT-5.5",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
    {
      id: "deepseek-v4.1-flash",
      label: "DeepSeek V4.1 Flash",
      vendor: "deepseek",
      provider: "opencode-go",
      account: {
        id: "acc-opencode",
        label: "OpenCode Go",
        via: "subscription",
      },
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "high",
    },
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      vendor: "anthropic",
      provider: "claude-code",
      account: {
        id: "acc-plan",
        label: "Claude plan",
        via: "subscription",
      },
    },
  ],
};

/**
 * The catalogue the app reads in one test. The header test needs two accounts listing the same
 * model, which is how the Sentinel saw the wrong one named (#544 r3); the rest uses the one above.
 */
let catalogueNow: ModelCatalogue = catalogue;

/** Every model-related request and run, in the order they left the browser. */
let trail: string[] = [];
let saved: ConversationModel = { model: null, effort: null };
let originalFetch: typeof fetch;

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeAll(() => {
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
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (url.pathname === "/api/channels" && method === "POST") {
        trail.push("create");
        return NativeResponse.json({ channel }, { status: 201 });
      }
      if (url.pathname === "/api/models")
        return NativeResponse.json(catalogueNow);
      if (url.pathname === `/api/channels/${channel.id}/model`) {
        if (method === "PUT") {
          const pick = JSON.parse(String(init?.body)) as ConversationModel;
          trail.push(
            `save ${pick.model} ${pick.effort} ${pick.accountId ?? "none"}`,
          );
          const runs = catalogue.models.find(
            (option) => option.id === (pick.model ?? catalogue.default),
          );
          if (!runs)
            return NativeResponse.json(
              { error: "That model isn't available. Pick another one." },
              { status: 400 },
            );
          if (pick.effort !== null && !runs.efforts?.includes(pick.effort))
            return NativeResponse.json(
              { error: `${runs.label} doesn't take that thinking effort.` },
              { status: 400 },
            );
          saved = pick;
        }
        return NativeResponse.json(saved);
      }
      if (url.pathname === "/api/route")
        return NativeResponse.json({ agentId: BOT, reason: "chosen" });
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: [bot] });
      if (url.pathname === `/api/agents/${BOT}`)
        return NativeResponse.json({ agent: bot });
      if (url.pathname === `/api/plugins/for/${BOT}`)
        return NativeResponse.json({ tools: [], skills: [] });
      if (url.pathname === `/api/components/for-agent/${BOT}`)
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return sse([
          { type: "RUN_STARTED", threadId: channel.threadId, runId: "join" },
          { type: "MESSAGES_SNAPSHOT", messages: [] },
          { type: "RUN_FINISHED", threadId: channel.threadId, runId: "join" },
        ]);
      if (url.pathname.endsWith("/run")) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        const body = RunAgentInputSchema.parse(await request.json());
        trail.push("run");
        return sse([
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
          { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
        ]);
      }
      if (/\/api\/channels\/[^/]+(\/(activity|busy|read))?$/.test(url.pathname))
        return method === "GET"
          ? NativeResponse.json({ channel })
          : new NativeResponse(null, { status: 204 });
      if (/\/threads\/[^/]+(\/messages)?$/.test(url.pathname))
        return NativeResponse.json({ messages: [] });
      throw new Error(`Unexpected fixture request: ${method} ${url.pathname}`);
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
  trail = [];
  saved = { model: null, effort: null };
  bot = botBase;
  catalogueNow = catalogue;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const rootRoute = createRootRoute({ component: Outlet });
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: Outlet,
});
type TestFileRouteWiring = Parameters<typeof ChannelNewRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
};
const testChannelNewRoute = ChannelNewRoute.update({
  id: "/channel/new",
  path: "/channel/new",
  getParentRoute: () => appRoute,
} as TestFileRouteWiring);

/** The channel screen, as far as sending goes: the channel record and `ChannelChat` on it. */
function ChannelScreen() {
  const { channelId } = channelRoute.useParams();
  const { data } = useQuery(channelQueryOptions(channelId));
  return data ? <ChannelChat channel={data} runtimeAgentId={BOT} /> : null;
}
const channelRoute = createRoute({
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
  component: ChannelScreen,
});
const routeTree = rootRoute.addChildren([
  authedRoute.addChildren([
    appRoute.addChildren([testChannelNewRoute, channelRoute]),
  ]),
]);

function renderNew() {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({
      initialEntries: [`/channel/new?agent=${BOT}`],
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <TurnoChatProvider runtimeUrl="http://localhost/api/runtime">
        <RouterProvider router={router} />
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
}

test("a model and effort picked before the first message are both saved before it runs", async () => {
  queryClient.setQueryData(agentKeys.list(false), [bot]);
  const view = renderNew();
  const user = userEvent.setup({ document });

  // OpenBot's own model, at its own default effort, until the person picks.
  await user.click(
    await view.findByRole("combobox", {
      name: "Model: GPT-5.5, thinking: Medium",
    }),
  );
  await user.click(
    within(await view.findByRole("dialog")).getByRole("option", {
      name: "GPT-6.1 Terra",
    }),
  );
  // The popup stays open on the model's efforts, so the effort is picked in the same go.
  expect(
    await view.findByRole("combobox", {
      name: "Model: GPT-6.1 Terra, thinking: Medium",
    }),
  ).toBeTruthy();
  await user.click(
    within(await view.findByRole("dialog")).getByRole("option", {
      name: "Extra high",
    }),
  );
  expect(
    await view.findByRole("combobox", {
      name: "Model: GPT-6.1 Terra, thinking: Extra high",
    }),
  ).toBeTruthy();
  // Nothing is saved while the conversation does not exist.
  expect(trail).toEqual([]);

  const editor = await view.findByRole("textbox", { name: "Message" });
  await user.click(editor);
  await user.keyboard("Summarise the quarter.{Enter}");

  await waitFor(() => expect(trail).toContain("run"), { timeout: 5000 });
  expect(trail.slice(0, 3)).toEqual([
    "create",
    "save gpt-6.1-terra xhigh none",
    "run",
  ]);
  expect(saved).toEqual({ model: "gpt-6.1-terra", effort: "xhigh" });
});

test("a new conversation starts on the agent's saved model and account (#544)", async () => {
  bot = {
    ...botBase,
    model: {
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      accountId: "acc-opencode",
      effort: "medium",
    },
  };
  queryClient.setQueryData(agentKeys.list(false), [bot]);
  const view = renderNew();
  const user = userEvent.setup({ document });

  // The agent's own pick, not the catalogue's GPT-5.5 default.
  expect(
    await view.findByRole("combobox", {
      name: "Model: DeepSeek V4.1 Flash, thinking: Medium",
    }),
  ).toBeTruthy();
  expect(bot.model?.accountId).toBe("acc-opencode");
  expect(trail).toEqual([]);

  const editor = await view.findByRole("textbox", { name: "Message" });
  await user.click(editor);
  await user.keyboard("Resuma o trimestre.{Enter}");
  await waitFor(() => expect(trail).toContain("run"), { timeout: 5000 });
  expect(trail.slice(0, 3)).toEqual([
    "create",
    "save deepseek-v4.1-flash medium acc-opencode",
    "run",
  ]);
  expect(saved).toEqual({
    model: "deepseek-v4.1-flash",
    effort: "medium",
    accountId: "acc-opencode",
  });
});

test("an agent on a Claude plan shows its model and saves no conversation pick", async () => {
  /*
   * The plan runs the whole agent (#370), and `/api/channels/:id/model` refuses a plan pick. The
   * new conversation must show it and let the agent answer on it; it must not try to save it on the
   * conversation, which would discard the first message.
   */
  bot = {
    ...botBase,
    model: {
      provider: "claude-code",
      model: "claude-opus-5-5",
      accountId: "acc-plan",
      effort: null,
    },
  };
  queryClient.setQueryData(agentKeys.list(false), [bot]);
  const view = renderNew();
  const user = userEvent.setup({ document });

  expect(
    await view.findByRole("combobox", { name: "Model: Claude Opus 5.5" }),
  ).toBeTruthy();
  expect(trail).toEqual([]);
  const editor = await view.findByRole("textbox", { name: "Message" });
  await user.click(editor);
  await user.keyboard("Planeje a semana.{Enter}");
  await waitFor(() => expect(trail).toContain("run"), { timeout: 5000 });
  expect(trail.slice(0, 2)).toEqual(["create", "run"]);
  expect(saved).toEqual({ model: null, effort: null });
});

function renderChannel() {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({
      initialEntries: [`/channel/${channel.id}`],
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <TurnoChatProvider runtimeUrl="http://localhost/api/runtime">
        <RouterProvider router={router} />
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
}

test("the direct conversation header names the account the run uses (#544 r3)", async () => {
  /*
   * THE SENTINEL'S CASE (reteste da beta.12): the agent's model lived on the second account, the
   * conversation had no pick of its own, and the run spent the second account — while the header
   * named the first, which is the catalogue default's. The server's order is conversation, agent,
   * default (`channels/model-choice.ts`); the header reads that same order now.
   */
  const astra = (
    accountId: string,
    label: string,
  ): ModelCatalogue["models"][number] => ({
    id: "gpt-6-astra",
    label: "GPT-6 Astra",
    vendor: "openai",
    provider: "openai",
    account: { id: accountId, label, via: "key" },
    efforts: ["low", "high"],
    defaultEffort: "high",
  });
  catalogueNow = {
    provider: "openai",
    source: "gateway",
    exposure: "all",
    default: "gpt-6-astra",
    choosable: true,
    usable: true,
    accountBacked: true,
    accounts: [
      {
        id: "acc-recusa",
        label: "Stub Recusa",
        via: "key",
        provider: "openai",
        modelsListed: true,
      },
      {
        id: "acc-reserva",
        label: "Stub Reserva",
        via: "key",
        provider: "openai",
        modelsListed: true,
      },
    ],
    models: [
      astra("acc-recusa", "Stub Recusa"),
      astra("acc-reserva", "Stub Reserva"),
    ],
  };
  bot = {
    ...botBase,
    model: {
      provider: "openai",
      model: "gpt-6-astra",
      accountId: "acc-reserva",
      effort: "high",
    },
  };
  queryClient.setQueryData(agentKeys.list(false), [bot]);
  saved = { model: null, effort: null };
  const view = renderChannel();

  const chip = await waitFor(() => {
    const button = view.getByRole("button", { name: "AI model: GPT-6 Astra" });
    expect(button.textContent).toContain("Stub Reserva");
    return button;
  });
  /*
   * The conversation's model answer lands after the catalogue's. An empty pick means "nobody
   * picked", and the chip must stay on the agent's account once that answer arrives, not fall back
   * to the default's first account.
   */
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(chip.textContent).toContain("Stub Reserva");
  expect(chip.textContent).not.toContain("Stub Recusa");
});
