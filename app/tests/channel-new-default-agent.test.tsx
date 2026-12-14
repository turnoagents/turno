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
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";
import { settleReactWork } from "./settle-react-work";

/**
 * A NEW CONVERSATION OPENS WITH A BOT, NOT WITH A QUESTION.
 *
 * The To: field starts on the Bot from the most recent conversation, falls back to the roster's
 * default for somebody with no history, and can be changed before the first word. Sending then goes
 * to the Bot on screen — the point of having answered the question up front.
 */

const NativeResponse = globalThis.Response;
const GENERAL = "general-assistant";
const RESEARCH = "research-assistant";

function agent(id: string, name: string): AgentProfile {
  return {
    avatarSeed: id,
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
    name,
    roleDescription: "Role",
    systemOwned: false,
    title: "Title",
    visibility: "private",
    id,
  };
}

const GENERAL_BOT = agent(GENERAL, "General Assistant");
const RESEARCH_BOT = agent(RESEARCH, "Research Assistant");

const history = {
  id: "last-conversation",
  name: "Research Assistant",
  agentIds: [RESEARCH],
  threadId: "last-thread",
  active: true,
  lastMessageAt: "2026-11-12T09:00:00.000Z",
  summary: "Yesterday's research",
  lastMessage: null,
  lastMessageAgentId: RESEARCH,
  createdAt: "2026-11-11T09:00:00.000Z",
  pinned: false,
  lastReadAt: null,
};

let created: unknown[] = [];
let originalFetch: typeof fetch;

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

      if (url.pathname === "/api/agents" && method === "GET")
        return NativeResponse.json({ agents: [GENERAL_BOT, RESEARCH_BOT] });
      if (url.pathname === "/api/channels" && method === "GET")
        return NativeResponse.json({ channels: [history], nextCursor: null });
      if (url.pathname === "/api/channels" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        created.push(body);
        const agentId = String(body.agentIds?.[0]);
        return NativeResponse.json(
          {
            channel: {
              id: "started-channel",
              name: agentId === GENERAL ? GENERAL_BOT.name : RESEARCH_BOT.name,
              agentIds: [agentId],
              threadId: "started-thread",
              active: true,
              lastMessageAt: null,
            },
          },
          { status: 201 },
        );
      }
      if (url.pathname === "/api/route" && method === "POST")
        return NativeResponse.json({ agentId: GENERAL, reason: "chosen" });
      return NativeResponse.json({ error: "Not here." }, { status: 404 });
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
  created = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function Started() {
  return <p>Conversation started</p>;
}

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
const channelRoute = createRoute({
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
  component: Started,
});
const routeTree = rootRoute.addChildren([
  authedRoute.addChildren([
    appRoute.addChildren([testChannelNewRoute, channelRoute]),
  ]),
]);

function renderNewConversation() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), [GENERAL_BOT, RESEARCH_BOT]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/channel/new"] }),
  });
  return Object.assign(
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
    { router, queryClient },
  );
}

test("a new conversation opens with the last used agent, and sending goes to the agent on screen after switching", async () => {
  const view = renderNewConversation();
  const user = userEvent.setup({ document });

  // The Bot from the most recent conversation, in To:, with no question asked first.
  await view.findByRole("button", {
    hidden: true,
    name: "Remove Research Assistant",
  });
  await waitFor(() =>
    expect(view.router.state.location.search).toEqual({ agent: RESEARCH }),
  );
  const picker = view.getByRole("combobox", { hidden: true });
  expect(picker.getAttribute("aria-expanded")).toBe("false");

  // Changing the Bot before the first message is allowed: the choice is not a one-way default.
  // To: is a multi-select, so a different Bot replaces this one by removing it first.
  fireEvent.click(
    view.getByRole("button", {
      hidden: true,
      name: "Remove Research Assistant",
    }),
  );
  await waitFor(() => expect(view.router.state.location.search).toEqual({}));
  await user.type(view.getByRole("combobox", { hidden: true }), "General");
  fireEvent.click(
    await view.findByRole("option", {
      hidden: true,
      name: /General Assistant/,
    }),
  );
  await view.findByRole("button", {
    hidden: true,
    name: "Remove General Assistant",
  });
  await waitFor(() =>
    expect(view.router.state.location.search).toEqual({ agent: GENERAL }),
  );

  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  await user.click(editor);
  await user.keyboard("what changed in the latest release?");
  await user.keyboard("{Enter}");

  await waitFor(() => expect(created).toEqual([{ agentIds: [GENERAL] }]));
  expect(await view.findByText("Conversation started")).toBeTruthy();
  expect(view.queryByText("Choose an agent first.")).toBeNull();
});

test("a person with no history opens on the roster's default agent", async () => {
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/agents")
        return NativeResponse.json({ agents: [GENERAL_BOT, RESEARCH_BOT] });
      if (url === "/api/channels" && (init?.method ?? "GET") === "GET")
        return NativeResponse.json({ channels: [], nextCursor: null });
      return NativeResponse.json({ error: "Not here." }, { status: 404 });
    },
    { preconnect() {} },
  ) as typeof fetch;
  try {
    const view = renderNewConversation();
    await view.findByRole("button", {
      hidden: true,
      name: "Remove General Assistant",
    });
    await waitFor(() =>
      expect(view.router.state.location.search).toEqual({ agent: GENERAL }),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

/**
 * #133: the new conversation is a page with a title.
 *
 * The screen draws no visible heading on purpose — the To: field is what a sighted person reads —
 * but a page with no `h1` cannot be named or jumped to by a screen reader, which is the
 * `page-has-heading-one` failure axe reported 4 times (1440 and 390, light and dark). The heading is
 * present and not drawn, and says "New conversation" rather than a Bot's name: To: may still be
 * empty, or hold several Bots for a group.
 */
test("the new conversation carries a heading, present and not drawn", async () => {
  const view = renderNewConversation();
  // The roster this page reads is already answered by the file's own fetch.
  const heading = await view.findByRole("heading", { level: 1 });
  expect(heading.textContent).toBeTruthy();
  // Present for a screen reader, not drawn for the eye: the To: field is the visible title.
  expect(heading.className).toContain("sr-only");
});
