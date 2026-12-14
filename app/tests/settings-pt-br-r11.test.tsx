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
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@/components/theme-provider";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AboutRoute } from "@/routes/_authed/settings/about";
import { Route as ApprovalsRoute } from "@/routes/_authed/settings/approvals";
import { Route as MemoryRoute } from "@/routes/_authed/settings/memory";
import { Route as PasswordsRoute } from "@/routes/_authed/settings/passwords";
import { Route as ProfileRoute } from "@/routes/_authed/settings/profile";
import { Route as SetupRoute } from "@/routes/_authed/settings/setup";
import { settleReactWork } from "./settle-react-work";

/**
 * Settings reads in Portuguese, route by route.
 *
 * Each case draws the route itself under `/settings` and asks for the words that only the
 * translation catalog can supply: the page's description and its first section. Removing any of
 * those translations makes the route fall back to English and the case fail, which is the guard
 * the second review asked for. The pages' own behavior is held by their tests; this file is about
 * the language they speak.
 */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  await i18n.changeLanguage("pt-BR");
});
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = global.fetch;
const sharedDefaults = queryClient.getDefaultOptions();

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
        return Response.json({ edition: "team", localEvaluation: false });
      if (path === "/api/setup")
        return Response.json({
          checklist: { audience: "admin", rows: [] },
        });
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

type SettingsRoute = {
  update: (options: unknown) => SettingsRoute;
};

function open(route: SettingsRoute, path: string) {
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
      createRoute({
        path: "/bots",
        getParentRoute: () => rootRoute,
        component: () => null,
      }),
      createRoute({
        path: "/admin/approvals",
        getParentRoute: () => rootRoute,
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/settings/${path}`] }),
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

const CASES: {
  path: string;
  route: SettingsRoute;
  heading: string;
  english: string;
  description: string;
  section: string;
  /** The page's sentence is in a "?" now (#595); this is the button that opens it. */
  help?: string;
}[] = [
  {
    path: "profile",
    route: ProfileRoute as unknown as SettingsRoute,
    heading: "Perfil",
    english: "Profile",
    description:
      "Seu nome, idioma, senha e as instruções que todo agente segue.",
    section: "Perfil",
  },
  {
    path: "approvals",
    route: ApprovalsRoute as unknown as SettingsRoute,
    heading: "Aprovações",
    english: "Approvals",
    description:
      "O Auto deixa o agente trabalhar sozinho e só para no que é arriscado. O Manual pergunta na primeira vez de cada tipo de ação em uma conversa. Algumas coisas sempre pedem, qualquer que seja o modo.",
    section: "Antes de um agente agir",
    help: "Ajuda sobre Antes de um agente agir",
  },
  {
    path: "memory",
    route: MemoryRoute as unknown as SettingsRoute,
    heading: "Memória",
    english: "Memory",
    description: "O que seus agentes aprenderam nas suas conversas.",
    section: "Memória",
  },
  {
    path: "setup",
    route: SetupRoute as unknown as SettingsRoute,
    heading: "Primeiros passos",
    english: "Getting started",
    description:
      "Veja o que já está pronto e o que ainda precisa de configuração.",
    section: "Veja o que já está pronto",
  },
  {
    path: "passwords",
    route: PasswordsRoute as unknown as SettingsRoute,
    heading: "Senhas e logins",
    english: "Passwords and logins",
    description:
      "Os logins de sites que seus agentes usam com a sua aprovação e as chaves dos seus apps.",
    section: "Logins salvos",
  },
  {
    path: "about",
    route: AboutRoute as unknown as SettingsRoute,
    heading: "Sobre o Turno",
    english: "About and updates",
    description: "Qual versão você tem e como atualizar ou reiniciar.",
    section: "Versão",
  },
];

for (const {
  path,
  route,
  heading,
  english,
  description,
  section,
  help,
} of CASES) {
  test(`Settings > ${path} reads in Portuguese`, async () => {
    const view = open(route, path);
    expect(await view.findByRole("heading", { name: heading })).toBeTruthy();
    if (help) {
      const user = userEvent.setup({ document });
      await user.click(await view.findByRole("button", { name: help }));
      expect(await view.findByText(new RegExp(description))).toBeTruthy();
    } else {
      expect(view.getByText(new RegExp(description))).toBeTruthy();
    }
    expect(view.getAllByText(new RegExp(section)).length).toBeGreaterThan(0);
    // The English word the page used to show is gone.
    expect(view.queryByText(english, { exact: true })).toBeNull();
  });
}
