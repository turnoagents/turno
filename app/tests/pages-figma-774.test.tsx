import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type {
  PageBlock,
  PageDetail,
  PageVersionRecord,
} from "@openbot/shared/pages";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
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
import { type ReactNode, useState } from "react";
import { plainBars } from "@/components/pages/page-bars";
import { PageBody } from "@/components/pages/page-body";
import { PageHistory } from "@/components/pages/page-history";
import { SavePageDialog } from "@/components/pages/save-page-dialog";
import i18n from "@/i18n";
import {
  pageTable,
  proposalLine,
  proposedRows,
  versionAuthor,
  versionTitle,
} from "@/lib/pages/present";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/** The page as Figma Páginas 03 to 07 draws it: mark, ask, see the proposal, accept, go back. */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  await i18n.changeLanguage("pt-BR");
});
const originalFetch = global.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const say = (key: string, values?: Record<string, unknown>) =>
  i18n.t(key, values ?? {});

const table: PageBlock = {
  id: "tarefas",
  component: "Table",
  props: {
    columns: ["Tarefa", "Quem", "Situação"],
    rows: [
      ["Caixa de mensagem", "Atlas", "Em andamento"],
      ["Janela de contexto", "Atlas", "A fazer"],
      ["Conferir três issues", "Atlas", "A fazer"],
    ],
  },
} as PageBlock;
const merged: PageBlock = {
  ...table,
  props: {
    ...table.props,
    rows: [
      ["Caixa de mensagem", "Atlas", "Em andamento"],
      ["Contexto e conferência", "Atlas", "A fazer"],
    ],
  },
};
const page: PageDetail = {
  id: "page-1",
  ownerScope: "project",
  projectId: "proj-1",
  status: "saved",
  title: "Painel da beta 21",
  currentVersion: 2,
  createdByKind: "agent",
  createdById: "vega",
  ownerAgentId: "vega",
  createdAt: "2026-12-08T00:00:00Z",
  updatedAt: "2026-12-08T00:00:00Z",
  archivedAt: null,
  document: {
    schemaVersion: 1,
    blocks: [
      { id: "t", component: "Title", props: { text: "Painel da beta 21" } },
      { id: "k1", component: "KpiCard", props: { label: "Faltam", value: 3 } },
      {
        id: "k2",
        component: "KpiCard",
        props: { label: "Bloqueios", value: 0 },
      },
      table,
    ],
  },
  sources: [],
  refresh: null,
  approvals: [],
  comments: [],
  lastVersion: {
    version: 2,
    source: "agent",
    actorId: "vega",
    tokensUsed: 1200,
    updatedAt: "2026-12-08T00:00:00Z",
  },
} as PageDetail;

type Call = { method: string; path: string; query: string; body: unknown };
function serve(answers: Record<string, unknown>): Call[] {
  const calls: Call[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request?.url ?? String(input), "http://localhost");
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    const raw = init?.body ?? (request ? await request.text() : "");
    calls.push({
      method,
      path: url.pathname,
      query: url.search,
      body: raw ? JSON.parse(String(raw)) : null,
    });
    const answer =
      answers[`${method} ${url.pathname}${url.search}`] ??
      answers[`${method} ${url.pathname}`];
    return answer === undefined
      ? Response.json({ error: "x" }, { status: 404 })
      : Response.json(answer);
  }) as unknown as typeof fetch;
  return calls;
}

function draw(node: ReactNode) {
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => node,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: () => <p>conversa aberta</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the two tables become one list, and the sentence counts what the person sees", () => {
  expect(proposedRows(table, merged).map((row) => row.state)).toEqual([
    "same",
    "removed",
    "removed",
    "added",
  ]);
  expect(proposalLine(say, "Vega", table, merged)).toBe("Vega juntou 2 linhas");
  const less = {
    ...table,
    props: {
      ...table.props,
      rows: (table.props.rows as unknown[]).slice(0, 2),
    },
  };
  expect(proposalLine(say, "Vega", table, less)).toBe("Vega tirou 1 linha");
});

