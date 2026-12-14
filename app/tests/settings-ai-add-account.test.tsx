import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import {
  AiSettingsPage,
  UsageSettingsPage,
} from "@/components/settings/ai-settings-page";
import { ThemeProvider } from "@/components/theme-provider";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { settleReactWork } from "./settle-react-work";

/**
 * #555 -> #845: with an account already connected, Settings › AI accounts draws the "+ Add account"
 * button on both personal and Company sections, `?add=1` opens the sheet on arrival, and Usage
 * keeps no add button of its own.
 */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
const sharedDefaults = queryClient.getDefaultOptions();

const account = {
  id: "00000000-0000-4000-8000-000000000001",
  provider: "openrouter",
  vendor: "openrouter",
  label: "Work key",
  kind: "api_key",
  priority: 0,
  status: "ok",
  pausedUntil: null,
  lastError: null,
  accountIdentifier: null,
};

let role: "admin" | "user";

beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...sharedDefaults,
    queries: { ...sharedDefaults.queries, retry: false },
    mutations: { ...sharedDefaults.mutations, retry: false },
  });
  role = "admin";
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const path = String(input);
      if (path === "/api/me")
        return Response.json({
          user: { id: "ada", email: "ada@example.com", name: "Ada", role },
        });
      if (path === "/api/capabilities")
        return Response.json({ edition: "team", workspaceMode: "company" });
      if (path.endsWith("/providers"))
        return Response.json({
          providers: [
            {
              vendor: "openrouter",
              label: "OpenRouter",
              keyProvider: "openrouter",
              subscriptionProvider: null,
              keyUrl: null,
              perPersonKey: true,
              acceptsSubscription: false,
              available: true,
            },
          ],
        });
      if (path.endsWith("/model-accounts"))
        return Response.json({ accounts: [account], strategies: {} });
      if (path.includes("/models"))
        return Response.json({
          models: [],
          defaultModel: null,
          allowedModels: [],
        });
      if (path.includes("/usage")) return new Response(null, { status: 404 });
      if (path === "/api/setup")
        return Response.json({
          checklist: { audience: "admin", rows: [] },
        });
      if (path.startsWith("/api/")) return Response.json({});
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(sharedDefaults);
});

function open(path = "/settings/ai") {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const settingsRoute = createRoute({
    path: "/settings",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const aiRoute = createRoute({
    path: "ai",
    getParentRoute: () => settingsRoute,
    component: AiSettingsPage,
  });
  const usageRoute = createRoute({
    path: "usage",
    getParentRoute: () => settingsRoute,
    component: UsageSettingsPage,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      settingsRoute.addChildren([aiRoute, usageRoute]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { queryClient },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router as never} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { router, view };
}

test("with an account connected, Your section draws the add press and it opens the form", async () => {
  const { view } = open();
  await view.findAllByText("Work key");
  const presses = await view.findAllByRole("button", { name: "+ Add account" });
  expect(presses.length).toBeGreaterThanOrEqual(1);
  fireEvent.click(presses[0]);
  const sheet = await view.findByRole("dialog");
  expect(within(sheet).getByText("OpenRouter")).toBeTruthy();
});

test("for an admin, the Company section also draws the add press", async () => {
  const { view } = open("/settings/ai");
  await view.findByRole("heading", { name: "Company" });
  const presses = await view.findAllByRole("button", { name: "+ Add account" });
  expect(presses.length).toBe(2);
  fireEvent.click(presses[1]);
  expect(await view.findByRole("dialog")).toBeTruthy();
});

test("?add=1 opens the form on arrival, and closing it leaves the address", async () => {
  const { router, view } = open("/settings/ai?add=1");
  const sheet = await view.findByRole("dialog");
  expect(within(sheet).getByText("OpenRouter")).toBeTruthy();
  fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
  await waitFor(() =>
    expect(router.state.location.search).not.toHaveProperty("add"),
  );
});

test("old company add links open the company form in #empresa, and closing leaves the address", async () => {
  const { router, view } = open("/settings/ai?scope=company&add=1");
  const sheet = await view.findByRole("dialog");
  expect(within(sheet).getByText("OpenRouter")).toBeTruthy();
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({ add: "company" }),
  );
  expect(router.state.location.hash).toBe("empresa");
  const liveSheet = await view.findByRole("dialog");
  fireEvent.click(within(liveSheet).getByRole("button", { name: "Close" }));
  await waitFor(() =>
    expect(router.state.location.search).not.toHaveProperty("add"),
  );
});

test("the Usage and spend page keeps no add press of its own", async () => {
  const { view } = open("/settings/usage");
  await view.findByRole("heading", { level: 1, name: "Usage and spend" });
  expect(view.queryByRole("button", { name: "+ Add account" })).toBeNull();
});
