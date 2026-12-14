import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  environmentManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import i18n from "@/i18n";
import { deploymentKeys } from "@/lib/deployment/queries";
import { Route as KnowledgeMemoryRoute } from "@/routes/_authed/_app/knowledge.memory";
import { settleReactWork } from "./settle-react-work";

/*
 * Knowledge follows the shell the CEO approved (Figma 162:376267 and 188:328357): the page's one
 * description stays in the header, Documentos · Memórias sit on top of the rail with the section's
 * own list under them, and the memories are a table beside it.
 */

const PAGE_DESCRIPTION = "O que seus agentes sabem, em um só lugar.";

const originalFetch = globalThis.fetch;
let wasServer = true;

beforeAll(async () => {
  GlobalRegistrator.register();
  wasServer = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
  await i18n.changeLanguage("pt-BR");
});

afterAll(async () => {
  await settleReactWork();
  environmentManager.setIsServer(() => wasServer);
  globalThis.fetch = originalFetch;
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

/** The app's server, with one agent and one Hermes memory. */
function serving() {
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      if (url.pathname === "/api/agents") {
        return Response.json({
          agents: [
            {
              id: "agent-0",
              name: "Rumo",
              title: "Rumo",
              roleDescription: "Assistente",
              avatarSeed: "turno2:circle:calm:none:teal",
              visibility: "visible",
              endpoint: null,
              builtIn: true,
              hasAuth: true,
            },
          ],
        });
      }
      if (url.pathname === "/api/memory") {
        return Response.json({
          memories: [
            {
              id: "m1",
              content: "Prefere relatórios curtos.",
              provenance: "Rumo",
              sourceId: null,
              enabled: true,
              reviewState: "unreviewed",
              formedBy: "bot",
              formedByAgentId: "agent-0",
              sourceApp: "conversation",
              sourceLink: null,
              observedAt: null,
              updatedAt: "2026-12-02T10:00:00.000Z",
            },
          ],
        });
      }
      if (url.pathname === "/api/learning/hermes/agent-0/memories") {
        return Response.json({
          memories: [
            {
              id: "USER.md#1",
              file: "USER.md",
              text: "Prefere respostas curtas e diretas.",
            },
          ],
        });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

function drawMemory() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // The team edition with Hermes learning: the Memories tab is the whole point here.
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    intelligence: true,
    learning: "hermes",
  });
  const root = createRootRoute({ component: Outlet });
  const memory = createRoute({
    getParentRoute: () => root,
    path: "/knowledge/memory",
    component: KnowledgeMemoryRoute.options.component,
  });
  const documents = createRoute({
    getParentRoute: () => root,
    path: "/knowledge/documents",
    component: () => <p>Documentos</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([memory, documents]),
    history: createMemoryHistory({ initialEntries: ["/knowledge/memory"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("Memories opens in the approved shell: switch and rail on the left, the table beside them", async () => {
  serving();
  const view = drawMemory();

  await view.findByText("Prefere respostas curtas e diretas.");
  await view.findAllByText("Prefere relatórios curtos.");
  const header = view.container.querySelector("[data-slot=page-header]");
  expect(header?.textContent).toContain(PAGE_DESCRIPTION);

  const shell = view.getByTestId("knowledge-shell");
  const rail = shell.querySelector("aside");
  const switcher = view.getAllByRole("group", { name: "Conhecimento" })[0];
  expect(rail?.contains(switcher)).toBe(true);
  expect(
    view
      .getAllByRole("button", { name: "Memórias" })[0]
      .getAttribute("aria-pressed"),
  ).toBe("true");
  // whose memories, in the rail
  expect(rail?.textContent).toContain("Todos os agentes");
  expect(rail?.textContent).toContain("Suas");
  // the table and its columns
  expect(view.getByRole("table", { name: "Memórias" })).toBeTruthy();
  expect(
    view.getAllByRole("columnheader").map((cell) => cell.textContent),
  ).toEqual(["Memória", "Quem formou", "De onde", "Atualizada", "Usar"]);
  expect(view.getAllByTestId("memory-row")).toHaveLength(1);
  expect(view.getAllByText("Para revisar").length).toBeGreaterThan(0);
  // the Hermes files stay on the page, under the table
  expect(view.getByTestId("agent-memory-files")).toBeTruthy();
});