test("rows written as objects read by the column's key", () => {
  expect(
    pageTable({
      id: "x",
      component: "Table",
      props: {
        columns: [{ key: "nome", label: "Nome" }, "Valor"],
        rows: [{ Valor: 3, nome: "Ana" }],
      },
    } as PageBlock),
  ).toEqual({ columns: ["Nome", "Valor"], rows: [["Ana", "3"]] });
});

test("a version says what changed and who changed it, never an id", () => {
  const version = (n: number, blocks: PageBlock[], extra = {}) =>
    ({
      id: `v${n}`,
      version: n,
      document: { schemaVersion: 1, blocks },
      source: "agent",
      actorId: "vega",
      ...extra,
    }) as unknown as PageVersionRecord;
  const before = version(1, [{ ...table, title: "Faltam" }]);
  expect(versionTitle(say, before, undefined)).toBe("Página criada");
  expect(
    versionTitle(say, version(2, [{ ...merged, title: "Faltam" }]), before),
  ).toBe("Mudou o bloco “Faltam”");
  expect(versionTitle(say, version(3, [], { source: "event" }), before)).toBe(
    "As tarefas do projeto mudaram",
  );
  const names = { me: "eu", agents: new Map([["vega", "Vega"]]) };
  const by = (source: string, actorId: string) =>
    versionAuthor(say, { source: source as never, actorId }, names);
  expect([
    by("agent", "vega"),
    by("agent", "apagado"),
    by("person", "eu"),
    by("person", "outra"),
    by("schedule", "x"),
  ]).toEqual(["Vega", "Um agente", "Você", "Alguém do projeto", "Por horário"]);
  const called = (source: string, actorId: string, actorName: string) =>
    versionAuthor(say, { source: source as never, actorId, actorName }, names);
  expect([
    called("person", "outra", "Marina"),
    called("agent", "apagado", "Joana"),
    called("person", "outra", "outra"),
    called("person", "eu", "Ana"),
  ]).toEqual(["Marina", "Joana", "Alguém do projeto", "Você"]);
});

test("marking two rows asks for a change; only Accept saves it", async () => {
  const calls = serve({
    "POST /api/pages/page-1/edits": {
      editId: "e1",
      blockId: "tarefas",
      baseVersion: 2,
      before: table,
      after: merged,
      summary: "",
      expiresAt: "2026-12-09T00:00:00Z",
    },
    "POST /api/pages/page-1/edits/e1/accept": {
      editId: "e1",
      version: 3,
      page,
      document: page.document,
    },
  });
  const view = draw(<PageBody page={page} />);
  expect(await view.findAllByText("Painel da beta 21")).toHaveLength(1);

  const second = view.getByText("Janela de contexto").closest("tr");
  const third = view.getByText("Conferir três issues").closest("tr");
  if (!second || !third) throw new Error("missing rows");
  fireEvent.keyDown(second, { key: "Enter" });
  await view.findByText("1 linha da tabela");
  fireEvent.keyDown(third, { key: "Enter", shiftKey: true });
  await view.findByText("2 linhas da tabela");

  const field = view.getByPlaceholderText("O que deve mudar?");
  await userEvent.setup({ document }).type(field, "junta as duas");
  fireEvent.submit(field.closest("form") as HTMLFormElement);

  const proposal = await view.findByRole("region", {
    name: "Mudança proposta",
  });
  await within(proposal).findByText(/juntou 2 linhas/);
  const asked = calls.find((call) => call.path.endsWith("/edits"));
  expect(asked?.body).toEqual({
    blockId: "tarefas",
    instruction: "junta as duas",
    selection: { rows: [1, 2] },
  });
  expect(proposal.querySelectorAll("[data-row-state=removed]")).toHaveLength(2);
  expect(proposal.querySelectorAll("[data-row-state=added]")).toHaveLength(1);
  expect(calls.some((call) => call.path.endsWith("/accept"))).toBe(false);

  fireEvent.click(within(proposal).getByText("Ver antes"));
  await waitFor(() =>
    expect(proposal.querySelectorAll("[data-row-state]")).toHaveLength(0),
  );
  fireEvent.click(within(proposal).getByText("Aceitar"));
  await waitFor(() =>
    expect(view.queryByRole("region", { name: "Mudança proposta" })).toBeNull(),
  );
  expect(calls.find((call) => call.path.endsWith("/accept"))?.body).toEqual({
    expectedVersion: 2,
  });
});

