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
import { cleanup, render } from "@testing-library/react";
import { ThemeProvider } from "@/components/theme-provider";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as MemoryRoute } from "@/routes/_authed/settings/memory";
import { settleReactWork } from "./settle-react-work";

/**
 * #358 -> #845: a deployment without Intelligence or Hermes keeps the Memory page open and says
 * learning is unavailable, without bouncing back to `/settings`.
 */
const originalFetch = global.fetch;
const sharedDefaults = queryClient.getDefaultOptions();

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  await i18n.changeLanguage("pt-BR");
});
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});
beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...sharedDefaults,
    queries: { ...sharedDefaults.queries, retry: false },
  });
  global.fetch = Object.assign(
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
        return Response.json({
          edition: "team",
          workspaceMode: "company",
          intelligence: false,
          learning: "off",
        });
      if (path === "/api/setup")
        return Response.json({ checklist: { audience: "admin", rows: [] } });
      if (path.startsWith("/api/")) return Response.json([]);
      return new Response(null, { status: 404 });
    },
    { preconnect: global.fetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(sharedDefaults);
});

test("a deployment without learning keeps the Memory page and says so", async () => {
  const root = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const settings = createRoute({
    path: "/settings",
    getParentRoute: () => root,
    component: Outlet,
  });
  const memory = (
    MemoryRoute as unknown as {
      update: (options: unknown) => never;
    }
  ).update({
    id: "/settings/memory",
    path: "memory",
    getParentRoute: () => settings,
  });
  const router = createRouter({
    routeTree: root.addChildren([settings.addChildren([memory as never])]),
    history: createMemoryHistory({ initialEntries: ["/settings/memory"] }),
    context: { queryClient },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router as never} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  expect(
    await view.findByRole("heading", { level: 1, name: "Memória" }),
  ).toBeTruthy();
  expect(
    (await view.findAllByText("O aprendizado automático não está disponível"))
      .length,
  ).toBeGreaterThan(0);
  expect(router.state.location.pathname).toBe("/settings/memory");
});
