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
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  AiSettingsPage,
  ImportSettingsPage,
  UsageSettingsPage,
} from "@/components/settings/ai-settings-page";
import { SettingsMenu } from "@/components/settings/settings-menu";
import { ThemeProvider } from "@/components/theme-provider";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { settleReactWork } from "./settle-react-work";

/**
 * #557 -> #845: AI accounts, Usage and spend, and Import are now flat menu items; clicking each in
 * the Settings menu moves both the address and the rendered page together.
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

beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...sharedDefaults,
    queries: { ...sharedDefaults.queries, retry: false },
    mutations: { ...sharedDefaults.mutations, retry: false },
  });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const path = String(input);
      if (path === "/api/me")
        return Response.json({
          user: {
            id: "ada",
            email: "ada@example.com",
            name: "Ada",
            role: "admin",
          },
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
        return Response.json({ checklist: { audience: "admin", rows: [] } });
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

function open() {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const settingsRoute = createRoute({
    path: "/settings",
    getParentRoute: () => rootRoute,
    component: () => (
      <div>
        <SettingsMenu />
        <Outlet />
      </div>
    ),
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
  const importRoute = createRoute({
    path: "import",
    getParentRoute: () => settingsRoute,
    component: ImportSettingsPage,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      settingsRoute.addChildren([aiRoute, usageRoute, importRoute]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/settings/ai"] }),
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

test("clicking AI accounts, Usage and spend, and Import moves the address and page together", async () => {
  const { router, view } = open();
  expect((await view.findAllByText("Work key")).length).toBeGreaterThan(0);

  fireEvent.click(view.getByRole("link", { name: "Usage and spend" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/settings/usage"),
  );
  await waitFor(() => expect(view.queryByText("Work key")).toBeNull());
  expect(view.getByText("Couldn't load your usage.")).toBeTruthy();

  fireEvent.click(view.getByRole("link", { name: "Import" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/settings/import"),
  );
  await waitFor(() => expect(view.queryByText("Work key")).toBeNull());

  fireEvent.click(view.getByRole("link", { name: "AI accounts" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/settings/ai"),
  );
  expect((await view.findAllByText("Work key")).length).toBeGreaterThan(0);
});
