import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { deploymentKeys } from "@/lib/deployment/queries";
import { Route as BotAccessRoute } from "@/routes/_authed/_app/bots.$agentId.access";
import { Route as BotMemoryRoute } from "@/routes/_authed/_app/bots.$agentId.memory";
import { Route as BotsRoute } from "@/routes/_authed/_app/bots.index";
import { Route as CapabilitiesMemoryRoute } from "@/routes/_authed/_app/capabilities.memory";
import { Route as KnowledgeMemoryRoute } from "@/routes/_authed/_app/knowledge.memory";
import { Route as LegacyMemoryRoute } from "@/routes/_authed/_app/memory";
import { Route as SettingsMemoryRoute } from "@/routes/_authed/settings/memory";
import { settleReactWork } from "./settle-react-work";

/*
 * The personal edition offers memory too (#547): it keeps it in OpenBot's own tables, with no
 * Intelligence store. So every memory address opens its page there, the agents page lists Memory,
 * and check-ins live on the Bot's Memory page as they do in the team edition.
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

type Edition = "team" | "personal";

function clientFor(edition: Edition) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: edition === "personal",
    edition,
  });
  return client;
}

/** Everything else answers as a server with nothing in it would. */
function servingNothing() {
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/proactive/settings")
        return Response.json({ settings: [], allowed: true });
      if (path === "/api/agents/expenses")
        return Response.json({
          agent: { id: "expenses", name: "Expenses", mine: true },
        });
      return Response.json({ error: "Not part of this test" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

describe("a memory address", () => {
  /**
   * The memory routes' own guards, in a router at the paths they have in the app. Each page is a
   * stand-in that names itself, so where the router lands is what the test reads.
   */
  async function land(edition: Edition, at: string) {
    const client = clientFor(edition);
    const root = createRootRouteWithContext<{ queryClient: QueryClient }>()({
      component: Outlet,
    });
    const page = (
      path: string,
      name: string,
      real?: { options: { beforeLoad?: unknown } },
    ): AnyRoute =>
      createRoute({
        getParentRoute: () => root,
        path,
        // The real route's guard, unchanged.
        beforeLoad: real?.options.beforeLoad as never,
        component: () => <p>{name}</p>,
      }) as unknown as AnyRoute;
    const router = createRouter({
      context: { queryClient: client },
      history: createMemoryHistory({ initialEntries: [at] }),
      routeTree: root.addChildren([
        page("/bots", "Agents"),
        page("/bots/$agentId/access", "What it can do"),
        page("/bots/$agentId/memory", "Agent memory", BotMemoryRoute),
        page(
          "/capabilities/memory",
          "Old capabilities memory",
          CapabilitiesMemoryRoute,
        ),
        page("/knowledge/memory", "Memory", KnowledgeMemoryRoute),
        page("/knowledge/documents", "Documents"),
        page("/memory", "Old memory", LegacyMemoryRoute),
        page("/settings/memory", "Old settings memory", SettingsMemoryRoute),
      ]),
    });
    const view = render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    await router.load();
    return { view, path: () => router.state.location.pathname };
  }

  test("opens memory in the personal edition", async () => {
    for (const at of ["/capabilities/memory", "/memory", "/knowledge/memory"]) {
      const { view, path } = await land("personal", at);
      await waitFor(() => expect(path()).toBe("/knowledge/memory"));
      expect(await view.findByText("Memory")).toBeTruthy();
      cleanup();
    }
    const { view, path } = await land("personal", "/bots/expenses/memory");
    expect(await view.findByText("Agent memory")).toBeTruthy();
    expect(path()).toBe("/bots/expenses/memory");
  });

  test("does the same in the team edition", async () => {
    for (const at of ["/capabilities/memory", "/memory", "/knowledge/memory"]) {
      const { view, path } = await land("team", at);
      await waitFor(() => expect(path()).toBe("/knowledge/memory"));
      expect(await view.findByText("Memory")).toBeTruthy();
      cleanup();
    }
    const { view, path } = await land("team", "/bots/expenses/memory");
    expect(await view.findByText("Agent memory")).toBeTruthy();
    expect(path()).toBe("/bots/expenses/memory");
  });
});

/** A real page component, in a router whose every address is a page. */
function drawPage(edition: Edition, Page: ComponentType, at: string) {
  const client = clientFor(edition);
  const root = createRootRouteWithContext<{ queryClient: QueryClient }>()({
    component: Outlet,
  });
  const router = createRouter({
    context: { queryClient: client },
    history: createMemoryHistory({ initialEntries: [at] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "$",
        component: () => <Page />,
      }),
    ]),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

describe("the agents page", () => {
  test("has Skills and Memory under What your agents know in the personal edition", async () => {
    servingNothing();
    // The page reads its search and navigates through its own route, mounted here at `$`.
    const search = spyOn(BotsRoute, "useSearch").mockImplementation(
      (() => ({})) as never,
    );
    try {
      const view = drawPage(
        "personal",
        BotsRoute.options.component as ComponentType,
        "/bots",
      );
      expect(await view.findByText("What your agents know")).toBeTruthy();
      expect(view.getByText("Skills").closest("a")?.getAttribute("href")).toBe(
        "/skills",
      );
      expect(view.getByText("Memory").closest("a")?.getAttribute("href")).toBe(
        "/knowledge/memory",
      );
    } finally {
      search.mockRestore();
    }
  });
});

describe("an agent's What it can do page", () => {
  test("leaves check-ins on its Memory page in the personal edition", async () => {
    servingNothing();
    const params = spyOn(BotAccessRoute, "useParams").mockImplementation(
      (() => ({ agentId: "expenses" })) as never,
    );
    try {
      const view = drawPage(
        "personal",
        BotAccessRoute.options.component as ComponentType,
        "/bots/expenses/access",
      );
      expect(
        await view.findByRole("heading", { name: "What it can do" }),
      ).toBeTruthy();
      await settleReactWork();
      expect(view.queryByRole("heading", { name: "Check-ins" })).toBeNull();
    } finally {
      params.mockRestore();
    }
  });

  test("leaves check-ins on the Memory page in the team edition", async () => {
    servingNothing();
    const params = spyOn(BotAccessRoute, "useParams").mockImplementation(
      (() => ({ agentId: "expenses" })) as never,
    );
    try {
      const view = drawPage(
        "team",
        BotAccessRoute.options.component as ComponentType,
        "/bots/expenses/access",
      );
      expect(
        await view.findByRole("heading", { name: "Skills and access" }),
      ).toBeTruthy();
      await settleReactWork();
      expect(view.queryByRole("heading", { name: "Check-ins" })).toBeNull();
    } finally {
      params.mockRestore();
    }
  });
});
