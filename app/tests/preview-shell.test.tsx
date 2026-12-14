import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "../src/i18n";
import { deploymentKeys } from "../src/lib/deployment/queries";
import { PreviewApp } from "../src/preview/preview";
import { queryClient } from "../src/query-client";

/*
 * The site's app preview (#313): its shell is the new sidebar of the app (#300), drawn static. The
 * old 64px icon rail and the large agent rows are gone; the phone's drawer is the same sidebar.
 */
beforeAll(() => {
  GlobalRegistrator.register();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: false,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "personal",
    transcription: false,
    voice: false,
    projects: false,
    agentAvatar: true,
  });
});
afterEach(async () => {
  cleanup();
  // Back to the suite's language: bun walks every file in one process.
  await i18n.changeLanguage("en");
});
afterAll(() => GlobalRegistrator.unregister());

function draw() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <PreviewApp />
    </QueryClientProvider>,
  );
  return {
    view,
    user: userEvent.setup({ document: view.baseElement.ownerDocument }),
  };
}

test("the shell is the workspace sidebar: places, spaces, agents, people and the account, with no icon rail", async () => {
  await i18n.changeLanguage("pt-BR");
  const { view } = draw();
  const sidebar = view.getByTestId("ws-sidebar");
  for (const place of [
    "Início",
    "Tarefas",
    "Rotinas",
    "Calendário",
    "Arquivos",
    "Conexões",
  ])
    expect(sidebar.textContent).toContain(place);
  for (const label of ["Espaços", "Agentes", "Pessoas"])
    expect(sidebar.textContent).toContain(label);
  /*
   * Nina is the research agent (#457): the sources' logos are best captured on a conversation whose
   * turn is a search answer, and she is a fixture of the preview like the other five.
   */
  expect(
    view.getAllByTestId("preview-agent").map((row) => row.textContent),
  ).toEqual([
    expect.stringContaining("Lia"),
    expect.stringContaining("Ana"),
    expect.stringContaining("Bruno"),
    expect.stringContaining("Clara"),
    expect.stringContaining("Davi"),
    expect.stringContaining("Nina"),
  ]);
  // The 64px rail of icons (an aside named "Navegação") is gone.
  expect(view.queryByLabelText("Navegação")).toBeNull();
  expect(view.getByTestId("ws-bell-count").textContent).toBe("2");
});

test("an agent row opens that conversation, and the header reads Agents › name", async () => {
  await i18n.changeLanguage("pt-BR");
  const { view, user } = draw();
  const header = view.container.querySelector("header") as HTMLElement;
  expect(header.textContent).toContain("Lia");
  const ana = view.getAllByTestId("preview-agent")[1] as HTMLElement;
  await user.click(ana);
  expect(header.textContent).toContain("Agentes");
  expect(header.textContent).toContain("›");
  expect(header.textContent).toContain("Ana");
  expect(ana.getAttribute("aria-current")).toBe("page");
});

test("Tasks and Routines still change the view", async () => {
  await i18n.changeLanguage("pt-BR");
  const { view, user } = draw();
  await user.click(view.getByRole("button", { name: "Rotinas" }));
  expect(view.getByText("Cobrança semanal")).toBeTruthy();
  await user.click(view.getByRole("button", { name: "Tarefas" }));
  expect(view.getByText("Precisa de você")).toBeTruthy();
});

test("the phone's drawer is the same sidebar", async () => {
  await i18n.changeLanguage("pt-BR");
  const { view, user } = draw();
  expect(view.queryByTestId("preview-drawer")).toBeNull();
  await user.click(view.getByRole("button", { name: "Abrir navegação" }));
  const drawer = view.getByTestId("preview-drawer");
  expect(drawer.querySelector('[data-testid="ws-sidebar"]')).not.toBeNull();
  expect(drawer.textContent).toContain("Davi");
});

test("in English the shell and the fixtures follow the page", async () => {
  await i18n.changeLanguage("en");
  const { view } = draw();
  const sidebar = view.getByTestId("ws-sidebar");
  for (const word of [
    "Home",
    "Tasks",
    "Routines",
    "Calendar",
    "Files",
    "Plugins",
    "Spaces",
    "Agents",
    "People",
  ])
    expect(sidebar.textContent).toContain(word);
  expect(view.container.textContent).toContain("Lead");
  expect(view.container.textContent).not.toContain("Líder");
});
