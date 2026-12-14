// Ported from CopilotKit/OpenBot, #2668 (MIT).
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { BotRoster } from "@/components/bots/bot-roster";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";
import { settleReactWork } from "./settle-react-work";

const PRODUCT = appConfig.brand.productName;

/**
 * The Bots roster: one list of every Bot a person can reach, replacing the Bots, Agents and Team
 * Bots screens. The harness is this repository's: `GlobalRegistrator` around the file, `cleanup`
 * after each test, a `QueryClient` per test with `retry: false`, and `fetch` stubbed per test.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function bot(overrides: Partial<AgentProfile> & { id: string }): AgentProfile {
  return {
    name: overrides.id,
    title: "Title",
    roleDescription: "Role",
    avatarSeed: "seed",
    visibility: "private",
    endpoint: null,
    builtIn: true,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: true,
    mine: true,
    ...overrides,
  };
}

/**
 * Serves the visible roster, the hidden roster, and an empty attention list, with nothing found by
 * check-ins and no tasks.
 */
function serving(
  visible: AgentProfile[],
  hidden: AgentProfile[],
  attention: Record<string, unknown>[] = [],
) {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/bots/attention"))
      return Response.json({ bots: attention, lastPingId: null });
    if (url === "/api/proactive/suggestions")
      return Response.json({ suggestions: [] });
    if (url === "/api/tasks") return Response.json({ tasks: [] });
    if (url.startsWith("/api/channels"))
      return Response.json({ channels: [], nextCursor: null });
    return Response.json({
      agents: url.includes("hidden=true") ? hidden : visible,
    });
  }) as unknown as typeof fetch;
}

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

function draw() {
  const rootRoute = createRootRoute();
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: BotRoster,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId",
      component: () => null,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("sections read Pinned, Yours, Shared with you, and each agent appears once", async () => {
  serving(
    [
      bot({ id: "favourite", name: "Favourite", pinned: true }),
      bot({ id: "mine", name: "Mine" }),
      bot({ id: "theirs", name: "Theirs", mine: false, canManage: false }),
    ],
    [],
  );
  const view = draw();
  expect(await view.findByText("Theirs")).toBeTruthy();
  const headings = [...view.container.querySelectorAll("h2")].map(
    (heading) => heading.textContent,
  );
  expect(headings).toEqual(["Pinned", "Yours", "Shared with you"]);
  expect(view.getAllByText("Favourite")).toHaveLength(1);
});

test("a row opens the agent's own page", async () => {
  serving([bot({ id: "mine", name: "Mine" })], []);
  const view = draw();
  const row = (await view.findByText("Mine")).closest("a");
  expect(row?.getAttribute("href")).toBe("/bots/mine");
});

test("with every agent of yours pinned, Yours says so instead of claiming none", async () => {
  serving([bot({ id: "favourite", name: "Favourite", pinned: true })], []);
  const view = draw();
  expect(
    await view.findByText("Your agents are all pinned above."),
  ).toBeTruthy();
  expect(
    view.queryByText(
      "You don't have any agents yet. Create one with New agent.",
    ),
  ).toBeNull();
});

test("a hidden agent is under Hidden, folded until asked for, and its row opens its page", async () => {
  serving(
    [bot({ id: "mine", name: "Mine" })],
    [bot({ id: "tucked", name: "Tucked", hidden: true })],
  );
  const view = draw();
  expect(await view.findByText("Hidden")).toBeTruthy();
  expect(view.queryByText("Tucked")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Show" }));
  const row = view.getByText("Tucked").closest("a");
  expect(row?.getAttribute("href")).toBe("/bots/tucked");
});

test("with nothing hidden there is no Hidden section", async () => {
  serving([bot({ id: "mine", name: "Mine" })], []);
  const view = draw();
  expect(await view.findByText("Mine")).toBeTruthy();
  await waitFor(() =>
    expect(queryClient.getQueryState(agentKeys.list(true))?.status).toBe(
      "success",
    ),
  );
  expect(view.queryByText("Hidden")).toBeNull();
});

test("a roster that never loaded says so, not that you have no agents", async () => {
  global.fetch = (async () =>
    new Response(null, { status: 500 })) as unknown as typeof fetch;
  const view = draw();
  expect(await view.findByRole("alert")).toBeTruthy();
  expect(
    view.queryByText(
      "You don't have any agents yet. Create one with New agent.",
    ),
  ).toBeNull();
});

test("a failed refetch keeps the roster it already had, not the error", async () => {
  // A roster read long enough ago that the page reads it again as it opens.
  queryClient.setQueryData(
    agentKeys.list(false),
    [bot({ id: "mine", name: "Mine" })],
    { updatedAt: 0 },
  );
  global.fetch = (async () =>
    new Response(null, { status: 500 })) as unknown as typeof fetch;
  const view = draw();
  await waitFor(() =>
    expect(queryClient.getQueryState(agentKeys.list(false))?.status).toBe(
      "error",
    ),
  );
  expect(view.getByText("Mine")).toBeTruthy();
  expect(
    view.queryByText("Couldn't load your agents. Reload the page."),
  ).toBeNull();
});

test("an agent with something waiting stays in its own section, with its count", async () => {
  serving(
    [
      bot({ id: "mine", name: "Mine" }),
      bot({ id: "waiting", name: "Waiting", mine: false }),
    ],
    [],
    [
      {
        agentId: "waiting",
        name: "Waiting",
        questions: 1,
        approvals: 1,
        handoffs: 0,
        unread: 0,
        paused: false,
        notify: "all",
        items: 0,
        tasks: { needsInput: 0, ready: 0, failed: 0 },
      },
    ],
  );
  const view = draw();
  expect(await view.findByText("2")).toBeTruthy();
  const headings = [...view.container.querySelectorAll("h2")].map(
    (heading) => heading.textContent,
  );
  // What it waits on is on the Needs you board, by name; the Bot itself stays where it is.
  expect(headings).toEqual(["Yours", "Shared with you"]);
  expect(view.getAllByText("Waiting")).toHaveLength(1);
});

test("an agent's check-in items are counted in the words the badge and Needs you use", async () => {
  serving(
    [bot({ id: "scout", name: "Scout", mine: false })],
    [],
    [
      {
        agentId: "scout",
        name: "Scout",
        questions: 0,
        approvals: 0,
        handoffs: 0,
        unread: 0,
        paused: false,
        notify: "all",
        items: 2,
        tasks: { needsInput: 0, ready: 0, failed: 0 },
      },
    ],
  );
  const view = draw();
  expect(await view.findByText("2 things need you")).toBeTruthy();
  expect(view.container.textContent).not.toContain("suggestion");
});

test(`personal edition labels starter agents as included with ${PRODUCT}`, async () => {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "personal",
  });
  serving(
    [bot({ id: "starter", name: "Starter", mine: false, systemOwned: true })],
    [],
  );
  const view = draw();
  await view.findByText("Starter");
  expect(
    view.getByRole("heading", { name: `Included with ${PRODUCT}` }),
  ).toBeTruthy();
  expect(view.queryByText("Shared with you")).toBeNull();
});

