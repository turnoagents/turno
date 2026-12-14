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
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryTablePage, memoryWhen } from "@/components/memory/memory-table";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/*
 * Knowledge › Memórias as the CEO approved it (Figma 188:328357 and 188:329675): whose memories in
 * the rail, Todas · Para revisar · Desligadas in the bar, the facts as a table, and the open one in
 * a column with Confirm, its switch and Forget.
 */

const originalFetch = globalThis.fetch;
let wasServer = true;

beforeAll(async () => {
  GlobalRegistrator.register();
  wasServer = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
  // the open column is drawn beside the table from 1024 px
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as never;
  await i18n.changeLanguage("pt-BR");
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  window.localStorage.clear();
});
afterAll(async () => {
  await settleReactWork();
  environmentManager.setIsServer(() => wasServer);
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

const memory = (overrides: Record<string, unknown>) => ({
  id: "m1",
  content: "Prefiro reuniões de manhã.",
  provenance: "person",
  sourceId: null,
  enabled: true,
  reviewState: "confirmed",
  formedBy: "person",
  formedByAgentId: null,
  sourceApp: null,
  sourceLink: null,
  observedAt: null,
  updatedAt: "2026-10-09T10:00:00Z",
  ...overrides,
});

const CHANGES = [
  {
    id: "c1",
    agentId: "atlas",
    kind: "merge",
    originalContent: "Reuniões de equipe ficam nas terças, às 10h.",
    incomingContent: "Reunião da equipe é terça às 10h.",
    mergedContent: "Reuniões de equipe ficam nas terças, às 10h.",
    status: "applied",
    createdAt: "2026-10-09T06:12:00Z",
  },
  {
    id: "c2",
    agentId: "vega",
    kind: "limit",
    originalContent: "Clientes antigos recebem o e-mail às sextas.",
    incomingContent: "Clientes antigos recebem o e-mail às sextas.",
    mergedContent: "Clientes antigos recebem o e-mail às sextas.",
    status: "applied",
    createdAt: "2026-10-08T06:12:00Z",
  },
  {
    id: "c3",
    agentId: "atlas",
    kind: "contradiction",
    originalContent: "O fechamento é no dia 25.",
    incomingContent: "O fechamento é no dia 30.",
    mergedContent: "O fechamento é no dia 25.",
    status: "undone",
    createdAt: "2026-10-07T06:12:00Z",
  },
];
let undoRefusal: string | null = null;
const undone = new Set<string>();

const writes: { request: string; body: unknown }[] = [];
function serving() {
  writes.length = 0;
  undone.clear();
  undoRefusal = null;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        writes.push({
          request: `${method} ${url}`,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
        });
        const undo = url.match(/merges\/([^/]+)\/undo/)?.[1];
        if (undo && undoRefusal)
          return Response.json(
            { error: "English only.", reason: undoRefusal },
            { status: 409 },
          );
        if (undo) undone.add(undo);
        return Response.json({ ok: true });
      }
      if (url.includes("/api/agents"))
        return Response.json({
          agents: [
            { id: "atlas", name: "Atlas", mine: true },
            { id: "vega", name: "Vega", mine: true },
          ],
        });
      if (url.includes("/api/memory/sources"))
        return Response.json({ sources: [] });
      if (url.includes("/api/memory/merges"))
        return Response.json({
          merges: CHANGES.map((change) =>
            undone.has(change.id) ? { ...change, status: "undone" } : change,
          ),
        });
      if (url.includes("/api/memory"))
        return Response.json({
          memories: [
            memory({}),
            memory({
              id: "m2",
              content: "Prefere relatórios curtos.",
              formedBy: "bot",
              formedByAgentId: "atlas",
              sourceApp: "conversation",
              reviewState: "unreviewed",
            }),
            memory({
              id: "m3",
              content: "O contrato com a Acme renova em março.",
              formedBy: "bot",
              formedByAgentId: "vega",
              sourceApp: "Gmail",
              enabled: false,
            }),
          ],
        });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/knowledge/memory",
    component: () => <MemoryTablePage />,
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/knowledge/memory"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const rows = (view: ReturnType<typeof draw>) =>
  view.queryAllByTestId("memory-row").length;

test("the bar counts each situation, and each one filters the table", async () => {
  serving();
  const view = draw();
  await view.findAllByText("Prefere relatórios curtos.");
  expect(rows(view)).toBe(3);

  const bar = view.getByRole("group", { name: "Mostrar memórias" });
  expect(bar.textContent).toContain("Todas3");
  expect(bar.textContent).toContain("Para revisar1");
  expect(bar.textContent).toContain("Desligadas1");

  fireEvent.click(within(bar).getByRole("button", { name: /Para revisar/ }));
  await waitFor(() => expect(rows(view)).toBe(1));
  expect(
    view.getAllByText("Prefere relatórios curtos.").length,
  ).toBeGreaterThan(0);

  fireEvent.click(within(bar).getByRole("button", { name: /Desligadas/ }));
  await waitFor(() => expect(rows(view)).toBe(1));
  expect(
    view.getAllByText("O contrato com a Acme renova em março.").length,
  ).toBeGreaterThan(0);
});

test("the rail picks whose memories: yours, every agent's or one agent's", async () => {
  serving();
  const view = draw();
  await view.findAllByText("Prefere relatórios curtos.");

  fireEvent.click(view.getByTestId("memory-scope-mine"));
  await waitFor(() => expect(rows(view)).toBe(1));
  expect(
    view.getAllByText("Prefiro reuniões de manhã.").length,
  ).toBeGreaterThan(0);

  fireEvent.click(view.getByTestId("memory-scope-vega"));
  await waitFor(() => expect(rows(view)).toBe(1));
  expect(
    view.getAllByText("O contrato com a Acme renova em março.").length,
  ).toBeGreaterThan(0);

  fireEvent.click(view.getByTestId("memory-scope-all"));
  await waitFor(() => expect(rows(view)).toBe(3));
});

test("the search narrows the table to the facts that say it", async () => {
  serving();
  const view = draw();
  await view.findAllByText("Prefere relatórios curtos.");
  await userEvent
    .setup({ document })
    .type(view.getByRole("textbox", { name: "Buscar nas memórias" }), "acme");
  await waitFor(() => expect(rows(view)).toBe(1));
});

test("an open memory sits in the column, and Confirm reviews it", async () => {
  serving();
  const view = draw();
  const [line] = await view.findAllByRole("button", {
    name: "Prefere relatórios curtos.",
  });
  fireEvent.click(line);
  const detail = await view.findByTestId("memory-detail");
  expect(detail.textContent).toContain("Para revisar");
  expect(detail.textContent).toContain("Quem formou");
  expect(detail.textContent).toContain("Atlas");
  // with the column open the table keeps Memória, Quem formou and Usar (the narrow test window
  // draws the column as a sheet, which hides the page from the accessibility tree)
  expect(
    view
      .getAllByRole("columnheader", { hidden: true })
      .map((cell) => cell.textContent),
  ).toEqual(["Memória", "Quem formou", "Usar"]);

  fireEvent.click(view.getByRole("button", { name: "Confirmar" }));
  await waitFor(() =>
    expect(writes.map((write) => write.body)).toContainEqual({
      reviewState: "confirmed",
    }),
  );
});

const changeRows = (view: ReturnType<typeof draw>) =>
  view.queryAllByTestId("memory-change");
async function openChanges(view: ReturnType<typeof draw>) {
  await view.findAllByText("Prefere relatórios curtos.");
  const bar = view.getByRole("group", { name: "Mostrar memórias" });
  await waitFor(() => expect(bar.textContent).toContain("O que mudou3"));
  fireEvent.click(within(bar).getByRole("button", { name: /O que mudou/ }));
  await waitFor(() => expect(changeRows(view).length).toBe(3));
}

test("what changed says what each agent did, with the words it left out (#251)", async () => {
  serving();
  const view = draw();
  await openChanges(view);
  expect(rows(view)).toBe(0);
  const [merge, limit, old] = changeRows(view);
  expect(merge.textContent).toContain("Atlas juntou duas memórias parecidas");
  expect(merge.textContent).toContain("Reunião da equipe é terça às 10h.");
  expect(limit.textContent).toContain("Vega tirou de uso para abrir espaço");
  // An undone one says so and offers nothing more to undo.
  expect(old.textContent).toContain("Desfeito");
  expect(within(old).queryByRole("button")).toBeNull();

  // The rail scopes the changes as it scopes the memories, and yours has none.
  fireEvent.click(view.getByTestId("memory-scope-vega"));
  await waitFor(() => expect(changeRows(view).length).toBe(1));
  fireEvent.click(view.getByTestId("memory-scope-mine"));
  await waitFor(() => expect(view.getByText("Nada mudou ainda")).toBeTruthy());
});

test("undo puts one change back, and a refusal is said in the person's language (#251)", async () => {
  serving();
  const view = draw();
  await openChanges(view);
  undoRefusal = "newer_merge_exists";
  fireEvent.click(within(changeRows(view)[0]).getByRole("button"));
  expect((await view.findByRole("alert")).textContent).toBe(
    "Esta memória mudou de novo depois. Desfaça primeiro a mudança mais recente.",
  );

  undoRefusal = null;
  fireEvent.click(within(changeRows(view)[0]).getByRole("button"));
  await waitFor(() =>
    expect(writes.map((write) => write.request)).toContain(
      "POST /api/memory/merges/c1/undo",
    ),
  );
  await waitFor(() =>
    expect(changeRows(view)[0].textContent).toContain("Desfeito"),
  );
});

test("the date reads as the Figma's Atualizada column", () => {
  const now = new Date(2026, 11, 10, 15, 0);
  expect(memoryWhen(new Date(2026, 11, 10, 14, 10).toISOString(), now)).toBe(
    "hoje, 14:10",
  );
  expect(memoryWhen(new Date(2026, 11, 9, 18, 5).toISOString(), now)).toBe(
    "ontem, 18:05",
  );
  expect(memoryWhen(new Date(2026, 11, 2, 9, 0).toISOString(), now)).toBe(
    "2 de dez.",
  );
});
