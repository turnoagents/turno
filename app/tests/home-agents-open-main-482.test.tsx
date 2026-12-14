import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HomeAgents } from "@/components/agents/home-agents";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ChannelSummary } from "@/lib/channels/queries";
import { channelKeys } from "@/lib/channels/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * #482, CEO 24/11: on Home, tapping one of "Your agents" opened the Bot's configuration instead of
 * the conversation it lives in. The card now follows the sidebar's rule through
 * `useOpenAgentMain`: an existing main goes straight there; without one, the first tap asks the
 * server for it (which creates it) and the next tap opens that same conversation.
 */

const AGENT: AgentProfile = {
  avatarSeed: "ada-bot",
  builtIn: false,
  canManage: true,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  hidden: false,
  id: "ada-bot",
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  mine: true,
  name: "Ada's Bot",
  pinned: false,
  roleDescription: "Helps with the day.",
  systemOwned: false,
  title: "Assistant",
  visibility: "private",
};

function channel(id: string, main: boolean): ChannelSummary {
  return {
    active: true,
    agentIds: [AGENT.id],
    createdAt: "2026-11-20T09:00:00.000Z",
    id,
    lastMessageAt: null,
    lastMessageAgentId: null,
    lastReadAt: null,
    lastMessage: null,
    mainAgentId: main ? AGENT.id : null,
    name: AGENT.name,
    pinned: false,
    summary: null,
    threadId: id,
  };
}

function list(mainId: string | null) {
  return {
    pageParams: [""],
    pages: [
      { channels: mainId ? [channel(mainId, true)] : [], nextCursor: null },
    ],
  };
}

const rootRoute = createRootRoute({ component: Outlet });
const homeRoute = createRoute({
  component: () => <HomeAgents agents={[AGENT]} />,
  getParentRoute: () => rootRoute,
  path: "/",
});
const channelRoute = createRoute({
  component: () => <p>Conversation</p>,
  getParentRoute: () => rootRoute,
  path: "/channel/$channelId",
});
const newRoute = createRoute({
  component: () => <p>New conversation</p>,
  getParentRoute: () => rootRoute,
  path: "/channel/new",
});
const routeTree = rootRoute.addChildren([homeRoute, channelRoute, newRoute]);

const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

type Served = { mainCalls: number; listCalls: number; made: string | null };

/** The server as this test needs it: its main endpoint makes the main once, then lists it. */
function serving(
  options: { mainId?: string; failMain?: boolean } = {},
): Served {
  const served: Served = {
    listCalls: 0,
    made: null,
    mainCalls: 0,
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = init?.method ?? "GET";
    if (method === "GET" && url.pathname === `/api/channels/${AGENT.id}/main`) {
      served.mainCalls += 1;
      if (options.failMain)
        return Response.json({ error: "The server is away." }, { status: 502 });
      served.made = "made-main";
      return Response.json({ channel: channel(served.made, true) });
    }
    if (method === "GET" && url.pathname === "/api/channels") {
      served.listCalls += 1;
      return Response.json({
        channels: [options.mainId ?? served.made]
          .filter((id): id is string => Boolean(id))
          .map((id) => channel(id, true)),
        nextCursor: null,
      });
    }
    return Response.json({ error: "Not here." }, { status: 404 });
  }) as typeof fetch;
  return served;
}

function draw(start = "/", mainId: string | null = null) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  client.setQueryData(channelKeys.list(), list(mainId));
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [start] }),
    routeTree,
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  return { client, router, user, view };
}

test("a Bot with a main conversation opens it directly, without asking the server", async () => {
  const served = serving();
  const app = draw("/", "main-1");
  const card = await app.view.findByRole("link", { name: /Ada's Bot/ });

  await app.user.click(card);

  await waitFor(() =>
    expect(app.router.state.location.pathname).toBe("/channel/main-1"),
  );
  expect(served.mainCalls).toBe(0);
});

test("without a main, the first tap makes it and opens it; the second opens the same one", async () => {
  const served = serving();
  const app = draw("/");
  const card = await app.view.findByRole("link", { name: /Ada's Bot/ });

  await app.user.click(card);

  await waitFor(() =>
    expect(app.router.state.location.pathname).toBe("/channel/made-main"),
  );
  expect(served.mainCalls).toBe(1);
  // The roster learned the conversation the server made, so the next tap needs no asking.
  await waitFor(() => {
    const pages = app.client.getQueryData(channelKeys.list()) as {
      pages: Array<{ channels: ChannelSummary[] }>;
    };
    expect(pages.pages[0]?.channels[0]?.id).toBe("made-main");
  });

  await app.router.navigate({ to: "/" });
  const again = await app.view.findByRole("link", { name: /Ada's Bot/ });
  await app.user.click(again);

  await waitFor(() =>
    expect(app.router.state.location.pathname).toBe("/channel/made-main"),
  );
  expect(served.mainCalls).toBe(1);
});

test("a click with a modifier keeps the link: it opens a new tab, not the current one", async () => {
  const served = serving();
  const app = draw("/");
  const card = await app.view.findByRole("link", { name: /Ada's Bot/ });

  fireEvent.click(card, { ctrlKey: true });

  expect(app.router.state.location.pathname).toBe("/");
  expect(served.mainCalls).toBe(0);
});

test("a failed ask is said under the card, and the card stays usable", async () => {
  serving({ failMain: true });
  const app = draw("/");
  const card = await app.view.findByRole("link", { name: /Ada's Bot/ });

  await app.user.click(card);

  expect(await app.view.findByRole("alert")).toHaveProperty(
    "textContent",
    "The server is away.",
  );
  expect(app.router.state.location.pathname).toBe("/");
  expect(card.getAttribute("aria-busy")).toBeNull();
});
