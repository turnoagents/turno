import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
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
import { AgentKnowledgePage } from "@/components/knowledge/agent-knowledge-page";
import { KnowledgeBasePage } from "@/components/knowledge/base-page";
import { KnowledgePage } from "@/components/knowledge/knowledge-page";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/*
 * The three Knowledge screens against the server's contract: the personal and company sections,
 * the document states with the translated refusal, the empty and error states, and the agent page
 * read-only for somebody who is not an administrator.
 */

const originalFetch = globalThis.fetch;
let wasServer = true;
let role: "admin" | "user" = "admin";
let bases: unknown[] = [];
let basesFail = false;
let documents: unknown[] = [];
let edition: "team" | "personal" = "team";
/** Set by the DELETE, so the next read of the base answers the 404 a real one answers (#559). */
let baseGone = false;
/** The team's agents and the company collections each one consults (the "Who uses it" bar). */
let teamAgents: { id: string; name: string }[] = [];
let grants: Record<string, string[]> = {};
const grantWrites: { agentId: string; baseIds: string[] }[] = [];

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
  bases = [];
  documents = [];
  basesFail = false;
  baseGone = false;
  role = "admin";
  edition = "team";
  teamAgents = [];
  grants = {};
  grantWrites.length = 0;
});

beforeEach(() => {
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      if (url.pathname === "/api/me") {
        return Response.json({
          user: {
            id: "person-1",
            email: "qa@turno.local",
            name: "QA",
            role,
            onboarding: null,
          },
        });
      }
      if (url.pathname === "/api/capabilities") {
        return Response.json({
          edition,
          intelligence: true,
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: false,
        });
      }
      if (
        url.pathname === "/api/knowledge/bases/b1" &&
        (init?.method ?? "GET") === "DELETE"
      ) {
        baseGone = true;
        return new Response(null, { status: 204 });
      }
      if (url.pathname === "/api/knowledge/bases") {
        if (basesFail) {
          return Response.json(
            { error: { code: "knowledge.internal", message: "failed" } },
            { status: 500 },
          );
        }
        return Response.json({ bases: baseGone ? [] : bases });
      }
      if (url.pathname === "/api/knowledge/bases/b1") {
        if (baseGone) {
          return Response.json(
            { error: { code: "knowledge.base_not_found", message: "gone" } },
            { status: 404 },
          );
        }
        return Response.json({ base: bases[0] });
      }
      if (url.pathname === "/api/knowledge/bases/b1/documents") {
        return Response.json({ documents, nextCursor: null });
      }
      if (url.pathname === "/api/agents") {
        return Response.json({
          agents: teamAgents.map((agent) => ({
            ...agent,
            title: "",
            roleDescription: "",
            avatarSeed: agent.id,
            visibility: "public",
            endpoint: null,
            builtIn: true,
            hasAuth: false,
          })),
        });
      }
      const grant = url.pathname.match(
        /^\/api\/knowledge\/agents\/([^/]+)\/bases$/,
      );
      if (grant && grant[1] !== "assistente") {
        const agentId = decodeURIComponent(grant[1] ?? "");
        if (init?.method === "PUT") {
          const body = JSON.parse(String(init.body)) as { baseIds: string[] };
          grantWrites.push({ agentId, baseIds: body.baseIds });
          grants[agentId] = body.baseIds;
        }
        return Response.json({ baseIds: grants[agentId] ?? [] });
      }
      if (url.pathname === "/api/knowledge/agents/assistente/bases") {
        return Response.json({ baseIds: ["b3"] });
      }
      if (url.pathname === "/api/agents/assistente") {
        return Response.json({
          agent: { id: "assistente", name: "Assistente" },
        });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

function base(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "b1",
    name: "Política de férias",
    description: "Contratos e políticas internas",
    scope: "person",
    role: "owner",
    documents: 24,
    ready: 23,
    failed: 1,
    bytes: 6_200_000,
    embedding: {
      provider: "openai-api",
      model: "text-embedding-3-small",
      dimensions: 1024,
      status: "ready",
      error: null,
    },
    createdAt: "2026-11-08T10:00:00.000Z",
    updatedAt: "2026-11-08T10:00:00.000Z",
    ...overrides,
  };
}

function document(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "d1",
    baseId: "b1",
    sourceType: "upload",
    sourceUrl: null,
    title: "politica-de-ferias-2026.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1_200_000,
    pageCount: 12,
    status: "ready",
    errorCode: null,
    errorMessage: null,
    createdAt: "2026-11-08T10:00:00.000Z",
    updatedAt: "2026-11-08T10:00:00.000Z",
    ...overrides,
  };
}

function draw(path: string) {
  const root = createRootRoute({ component: Outlet });
  const settings = createRoute({
    getParentRoute: () => root,
    path: "/settings",
    component: Outlet,
  });
  const knowledge = createRoute({
    getParentRoute: () => settings,
    path: "/knowledge",
    component: KnowledgePage,
  });
  const oneBase = createRoute({
    getParentRoute: () => settings,
    path: "/knowledge/$baseId",
    component: () => <KnowledgeBasePage baseId="b1" />,
  });
  const ai = createRoute({
    getParentRoute: () => settings,
    path: "/ai",
    component: () => <p>IA</p>,
  });
  const admin = createRoute({
    getParentRoute: () => root,
    path: "/admin",
    component: Outlet,
  });
  const providers = createRoute({
    getParentRoute: () => admin,
    path: "/providers",
    component: () => <p>Contas</p>,
  });
  const bot = createRoute({
    getParentRoute: () => root,
    path: "/bots/$agentId",
    component: Outlet,
  });
  const botProfile = createRoute({
    getParentRoute: () => bot,
    path: "/",
    component: () => <p>Agente</p>,
  });
  const botKnowledge = createRoute({
    getParentRoute: () => bot,
    path: "/knowledge",
    component: () => <AgentKnowledgePage agentId="assistente" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      settings.addChildren([knowledge, oneBase, ai]),
      admin.addChildren([providers]),
      bot.addChildren([botProfile, botKnowledge]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/*
 * Documentos as the CEO approved it (Figma 162:376268): the page's sentence stays in the header,
 * Documentos · Memórias sit on top of the rail, the collections are listed under them and the open
 * collection is a table beside them. The screen says "coleção", as the Figma does.
 */
test("Documents opens in the shell: the page's sentence on top, the switch on the rail", async () => {
  bases = [];
  const view = draw("/settings/knowledge");

  await view.findByRole("heading", { name: "Conhecimento", level: 1 });
  const header = view.container.querySelector("[data-slot=page-header]");
  expect(header?.textContent).toContain(
    "O que seus agentes sabem, em um só lugar.",
  );
  const rail = view.getByTestId("knowledge-shell").querySelector("aside");
  // the rail's copy; a phone draws the same switch above the list instead
  const [switcher] = await view.findAllByRole("group", {
    name: "Conhecimento",
  });
  expect(rail?.contains(switcher)).toBe(true);
  expect(
    within(switcher)
      .getByRole("button", { name: "Documentos" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
});

test("the personal edition keeps Memórias beside Documentos", async () => {
  edition = "personal";
  bases = [];
  const view = draw("/settings/knowledge");

  // the rail's copy; a phone draws the same switch above the list instead
  const [switcher] = await view.findAllByRole("group", {
    name: "Conhecimento",
  });
  // Memory is kept in the deployment's own tables there too (#547), so Memórias is offered.
  expect(
    within(switcher).getByRole("button", { name: "Memórias" }),
  ).toBeTruthy();
});

test("the rail lists the person's collections and, for an administrator, the company's", async () => {
  bases = [
    base(),
    base({
      id: "b3",
      name: "Contratos 2026",
      scope: "company",
      role: "admin",
      documents: 340,
      ready: 340,
      failed: 0,
    }),
  ];
  const view = draw("/settings/knowledge");

  const rail = await view.findByRole("navigation", { name: "Coleções" });
  await within(rail).findByText("Coleções da empresa");
  expect(within(rail).getByText("Coleções pessoais")).toBeTruthy();
  expect(within(rail).getByText("Política de férias")).toBeTruthy();
  expect(within(rail).getByText("Contratos 2026")).toBeTruthy();
  expect(within(rail).getByText("340")).toBeTruthy();
  // The screen is Portuguese, not the English the source writes.
  expect(view.queryByText("Company collections")).toBeNull();
  expect(view.queryByText("New collection")).toBeNull();
});

test("the company collections are hidden from somebody who is not an administrator", async () => {
  role = "user";
  bases = [
    base(),
    base({
      id: "b3",
      name: "Contratos 2026",
      scope: "company",
      role: "member",
    }),
  ];
  const view = draw("/settings/knowledge");

  const rail = await view.findByRole("navigation", { name: "Coleções" });
  await within(rail).findByText("Política de férias");
  expect(view.queryByText("Coleções da empresa")).toBeNull();
  expect(view.queryByText("Contratos 2026")).toBeNull();
});

test("an empty list says what a collection is and offers the first one", async () => {
  bases = [];
  const view = draw("/settings/knowledge");

  await view.findByText("Nenhuma coleção ainda");
  expect(
    view.getAllByRole("button", { name: /Nova coleção/ }).length,
  ).toBeGreaterThan(0);
  expect(view.getByText(/Uma coleção é uma pasta/)).toBeTruthy();
});

test("a failed list says it failed and offers to ask again", async () => {
  basesFail = true;
  const view = draw("/settings/knowledge");

  await view.findByText("Não foi possível carregar suas coleções");
  expect(view.getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
});

test("a collection is a table: the failed document says why, in Portuguese", async () => {
  bases = [base()];
  documents = [
    document(),
    document({
      id: "d2",
      title: "politica-ferias-2024-escaneada.pdf",
      status: "failed",
      errorCode: "document_no_text",
      errorMessage: "no text",
    }),
  ];
  const view = draw("/settings/knowledge/b1");

  await view.findByRole("heading", { name: /Política de férias/, level: 2 });
  const table = await view.findByRole("table", { name: "Documentos" });
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual(["Nome", "Origem", "Páginas", "Tamanho", "Adicionado", "Ações"]);
  expect(view.getAllByTestId("knowledge-document-row")).toHaveLength(2);
  // a ready document carries no chip, as in the Figma; the failed one says so and why
  expect(view.queryByText("Pronta")).toBeNull();
  await view.findByText("Não deu");
  expect(
    view.getByText(
      "Este PDF é uma imagem, sem texto para ler. O Turno ainda não lê digitalizações.",
    ),
  ).toBeTruthy();
  expect(view.getByRole("button", { name: "Enviar documentos" })).toBeTruthy();
  expect(view.getByText("Tentar de novo")).toBeTruthy();
});

test("a member reads the collection without the controls that change it", async () => {
  bases = [base({ role: "member", scope: "company" })];
  documents = [document()];
  const view = draw("/settings/knowledge/b1");

  await view.findByText(
    "Você pode consultar esta coleção. Só o dono ou um administrador envia ou apaga documentos.",
  );
  expect(view.queryByRole("button", { name: "Enviar documentos" })).toBeNull();
  expect(
    view.getByRole("button", { name: "Mais ações desta coleção" }),
  ).toBeTruthy();
});

test("the agent page is read-only for somebody who is not an administrator", async () => {
  role = "user";
  bases = [
    base({
      id: "b3",
      name: "Contratos 2026",
      scope: "company",
      role: "member",
    }),
  ];
  const view = draw("/bots/assistente/knowledge");

  await view.findByRole("heading", {
    name: "Conhecimento do Assistente",
    level: 1,
  });
  const check = await view.findByRole("checkbox", {
    name: "Liberar Contratos 2026 para este agente",
  });
  await waitFor(() =>
    expect(
      check.hasAttribute("disabled") ||
        check.getAttribute("aria-disabled") === "true" ||
        check.hasAttribute("data-disabled"),
    ).toBe(true),
  );
  expect(
    view.getByText(
      "Só um administrador libera coleções da empresa para este agente. A coleção ligada também chega a quem conversa pelo site ou pelo WhatsApp. Peça a um administrador se precisar de outra.",
    ),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Salvar" })).toBeNull();
});

test("deleting a base returns to Documents instead of staying on the gone one (#559)", async () => {
  bases = [base()];
  const root = createRootRoute({ component: Outlet });
  const knowledge = createRoute({
    getParentRoute: () => root,
    path: "/knowledge",
    component: Outlet,
  });
  const documents = createRoute({
    getParentRoute: () => knowledge,
    path: "documents",
    component: KnowledgePage,
  });
  const oneBase = createRoute({
    getParentRoute: () => knowledge,
    path: "documents/$baseId",
    component: () => <KnowledgeBasePage baseId="b1" />,
  });
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: ["/knowledge/documents/b1"],
    }),
    routeTree: root.addChildren([knowledge.addChildren([documents, oneBase])]),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findAllByText("Política de férias");
  fireEvent.click(
    view.getByRole("button", { name: "Mais ações desta coleção" }),
  );
  fireEvent.click(await view.findByText("Apagar coleção"));
  const dialog = await view.findByRole("dialog");
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Apagar coleção" }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/knowledge/documents"),
  );
  expect(view.queryByText("Esta coleção não existe mais.")).toBeNull();
});

test("a base that no longer exists returns to Documents instead of the gone page (#559)", async () => {
  baseGone = true;
  const root = createRootRoute({ component: Outlet });
  const knowledge = createRoute({
    getParentRoute: () => root,
    path: "/knowledge",
    component: Outlet,
  });
  const documents = createRoute({
    getParentRoute: () => knowledge,
    path: "documents",
    component: KnowledgePage,
  });
  const oneBase = createRoute({
    getParentRoute: () => knowledge,
    path: "documents/$baseId",
    component: () => <KnowledgeBasePage baseId="b1" />,
  });
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: ["/knowledge/documents/b1"],
    }),
    routeTree: root.addChildren([knowledge.addChildren([documents, oneBase])]),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/knowledge/documents"),
  );
  expect(view.queryByText("Esta coleção não existe mais.")).toBeNull();
});

/*
 * The "Who uses it" bar (Figma 190:357232, cases 231:404805): the sentence comes from which agents
 * hold the collection, names are never cut, three by name and then "and N more", and with nobody
 * the link becomes "Escolher agentes".
 */
const companyBase = () =>
  base({ scope: "company", role: "admin", documents: 2, ready: 2, failed: 0 });

test("the bar names up to three agents that consult a company collection", async () => {
  bases = [companyBase()];
  teamAgents = [
    { id: "atlas", name: "Atlas" },
    { id: "vega", name: "Vega" },
    { id: "ledger", name: "Ledger" },
    { id: "nexus", name: "Nexus" },
  ];
  grants = { atlas: ["b1"], vega: ["b1"], ledger: ["b1", "b9"] };
  const view = draw("/settings/knowledge/b1");

  const bar = await view.findByTestId("knowledge-who-consults");
  await waitFor(() =>
    expect(bar.textContent).toContain(
      "Só Atlas, Vega e Ledger consultam esta coleção e citam a fonte.",
    ),
  );
  expect(within(bar).getByRole("button", { name: "Mudar" })).toBeTruthy();
});

test("every agent, more than three, or nobody: the bar says so", async () => {
  bases = [companyBase()];
  teamAgents = ["Atlas", "Vega", "Ledger", "Nexus", "Prisma"].map((name) => ({
    id: name.toLowerCase(),
    name,
  }));
  grants = Object.fromEntries(teamAgents.map((agent) => [agent.id, ["b1"]]));
  const all = draw("/settings/knowledge/b1");
  await all.findByText(
    "Todos os agentes da equipe consultam esta coleção e citam a fonte.",
  );
  cleanup();

  grants.prisma = [];
  const more = draw("/settings/knowledge/b1");
  await more.findByText(
    "Atlas, Vega, Ledger e mais 1 agentes consultam esta coleção e citam a fonte.",
  );
  cleanup();

  grants = {};
  const none = draw("/settings/knowledge/b1");
  const bar = await none.findByTestId("knowledge-who-consults");
  await within(bar).findByText(
    "Nenhum agente consulta esta coleção. Os documentos ficam guardados, mas não entram nas respostas.",
  );
  expect(
    within(bar).getByRole("button", { name: "Escolher agentes" }),
  ).toBeTruthy();
});

test("choosing agents adds the collection to each one, keeping the others it had", async () => {
  bases = [companyBase()];
  teamAgents = [
    { id: "atlas", name: "Atlas" },
    { id: "vega", name: "Vega" },
  ];
  grants = { vega: ["b9"] };
  const view = draw("/settings/knowledge/b1");

  const bar = await view.findByTestId("knowledge-who-consults");
  fireEvent.click(
    await within(bar).findByRole("button", { name: "Escolher agentes" }),
  );
  const dialog = await view.findByRole("dialog");
  // the row is the label: a click on the name ticks the box
  fireEvent.click(within(dialog).getByText("Vega"));
  expect(
    within(dialog)
      .getByRole("checkbox", { name: /Vega/ })
      .getAttribute("aria-checked"),
  ).toBe("true");
  fireEvent.click(within(dialog).getByRole("button", { name: "Salvar" }));
  await waitFor(() =>
    expect(grantWrites).toEqual([{ agentId: "vega", baseIds: ["b9", "b1"] }]),
  );
});

test("a personal collection says only the person's own agents read it", async () => {
  bases = [base()];
  const view = draw("/settings/knowledge/b1");

  const bar = await view.findByTestId("knowledge-who-consults");
  expect(bar.textContent).toBe(
    "Coleção pessoal: só os agentes das suas conversas consultam. Ninguém mais da equipe vê.",
  );
  expect(within(bar).queryByRole("button")).toBeNull();
});