test("an agent waiting on the person says so in its row, for screen readers", async () => {
  serving(
    [bot({ id: "ana", name: "Ana" })],
    [],
    [
      {
        agentId: "ana",
        name: "Ana",
        questions: 1,
        approvals: 0,
        handoffs: 0,
        unread: 0,
        paused: false,
        notify: "all",
        items: 0,
        tasks: { needsInput: 0, ready: 0, failed: 0 },
      },
    ],
  );
  const view = draw();
  const link = await view.findByRole("link", {
    name: /Ana.*waiting for you/,
  });
  expect(link).toBeTruthy();
});

/*
 * One anatomy for an agent's row, in two densities (#186, piece 1). On a page it is the 64px card
 * with a 36px avatar, a name over its subtitle and the chevron at the right; the sidebar's own
 * 44px list row is in `agent-row-density.test.tsx`.
 */
test("a roster row is the 64px card: 36px avatar, name over subtitle, chevron at the end", async () => {
  serving([bot({ id: "mine", name: "Mine", title: "Does the books" })], []);
  const view = draw();
  const row = (await view.findByText("Mine")).closest("[data-slot=item]");
  expect(row?.getAttribute("class")).toContain("min-h-16");
  const avatar = row?.querySelector("[data-slot=item-media] svg");
  expect(avatar?.getAttribute("width")).toBe("36");
  expect(row?.querySelector("[data-slot=item-description]")?.textContent).toBe(
    "Does the books",
  );
  expect(row?.querySelector("[data-slot=item-actions] svg")).toBeTruthy();
});

/*
 * One signal per row (#186, piece 3): when the amber count says something waits on the person, the
 * face does not also wear the waiting bubble, whose ring pulsed out of the avatar against the name.
 */
test("a row with something waiting shows the amber count and a face that is not waiting", async () => {
  serving(
    [bot({ id: "mine", name: "Mine" })],
    [],
    [
      {
        agentId: "mine",
        name: "Mine",
        questions: 0,
        approvals: 2,
        handoffs: 0,
        unread: 0,
        paused: false,
        notify: "all",
        items: 0,
        tasks: { needsInput: 0, ready: 0, failed: 0 },
        waitingIn: null,
      },
    ],
  );
  const view = draw();
  const row = (await view.findByText("Mine")).closest("[data-slot=item]");
  await waitFor(() =>
    expect(
      row?.querySelector("[data-slot=item-actions] .tabular-nums"),
    ).toBeTruthy(),
  );
  expect(
    row?.querySelector("[data-slot=item-actions] .tabular-nums")?.textContent,
  ).toBe("2");
  expect(
    row
      ?.querySelector("[data-slot=item-media] svg")
      ?.getAttribute("data-state"),
  ).not.toBe("waiting");
  expect(row?.querySelector(".sr-only")?.textContent).toBeTruthy();
});

test("a row's second line keeps a hyphenated word whole, and the saved title is shown as it is (#293)", async () => {
  const title = "Cuida de propostas, follow-ups e e-mails comerciais";
  serving([bot({ id: "mine", name: "Mine", title })], []);
  const view = draw();
  const line = (await view.findByText(/Cuida de propostas/)).closest(
    "[data-slot=item-description]",
  );
  expect(line?.textContent).toBe(title);
  expect(
    [...(line?.querySelectorAll("span.whitespace-nowrap") ?? [])].map(
      (el) => el.textContent,
    ),
  ).toEqual(["follow-ups", "e-mails"]);
});
