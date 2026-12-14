import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type BrowserApiState,
  browserApiPaths,
} from "@openbot/shared/openbot-browser";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { BrowserNavItem } from "@/components/browser/browser-nav-item";
import { BrowserPage } from "@/components/browser/browser-page";
import { OpeningBrowser } from "@/components/browser/browser-screen";
import { NarrationChoiceDialog } from "@/components/browser/narration-choice";
import { SidebarMenu, SidebarProvider } from "@/components/ui/sidebar";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";

/**
 * Verifies #783: in pt-BR, the "Ensinar um agente" sidebar item, page, opening screen,
 * recordings section, narration dialog, and native teach steps show Brazilian Portuguese
 * and none of the former hardcoded English strings.
 */

const FORBIDDEN_ENGLISH = [
  "Teach an agent",
  "Show your agents how to do a task",
  "See what your agents learned",
  "Your recordings",
  "No recordings yet",
  "Opening your browser",
  "Search or go to a site",
  "Do it once, and your agents learn it",
  "Name the task",
  "Open browser and record",
  "Narrate while you record?",
  "Record without narration",
  "Record with narration",
  "Narration is off.",
  "Narration is on.",
];

const originalFetch = global.fetch;
let state: BrowserApiState;

function makeState(over: Partial<BrowserApiState> = {}): BrowserApiState {
  return {
    available: true,
    shows: "native",
    computerId: "person-1",
    open: false,
    tabs: [],
    ...over,
  };
}

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("pt-BR");
});

afterAll(async () => {
  cleanup();
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

beforeEach(() => {
  queryClient.clear();
  state = makeState();
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url === "/api/capabilities")
        return Response.json({ intelligence: true });
      if (url === browserApiPaths.state) return Response.json(state);
      if (url === "/api/recorder/recordings")
        return Response.json({ recordings: [], nextCursor: null });
      if (url === "/api/me")
        return Response.json({
          user: { id: "u1", email: "u1@example.com", role: "user" },
        });
      if (url === "/api/settings/preferences")
        return Response.json({ preferences: { narration: "off" } });
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
});

function renderInRouter(element: React.ReactNode) {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        {element}
        <Outlet />
      </>
    ),
  });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/browser",
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/learning",
      component: () => null,
    }),
  ]);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

describe("Ensinar um agente em pt-BR (#783)", () => {
  test("item do menu lateral exibe 'Ensinar um agente' e rótulo de gravação em português", async () => {
    state = makeState({
      activity: {
        phase: "starting",
        recordingId: "rec-1",
        title: "Enviar recibo",
        startedAt: Date.now(),
        actions: 0,
      },
    });
    const view = renderInRouter(
      <SidebarProvider>
        <SidebarMenu>
          <BrowserNavItem />
        </SidebarMenu>
      </SidebarProvider>,
    );
    expect(await view.findByText("Ensinar um agente")).toBeTruthy();
    expect(
      await view.findByRole("img", {
        name: "Gravando: Enviar recibo, iniciando",
      }),
    ).toBeTruthy();
    const text = view.container.textContent ?? "";
    for (const forbidden of FORBIDDEN_ENGLISH) {
      expect(text).not.toContain(forbidden);
    }
  });

  test("tela Ensinar um agente (etapas e gravações) não exibe nenhum texto em inglês", async () => {
    localStorage.removeItem("openbot.teach-a-bot.introduced");
    state = makeState({ shows: "native", open: false });
    const view = renderInRouter(<BrowserPage />);
    expect(
      await view.findByRole("heading", { name: "Ensinar um agente" }),
    ).toBeTruthy();
    expect(
      await view.findByRole("heading", {
        name: "Faça uma vez e seus agentes aprendem",
      }),
    ).toBeTruthy();
    expect(await view.findByText("Suas gravações")).toBeTruthy();
    expect(
      await view.findByText("Veja o que seus agentes aprenderam"),
    ).toBeTruthy();
    const text = view.container.textContent ?? "";
    for (const forbidden of FORBIDDEN_ENGLISH) {
      expect(text).not.toContain(forbidden);
    }
  });

  test("tela de abertura do navegador e diálogo de narração falam pt-BR", async () => {
    const opening = renderInRouter(
      <OpeningBrowser
        heading={<h1>Ensinar um agente</h1>}
        onRetry={() => undefined}
      />,
    );
    expect(await opening.findByText("Abrindo seu navegador…")).toBeTruthy();
    expect(opening.container.textContent ?? "").not.toContain(
      "Opening your browser",
    );
    cleanup();

    const dialog = render(
      <NarrationChoiceDialog
        onAnswer={() => undefined}
        onClose={() => undefined}
        open
      />,
    );
    expect(dialog.getByText("Narrar enquanto grava?")).toBeTruthy();
    expect(
      dialog.getByRole("button", { name: "Gravar sem narração" }),
    ).toBeTruthy();
    expect(
      dialog.getByRole("button", { name: "Gravar com narração" }),
    ).toBeTruthy();
    const text = document.body.textContent ?? "";
    for (const forbidden of FORBIDDEN_ENGLISH) {
      expect(text).not.toContain(forbidden);
    }
  });
});
