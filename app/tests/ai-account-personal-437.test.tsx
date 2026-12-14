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
import { AiAccountNotice } from "@/components/accounts/ai-account-notice";
import { AiSettingsPage } from "@/components/settings/ai-settings-page";
import { ThemeProvider } from "@/components/theme-provider";
import i18n from "@/i18n";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { modelKeys } from "@/lib/models/queries";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { settleReactWork } from "./settle-react-work";

/**
 * #437 / #845: in the personal edition (`edition: "personal"`, `workspaceMode: "solo"`), the admin
 * is the sole owner. The "Add account" CTA must open `/settings/ai?add=1` (personal scope), and the
 * AI settings page must show the person's accounts without a "Company" section even if
 * `?scope=company` is in the URL.
 */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  await i18n.changeLanguage("pt-BR");
});
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
const sharedDefaults = queryClient.getDefaultOptions();

let edition: "personal" | "team" = "personal";
let workspaceMode: "solo" | "company" = "solo";
const fetched: string[] = [];

beforeEach(() => {
  fetched.length = 0;
  edition = "personal";
  workspaceMode = "solo";
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...sharedDefaults,
    queries: { ...sharedDefaults.queries, retry: false },
    mutations: { ...sharedDefaults.mutations, retry: false },
  });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const path = String(input);
      fetched.push(path);
      if (path === "/api/me")
        return Response.json({
          user: {
            id: "dev-local-user",
            email: "owner@local",
            name: "Owner",
            role: "admin",
          },
        });
      if (path === "/api/capabilities")
        return Response.json({ edition, workspaceMode });
      if (path.endsWith("/providers"))
        return Response.json({
          providers: [
            {
              vendor: "anthropic",
              label: "Claude",
              keyProvider: "anthropic",
              subscriptionProvider: null,
              keyUrl: null,
              perPersonKey: true,
              acceptsSubscription: false,
              available: true,
            },
          ],
        });
      if (path === "/api/me/model-accounts")
        return Response.json({
          accounts: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              provider: "anthropic",
              vendor: "anthropic",
              label: "Conta pessoal (probe)",
              kind: "api_key",
              priority: 0,
              status: "ok",
              pausedUntil: null,
              lastError: null,
              accountIdentifier: null,
            },
          ],
          strategies: {},
        });
      if (path === "/api/admin/model-accounts")
        return Response.json({ accounts: [], strategies: {} });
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

test("personal edition CTA 'Adicionar conta' opens /settings/ai?add=1, not company scope", () => {
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "dev-local-user",
    email: "owner@local",
    name: "Owner",
    role: "admin",
    adminName: null,
  } as never);
  queryClient.setQueryData(modelKeys.catalogue, {
    usable: false,
    models: [],
    choosable: false,
  } as never);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "personal",
    workspaceMode: "solo",
  } as never);

  const view = render(
    <QueryClientProvider client={queryClient}>
      <AiAccountNotice variant="banner" />
    </QueryClientProvider>,
  );
  const add = view.getByRole("button", { name: "Adicionar conta" });
  expect(add.getAttribute("href")).toBe("/settings/ai?add=1");
});

test("personal edition AI settings ignores ?scope=company and lists the person's account without a Company section", async () => {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const settingsRoute = createRoute({
    path: "/settings",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const pageRoute = createRoute({
    path: "ai",
    getParentRoute: () => settingsRoute,
    component: AiSettingsPage,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([settingsRoute.addChildren([pageRoute])]),
    history: createMemoryHistory({
      initialEntries: ["/settings/ai?scope=company&add=1"],
    }),
    context: { queryClient },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router as never} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  expect(await view.findByText("Conta pessoal (probe)")).toBeTruthy();
  expect(fetched).toContain("/api/me/model-accounts");
  expect(fetched).not.toContain("/api/admin/model-accounts");
  expect(view.queryByRole("heading", { name: "Da empresa" })).toBeNull();
});