test("asking at the foot sends the question to the conversation it opens", async () => {
  serve({
    "POST /api/pages/page-1/ask": {
      channelId: "c9",
      threadId: "th9",
      agentId: "vega",
      pageId: "page-1",
    },
  });
  const view = draw(<PageBody page={page} />);
  const field = (await view.findByLabelText(
    "Pergunte sobre esta página",
  )) as HTMLInputElement;
  // 390 px: the field gives way and the button does not (#774, Sentinel item 3).
  expect(field.className).toContain("min-w-0");
  await userEvent.setup({ document }).type(field, "o que falta?");
  const form = field.closest("form") as HTMLFormElement;
  const send = await view.findByRole("button", { name: "Enviar" });
  expect(send.className).toContain("shrink-0");
  fireEvent.submit(form);
  await view.findByText("conversa aberta");
  const { takeFirstMessage } = await import(
    "@/components/channels/transcript-messages"
  );
  expect(takeFirstMessage("c9")?.text).toContain("o que falta?");
});

test("the history goes back to a version and never prints an id", async () => {
  const versions = [3, 2, 1].map((version) => ({
    id: `v${version}`,
    pageId: "page-1",
    version,
    document: { schemaVersion: 1, blocks: [] },
    authorKind: "agent",
    authorId: "id-cru",
    source: "agent",
    actorId: "id-cru",
    tokensUsed: 1200,
    reason: null,
    createdAt: "2026-12-08T00:00:00Z",
  }));
  const calls = serve({
    "GET /api/pages/page-1/versions": { versions },
    "POST /api/pages/page-1/restore": { page, version: 4 },
  });
  function Harness() {
    const [open, setOpen] = useState(true);
    return (
      <PageHistory
        onOpenChange={setOpen}
        open={open}
        page={{ ...page, currentVersion: 3 }}
      >
        <button type="button">abrir</button>
      </PageHistory>
    );
  }
  const view = draw(<Harness />);
  await view.findByText("Atual");
  expect(document.body.textContent).not.toContain("id-cru");
  expect(document.body.textContent).toMatch(/1,2\smil tokens/);
  const back = view.getAllByText("Restaurar");
  expect(back).toHaveLength(2);
  fireEvent.click(back[0]);
  await waitFor(() =>
    expect(calls.find((call) => call.path.endsWith("/restore"))?.body).toEqual({
      version: 2,
    }),
  );
});

