import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "@/i18n";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  type PluginSkill,
  type PluginsPage,
  pluginKeys,
} from "@/lib/plugins/queries";
import { Route as SkillsRoute } from "@/routes/_authed/_app/skills";

/**
 * R12's Skills page: only what the server sends, "Em uso" on top, the catalogue grouped by its nine
 * categories, and the person's own skills apart. A catalogue skill with no category falls into
 * "Outros" rather than a category invented from its title.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const skill = (
  slug: string,
  title: string,
  category: string | null,
  overrides: Partial<PluginSkill> = {},
): PluginSkill => ({
  id: slug,
  slug,
  ownerUserId: null,
  title,
  summary: `${title} em uma linha.`,
  instructions: "",
  origin: "catalogue",
  installedBy: null,
  category,
  license: "MIT",
  sourceUrl: `https://example.com/${slug}`,
  grantedTo: [],
  tools: [],
  ...overrides,
});

const PAGE: PluginsPage = {
  catalogue: [],
  servers: [],
  skills: [
    skill("docx", "Documentos Word", "Documentos"),
    skill("pdf", "PDFs", "Documentos"),
    skill("weekly-review-planning", "Fechamento semanal", "Reuniões"),
    skill("github", "GitHub", "Desenvolvimento", {
      grantedTo: ["bot-1"],
    }),
    skill("sem-categoria", "Sem categoria", null),
    skill("minha", "Minha habilidade", null, {
      origin: "yours",
      ownerUserId: "me",
      license: null,
      sourceUrl: null,
    }),
  ],
  botsMayCallBack: true,
  redirectUri: null,
  composioConfigured: false,
  authorizesPerAction: false,
};

function draw(page: PluginsPage = PAGE) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  client.setQueryData(pluginKeys.page(), page);
  client.setQueryData(authKeys.currentUser(), {
    id: "me",
    email: "me@example.com",
    name: "Me",
    role: "admin",
    onboarding: { step: 0, completedAt: null },
  });
  client.setQueryData(agentKeys.list(false), [
    { id: "bot-1", name: "Agent de teste", mine: true },
  ]);

  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const app = createRoute({
    id: "/_app",
    getParentRoute: () => authed,
    component: Outlet,
  });
  const skills = (
    SkillsRoute as unknown as { update: (options: unknown) => unknown }
  ).update({
    id: "/skills",
    path: "/skills",
    getParentRoute: () => app,
  });
  const stub = (path: string) =>
    createRoute({ getParentRoute: () => app, path, component: () => null });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/skills"] }),
    routeTree: root.addChildren([
      authed.addChildren([
        app.addChildren([
          skills as never,
          stub("/capabilities"),
          stub("/knowledge/memory"),
        ]),
      ]),
    ]),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("opening your own skill offers Edit, and the form can be undone", async () => {
  const view = draw();
  const row = await view.findByTestId("skill-minha");
  const user = userEvent.setup({ document });
  await user.click(within(row).getByText("Minha habilidade"));
  // #208: the skill's own panel, where a person lands after opening it, edits it.
  const edit = await view.findByRole("button", { name: "Edit" });
  await user.click(edit);
  expect(await view.findByRole("heading", { name: "Edit skill" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Cancel" })).toBeTruthy();
});

test("Mine holds what the person has, in groups; Discover holds what they could add", async () => {
  const view = draw();
  // A person who has written a skill lands on Mine, grouped by where each skill comes from.
  expect(
    await view.findByRole("heading", { name: /Created by you/ }),
  ).toBeTruthy();
  expect(
    within(view.getByTestId("skill-minha")).getByText("Minha habilidade"),
  ).toBeTruthy();
  // GitHub is carried by a Bot, so it is Mine too, under the catalogue's group.
  expect(
    view.getByRole("heading", { name: /From Turno and partners/ }),
  ).toBeTruthy();
  expect(view.getByTestId("skill-github")).toBeTruthy();
  expect(view.queryByTestId("skill-docx")).toBeNull();

  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("tab", { name: /Discover/ }));
  expect(
    within(view.getByTestId("skill-docx")).getByText("Documentos Word"),
  ).toBeTruthy();
  expect(view.queryByTestId("skill-github")).toBeNull();
  expect(view.queryByTestId("skill-minha")).toBeNull();
});

test("a catalogue skill opens the agents that carry it, with its licence and source", async () => {
  const view = draw();
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("tab", { name: /Discover/ }));
  const docx = await view.findByTestId("skill-docx");
  within(docx).getByRole("button", { name: "Documentos Word" }).click();
  const panel = await view.findByRole("dialog");
  expect(
    within(panel).getAllByRole("heading", { name: "Documentos Word" }).length,
  ).toBeGreaterThan(0);
  expect(within(panel).getByText("License: MIT")).toBeTruthy();
  expect(
    within(panel).getByRole("link", { name: "View original" }),
  ).toBeTruthy();
  expect(within(panel).getByText("Agent de teste")).toBeTruthy();
});

test("a row does not repeat where it comes from (its group says it), and the agents and /command ride in its tooltip", async () => {
  const view = draw();
  const github = await view.findByTestId("skill-github");
  expect(github.getAttribute("title")).toBe("In 1 agent · /github");
  expect(within(github).queryByText(/from Turno/)).toBeNull();
  expect(
    within(view.getByTestId("skill-minha")).queryByText(/by you/),
  ).toBeNull();
  expect(github.textContent).not.toContain("/github");
});

test("search, filter and sort narrow and order the list", async () => {
  const view = draw();
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("tab", { name: /Discover/ }));
  await view.findByTestId("skill-docx");
  const titles = () =>
    [...view.container.querySelectorAll("[data-testid^=skill-]")].map((row) =>
      row.getAttribute("data-testid"),
    );
  // By name, A to Z.
  expect(titles()).toEqual([
    "skill-docx",
    "skill-weekly-review-planning",
    "skill-pdf",
    "skill-sem-categoria",
  ]);
  await user.type(view.getByRole("textbox", { name: "Search skills" }), "pdf");
  await waitFor(() => expect(titles()).toEqual(["skill-pdf"]));
  await user.clear(view.getByRole("textbox", { name: "Search skills" }));
  await user.type(view.getByRole("textbox", { name: "Search skills" }), "zzzz");
  expect(await view.findByText("Nothing matches “zzzz”.")).toBeTruthy();
});

test("deleting a skill asks first, with the name and no undo", async () => {
  const view = draw();
  const row = await view.findByTestId("skill-minha");
  const user = userEvent.setup({ document });
  await user.click(
    within(row).getByRole("button", { name: "Actions for Minha habilidade" }),
  );
  for (const name of ["Manage", "Edit", "Agents that use it"])
    expect(await view.findByRole("menuitem", { name })).toBeTruthy();
  await user.click(
    await view.findByRole("menuitem", { name: "Remove Minha habilidade" }),
  );
  const dialog = await view.findByRole("dialog");
  expect(within(dialog).getByText("Delete Minha habilidade?")).toBeTruthy();
  expect(within(dialog).getByText("You can't undo this.")).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
});

test("in pt-BR the screen has no English interface", async () => {
  await i18n.changeLanguage("pt-BR");
  try {
    const view = draw();
    expect(
      await view.findByRole("heading", { name: /Criadas por você/ }),
    ).toBeTruthy();
    expect(
      await view.findByRole("heading", { name: /Do Turno e parceiros/ }),
    ).toBeTruthy();
    expect(
      view.getByRole("textbox", { name: "Buscar habilidades" }),
    ).toBeTruthy();
    expect(view.getByRole("tab", { name: "Minhas" })).toBeTruthy();
    expect(view.getByRole("tab", { name: "Descobrir" })).toBeTruthy();
    expect(view.queryByText("Created by you")).toBeNull();
  } finally {
    await i18n.changeLanguage("en");
  }
});
