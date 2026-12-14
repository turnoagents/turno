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
import { visibleSettingsPages } from "@/components/settings/settings-pages";
import { ThemeProvider } from "@/components/theme-provider";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AboutRoute } from "@/routes/_authed/settings/about";
import { Route as ActivityRoute } from "@/routes/_authed/settings/activity";
import { Route as PasswordsRoute } from "@/routes/_authed/settings/passwords";
import { settleReactWork } from "./settle-react-work";

/**
 * #358 -> #845: Passwords and logins, Activity, About Turno — now flat items with sections instead
 * of tabs and scope switches.
 */

const originalFetch = global.fetch;
const sharedDefaults = queryClient.getDefaultOptions();
let edition: "team" | "personal" = "personal";
let role: "admin" | "member" = "admin";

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
  edition = "personal";
  role = "admin";
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const path = String(input);
      if (path === "/api/me")
        return Response.json({
          user: {
            id: "ada",
            email: "ada@example.com",
            name: "Ada",
            role,
          },
        });
      if (path === "/api/capabilities")
        return Response.json({
          edition,
          workspaceMode: edition === "team" ? "company" : "solo",
          localEvaluation: edition === "personal",
        });
      if (path.includes("/audit-events")) return Response.json({ events: [] });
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

type SettingsRoute = { update: (options: unknown) => SettingsRoute };

function open(route: SettingsRoute, path: string, search = "") {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const settingsRoute = createRoute({
    path: "/settings",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const pageRoute = route.update({
    id: `/settings/${path}`,
    path,
    getParentRoute: () => settingsRoute,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      settingsRoute.addChildren([pageRoute as never]),
    ]),
    history: createMemoryHistory({
      initialEntries: [`/settings/${path}${search}`],
    }),
    context: { queryClient },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router as never} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

test("Activity is visible in personal edition and to team admins, hidden from regular team members", () => {
  const personalIds = visibleSettingsPages({
    edition: "personal",
    admin: false,
    totalCompany: false,
  }).map((p) => p.id);
  const memberIds = visibleSettingsPages({
    edition: "team",
    admin: false,
    totalCompany: false,
  }).map((p) => p.id);
  const adminIds = visibleSettingsPages({
    edition: "team",
    admin: true,
    totalCompany: true,
  }).map((p) => p.id);
  expect(personalIds).toContain("activity");
  expect(memberIds).not.toContain("activity");
  expect(adminIds).toContain("activity");
});

test("the personal edition's Passwords and logins shows saved logins, note, and Keys section", async () => {
  const view = open(PasswordsRoute as unknown as SettingsRoute, "passwords");
  expect(
    await view.findByRole("heading", { level: 1, name: "Senhas e logins" }),
  ).toBeTruthy();
  expect(view.getByRole("heading", { name: "Logins salvos" })).toBeTruthy();
  expect(
    view.getByText(/Escolha Salvar em Logins salvos quando conectar um agente/),
  ).toBeTruthy();
  expect(view.getByRole("heading", { name: "Chaves" })).toBeTruthy();
  expect(
    await view.findByRole("heading", { name: "Credenciais salvas" }),
  ).toBeTruthy();
  expect(view.getByRole("heading", { name: "Segredos salvos" })).toBeTruthy();
  // Zero tabs or scope switch.
  expect(
    view.container.querySelector('[data-slot="settings-tabs"]'),
  ).toBeNull();
  expect(
    view.container.querySelector('[data-slot="settings-scope"]'),
  ).toBeNull();
});

test("in the team edition an admin sees the Company section with company credentials and no personal Keys", async () => {
  edition = "team";
  const view = open(PasswordsRoute as unknown as SettingsRoute, "passwords");
  expect(await view.findByRole("heading", { name: "Da empresa" })).toBeTruthy();
  expect(
    await view.findByRole("heading", { name: "Credenciais salvas" }),
  ).toBeTruthy();
  expect(view.queryByRole("heading", { name: "Segredos salvos" })).toBeNull();
  expect(view.queryByRole("heading", { name: "Chaves" })).toBeNull();
});

test("the personal Activity asks its question in its own section", async () => {
  const view = open(ActivityRoute as unknown as SettingsRoute, "activity");
  expect(
    await view.findByRole("heading", { level: 1, name: "Atividade" }),
  ).toBeTruthy();
  expect(
    view.getByRole("heading", {
      name: "Perguntar sobre a trilha de auditoria",
    }),
  ).toBeTruthy();
});

test("About draws the version section, and the update section only when there is one", async () => {
  const view = open(AboutRoute as unknown as SettingsRoute, "about");
  expect(
    await view.findByRole("heading", {
      level: 1,
      name: /Sobre o /,
    }),
  ).toBeTruthy();
  expect(view.getByRole("heading", { name: "Versão" })).toBeTruthy();
  expect(
    view.queryByRole("heading", { name: "Quando há atualização" }),
  ).toBeNull();
});
