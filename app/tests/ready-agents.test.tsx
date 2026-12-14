import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import {
  appLabel,
  areaOf,
  areasWith,
  matchesSearch,
} from "@/components/agents/ready/areas";
import { ReadyAgents } from "@/components/agents/ready/ready-agents";
import { hasInstalled, longDay } from "@/components/agents/ready/template-page";
import { TemplateStatsRow } from "@/components/agents/ready/template-stats";
import {
  type AgentTemplate,
  agentTemplatesQueryOptions,
  templateLocale,
} from "@/lib/agents/templates";
import { settleReactWork } from "./settle-react-work";

/**
 * "Agentes prontos" (#246): the areas and what the search matches, a card that previews and goes
 * back, the install and rating line in its two states, and the rule for "Added". The pictures and
 * the whole flow are the e2e's; this is what can be pinned without a server.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function template(
  patch: Partial<AgentTemplate> & { id: string },
): AgentTemplate {
  return {
    name: patch.id,
    title: "",
    roleDescription: "Faz uma coisa.",
    avatarSeed: "x",
    apps: ["gmail-mcp"],
    routine: "Todo dia",
    area: "sales",
    sample: [
      { app: "gmail-mcp", text: "Leu 5 e-mails" },
      { text: "Pensou" },
      { app: "gmail-mcp", text: "Deixou rascunhos" },
    ],
    ...patch,
  };
}

const LIST = [
  template({ id: "comercial", name: "Comercial", area: "sales" }),
  template({
    id: "suporte",
    name: "Suporte",
    area: "support",
    apps: ["linear"],
  }),
  template({ id: "atendimento", name: "Atendimento", area: "support" }),
  template({ id: "sem-area", name: "Sem área", area: null }),
];

test("the areas come in the screen's order, only the ones that have an agent, with 'Other' last", () => {
  expect(areasWith(LIST)).toEqual(["sales", "support", "other"]);
  expect(areaOf(template({ id: "x", area: "area-nova" }))).toBe("other");
  expect(areaOf(template({ id: "x", area: null }))).toBe("other");
});

test("the search matches the name, what it does and the apps it works in, by their names", () => {
  const financeiro = template({
    id: "financeiro",
    name: "Financeiro",
    roleDescription: "Prepara cobranças.",
    apps: ["google-sheets", "gmail-mcp"],
  });
  expect(matchesSearch(financeiro, "financ")).toBe(true);
  expect(matchesSearch(financeiro, "cobran")).toBe(true);
  // "gmail-mcp" is Gmail to a person; "sheets" is part of "Google Sheets".
  expect(matchesSearch(financeiro, "gmail")).toBe(true);
  expect(matchesSearch(financeiro, "sheets")).toBe(true);
  expect(matchesSearch(financeiro, "hubspot")).toBe(false);
  expect(matchesSearch(financeiro, "   ")).toBe(true);
  expect(appLabel("github-mcp")).toBe("GitHub");
  expect(appLabel("intercom-mcp")).toBe("Intercom");
});

function drawn(children: React.ReactNode) {
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        component: () => <>{children}</>,
        getParentRoute: () => root,
        path: "/",
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the card shows the example run on Preview and goes back, and a search leaves no tab selected", async () => {
  const original = global.fetch;
  global.fetch = (async () =>
    Response.json({ templates: LIST })) as unknown as typeof fetch;
  try {
    const view = drawn(<ReadyAgents />);
    const tabs = await view.findAllByRole("tab");
    expect(tabs.map((entry) => entry.textContent)).toEqual([
      "Sales",
      "Support",
      "Other",
    ]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    const card = (await view.findByText("Comercial")).closest("article");
    expect(card?.getAttribute("data-view")).toBe("card");
    fireEvent.click(
      within(card as HTMLElement).getByRole("button", { name: "Preview" }),
    );
    const preview = view.container.querySelector('[data-view="preview"]');
    expect(preview?.textContent).toContain("Example");
    expect(preview?.querySelectorAll("ol > li")).toHaveLength(3);
    fireEvent.click(
      within(preview as HTMLElement).getByRole("button", { name: "Back" }),
    );
    expect(view.container.querySelector('[data-view="card"]')).toBeTruthy();

    const user = userEvent.setup({ document: view.baseElement.ownerDocument });
    await user.type(
      view.getByPlaceholderText("Search agents or apps"),
      "linear",
    );
    await waitFor(() =>
      expect(view.container.querySelectorAll("article")).toHaveLength(1),
    );
    expect(view.container.querySelector("article h3")?.textContent).toBe(
      "Suporte",
    );
    expect(view.container.querySelectorAll("article")).toHaveLength(1);
    for (const entry of view.getAllByRole("tab"))
      expect(entry.getAttribute("aria-selected")).toBe("false");
  } finally {
    global.fetch = original;
  }
});

test("a card whose template has no example run has no Preview button", async () => {
  const original = global.fetch;
  global.fetch = (async () =>
    Response.json({
      templates: [
        template({ id: "sem-exemplo", name: "Sem exemplo", sample: [] }),
      ],
    })) as unknown as typeof fetch;
  try {
    const view = drawn(<ReadyAgents />);
    await view.findByText("Sem exemplo");
    expect(view.queryByRole("button", { name: "Preview" })).toBeNull();
    expect(view.getByRole("button", { name: "Install" })).toBeTruthy();
  } finally {
    global.fetch = original;
  }
});

test("the stats line: nothing while the server sends none; installs only when nobody has rated; both when someone has", () => {
  // Off: the server sends no `stats`, so the card has no row at all, not a zero.
  const off = render(<TemplateStatsRow stats={undefined} />);
  expect(off.container.innerHTML).toBe("");
  off.unmount();

  // On, nobody has rated: the install count shows and the star does not.
  const unrated = render(
    <TemplateStatsRow stats={{ installs: 18200, rating: null }} />,
  );
  expect(unrated.container.textContent).toContain("18.2K");
  expect(
    unrated.container.querySelector("svg.tabler-icon-star-filled"),
  ).toBeNull();
  unrated.unmount();

  // On, with a rating: the star and the average show too.
  const rated = render(
    <TemplateStatsRow
      stats={{ installs: 3, rating: { average: 4.9, count: 12 } }}
    />,
  );
  expect(rated.container.textContent).toContain("4.9");
  expect(
    rated.container.querySelector("svg.tabler-icon-star-filled"),
  ).toBeTruthy();
});

test("a template counts as added when the person has an agent the install would have named", () => {
  const comercial = { name: "Comercial" };
  expect(hasInstalled(comercial, ["Assistente"])).toBe(false);
  expect(hasInstalled(comercial, ["Comercial"])).toBe(true);
  expect(hasInstalled(comercial, ["Comercial 2"])).toBe(true);
  // A name that only starts like it is another agent.
  expect(hasInstalled(comercial, ["Comercial do Sul", "Meu Comercial"])).toBe(
    false,
  );
  // The template's name is text, not a pattern.
  expect(hasInstalled({ name: "QA (e Testes)" }, ["QA (e Testes) 3"])).toBe(
    true,
  );
});

test("the sheet's day is written in the person's language", () => {
  expect(longDay("2026-11-13", "pt-BR")).toMatch(/13/);
  expect(longDay("2026-11-13", "pt-BR")).toMatch(/2026/);
});

test("the cards are asked for in the language of the screen, and each language has its own cache", async () => {
  expect(templateLocale("en")).toBe("en");
  expect(templateLocale("en-GB")).toBe("en");
  expect(templateLocale("pt-BR")).toBe("pt-BR");
  expect(templateLocale(undefined)).toBe("pt-BR");
  expect(agentTemplatesQueryOptions("en").queryKey).not.toEqual(
    agentTemplatesQueryOptions("pt-BR").queryKey,
  );
  const original = global.fetch;
  const urls: string[] = [];
  global.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return Response.json({ templates: [] });
  }) as unknown as typeof fetch;
  try {
    for (const language of ["en", "pt-BR"]) {
      const options = agentTemplatesQueryOptions(language);
      await (options.queryFn as (context: unknown) => Promise<unknown>)({});
    }
    expect(urls[0]).toContain("/api/agents/templates?locale=en");
    expect(urls[1]).toContain("/api/agents/templates?locale=pt-BR");
  } finally {
    global.fetch = original;
  }
});