test("the history reaches the versions past the first batch", async () => {
  const versions = (from: number, to: number) =>
    Array.from({ length: from - to + 1 }, (_, index) => ({
      id: `v${from - index}`,
      pageId: "page-1",
      version: from - index,
      document: { schemaVersion: 1, blocks: [] },
      authorKind: "person",
      authorId: "p9",
      source: "person",
      actorId: "p9",
      actorName: "Marina",
      tokensUsed: 0,
      reason: null,
      createdAt: "2026-12-08T00:00:00Z",
    }));
  const calls = serve({
    "GET /api/pages/page-1/versions": {
      versions: versions(60, 11),
      nextBefore: 11,
      hasMore: true,
    },
    "GET /api/pages/page-1/versions?before=11": {
      versions: versions(10, 1),
      nextBefore: null,
      hasMore: false,
    },
  });
  const view = draw(
    <PageHistory
      onOpenChange={() => {}}
      open
      page={{ ...page, currentVersion: 60 }}
    >
      <button type="button">abrir</button>
    </PageHistory>,
  );
  fireEvent.click(await view.findByText("Mostrar versões anteriores"));
  await view.findByText("v11");
  expect(view.queryByText("v10")).toBeNull();
  fireEvent.click(view.getByText("Mostrar versões anteriores"));
  await view.findByText("v1");
  expect(view.getByText("Página criada")).toBeTruthy();
  expect(view.queryByText("Mostrar versões anteriores")).toBeNull();
  expect(document.body.textContent).toContain("Marina");
  expect(calls.some((call) => call.query === "?before=11")).toBe(true);
});

test("the server's live chart and table are drawn as the page draws its own", () => {
  const chart = {
    id: "g",
    component: "Chart",
    props: {
      chartType: "bar",
      xKey: "status",
      series: [{ key: "count", label: "Tarefas" }],
      data: [
        { status: "Em andamento", count: 2 },
        { status: "Concluído", count: 5 },
      ],
    },
  } as unknown as PageBlock;
  expect(plainBars(chart)?.bars).toEqual([
    { label: "Em andamento", value: 2 },
    { label: "Concluído", value: 5 },
  ]);
  expect(
    pageTable({
      id: "t",
      component: "Table",
      props: {
        columns: ["Tarefa", "Responsável", "Status"],
        rows: [["Revisar site", "—", "Em andamento"]],
        rowTaskIds: ["task-1"],
      },
    } as unknown as PageBlock),
  ).toEqual({
    columns: ["Tarefa", "Responsável", "Status"],
    rows: [["Revisar site", "—", "Em andamento"]],
  });
});

test("a draft is moved to the conversation's project; the switch shows only where it works", async () => {
  const calls = serve({
    "GET /api/projects": {
      projects: [
        { id: "p1", name: "Site novo" },
        { id: "p2", name: "Outro" },
      ],
    },
    "POST /api/pages/d1/save": {
      page: { ...page, id: "d1" },
      automationId: null,
    },
  });
  const props = {
    defaultTitle: "Painel",
    defaultProjectId: "p1",
    draftId: "d1",
    onOpenChange: () => {},
    onSaved: () => {},
    open: true,
  };
  const view = draw(<SavePageDialog {...props} document={page.document} />);
  await view.findByText("Site novo");
  expect(view.queryByText("Atualizar quando as tarefas mudarem")).toBeNull();
  fireEvent.click(view.getByText("Salvar"));
  await waitFor(() =>
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({
      title: "Painel",
      projectId: "p1",
      trackTasks: false,
    }),
  );
});

test("live blocks with no tasks yet say so in one line, and the first task replaces it", async () => {
  const blocks = (data: unknown[], rows: string[][]) =>
    [
      {
        id: "s",
        component: "Chart",
        props: {
          chartType: "bar",
          title: "Tarefas por status",
          xKey: "status",
          series: [{ key: "count" }],
          data,
        },
      },
      { id: "t", component: "Table", props: { columns: ["Tarefa"], rows } },
    ] as unknown as PageBlock[];
  const body = (list: PageBlock[]) => (
    <PageBody
      page={{ ...page, document: { schemaVersion: 1, blocks: list } }}
    />
  );
  const empty = draw(body(blocks([], [])));
  await empty.findByText("Tarefas por status");
  expect(empty.getAllByText("Ainda não há nada aqui.")).toHaveLength(2);
  cleanup();
  const full = draw(
    body(blocks([{ status: "A fazer", count: 1 }], [["Revisar a home"]])),
  );
  await full.findByText("Revisar a home");
  expect(full.queryByText("Ainda não há nada aqui.")).toBeNull();
});
