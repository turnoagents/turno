import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  isRedirect,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { CompanyOverviewPage } from "@/components/settings/company-overview-page";
import { ThemeProvider } from "@/components/theme-provider";
import i18n from "@/i18n";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setupKeys } from "@/lib/setup/queries";
import type { RouterContext } from "@/router-context";
import { Route as AdminRoute } from "@/routes/_authed/admin/index";
import { Route as AdminSetupRoute } from "@/routes/_authed/admin/setup";
import { Route as CompanyRoute } from "@/routes/_authed/settings/company";
import { settleReactWork } from "./settle-react-work";

/**
 * Page 9 of #358 -> #845: Overview, in the company scope.
 *
 * Four groups of rows, each row a whole link, and the setup checklist as its own section below.
 * The rows' destinations are the point: a row that opens the wrong screen is the same as no row.
 */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  await i18n.changeLanguage("pt-BR");
});
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function page(search = "", intelligence = true) {
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queries.setQueryData(authKeys.currentUser(), {
    id: "u1",
    email: "me@example.test",
    name: "Me",
    role: "admin",
  });
  queries.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    workspaceMode: "company",
    intelligence,
  });
  queries.setQueryData(setupKeys.checklist(), {
    audience: "admin",
    rows: [],
  });
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const settingsRoute = createRoute({
    path: "/settings",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const pageRoute = createRoute({
    path: "company",
    getParentRoute: () => settingsRoute,
    component: CompanyOverviewPage,
  });
  // Every row goes somewhere; the test only reads the addresses, so a catch-all answers them.
  const anywhere = createRoute({
    path: "$",
    getParentRoute: () => rootRoute,
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      settingsRoute.addChildren([pageRoute as never]),
      anywhere,
    ]),
    history: createMemoryHistory({
      initialEntries: [`/settings/company${search}`],
    }),
    context: { queryClient: queries },
  });
  return {
    queries,
    view: render(
      <QueryClientProvider client={queries}>
        <ThemeProvider>
          <RouterProvider router={router as never} />
        </ThemeProvider>
      </QueryClientProvider>,
    ),
  };
}

test("the four groups of the design are drawn, in order", async () => {
  const { view } = page();
  await view.findByRole("heading", { level: 1, name: "Visão geral" });
  const headings = view
    .getAllByRole("heading", { level: 2 })
    .map((heading) => heading.textContent);
  expect(headings).toEqual([
    "O que os agentes alcançam",
    "O que os agentes podem fazer",
    "Quem pode entrar",
    "O que aconteceu",
    "Configuração",
  ]);
});

test("each row links to the flat screen and section that changes it", async () => {
  const { view } = page();
  await view.findByRole("link", { name: /Credenciais/ });
  const href = (name: RegExp) =>
    view.getByRole("link", { name }).getAttribute("href");
  expect(href(/Credenciais/)).toBe("/settings/passwords#empresa");
  expect(href(/Computadores/)).toBe("/settings/computer#empresa");
  expect(href(/Contas de IA da empresa/)).toBe("/settings/ai#empresa");
  expect(href(/Registro/)).toBe("/settings/activity#empresa");
  expect(href(/Limites/)).toBe("/settings/company-rules#limites");
  expect(href(/Habilidades da empresa/)).toBe("/settings/skills#empresa");
  expect(href(/Pessoas/)).toBe("/settings/people");
  expect(href(/Login único/)).toBe("/settings/sso");
});

test("the Setup section draws the checklist, with the words the design gives it", async () => {
  const { view } = page();
  await view.findByRole("heading", { name: "Configuração" });
  expect(
    await view.findByText(/Veja o que está pronto e o que ainda falta/),
  ).toBeTruthy();
  // The checklist's own check-again control is the one the design puts in the section header.
  expect(
    view.getByRole("button", { name: "Verificar novamente" }),
  ).toBeTruthy();
});

test("Learning is left out where there is no Intelligence", async () => {
  const { view } = page("", false);
  await view.findByRole("heading", { level: 1, name: "Visão geral" });
  expect(
    view.queryByRole("link", { name: /Aprendizado automático/ }),
  ).toBeNull();
});

test("only a team administrator opens the company overview", async () => {
  type BeforeLoad = (input: {
    context: { queryClient: QueryClient };
  }) => Promise<unknown>;
  const beforeLoad = CompanyRoute.options.beforeLoad as unknown as BeforeLoad;
  const clientFor = (
    edition: "team" | "personal",
    role: "admin" | "member",
  ) => {
    const queries = new QueryClient();
    queries.setQueryData(authKeys.currentUser(), {
      id: "u1",
      email: "me@example.test",
      name: "Me",
      role,
    });
    queries.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: edition === "personal",
      edition,
      workspaceMode: edition === "personal" ? "solo" : "company",
    });
    return queries;
  };
  const outcome = async (
    edition: "team" | "personal",
    role: "admin" | "member",
  ) => {
    try {
      await beforeLoad({ context: { queryClient: clientFor(edition, role) } });
      return "open";
    } catch (thrown) {
      return isRedirect(thrown) ? thrown.options.to : thrown;
    }
  };
  expect(await outcome("personal", "admin")).toBe("/settings");
  expect(await outcome("team", "member")).toBe("/settings");
  expect(await outcome("team", "admin")).toBe("open");
});

test("the old Admin landing and setup addresses open the new page", async () => {
  type BeforeLoad = (input: {
    context: { queryClient: QueryClient };
  }) => Promise<unknown> | unknown;
  const target = async (route: { options: { beforeLoad?: unknown } }) => {
    try {
      await (route.options.beforeLoad as BeforeLoad)({
        context: { queryClient: new QueryClient() },
      });
      return "open";
    } catch (thrown) {
      return isRedirect(thrown)
        ? {
            to: thrown.options.to,
            search: thrown.options.search,
            hash: thrown.options.hash,
          }
        : thrown;
    }
  };
  const landing = (await target(AdminRoute)) as {
    to?: string;
    search?: unknown;
    hash?: unknown;
  };
  expect(landing.to).toBe("/settings/company");
  expect(landing.search).toBeUndefined();
  expect(landing.hash).toBeUndefined();
  expect(await target(AdminSetupRoute)).toEqual({
    to: "/settings/company",
    search: undefined,
    hash: "configuracao",
  });
});
