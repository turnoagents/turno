import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ProjectRow } from "@/components/projects/projects-list";
import i18n from "@/i18n";
import type { ProjectSummary } from "@/lib/projects/queries";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(() => GlobalRegistrator.unregister());

function project(overrides: Partial<ProjectSummary>): ProjectSummary {
  return {
    id: "p1",
    name: "Projeto",
    icon: null,
    description: "",
    owner: null,
    agentCount: 1,
    channelCount: 1,
    fileCount: 1,
    lastActivityAt: null,
    canManage: false,
    ...overrides,
  };
}

function draw() {
  const root = createRootRoute({ component: Outlet });
  const index = createRoute({
    path: "/projects",
    getParentRoute: () => root,
    component: () => (
      <div>
        <ProjectRow project={project({ id: "one" })} />
        <ProjectRow
          project={project({
            id: "two",
            agentCount: 2,
            channelCount: 2,
            fileCount: 2,
          })}
        />
      </div>
    ),
  });
  const detail = createRoute({
    path: "/projects/$projectId",
    getParentRoute: () => root,
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([index, detail]),
    history: createMemoryHistory({ initialEntries: ["/projects"] }),
  });
  return render(<RouterProvider router={router as never} />);
}

test("the project counters use the singular and the plural", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = draw();
  expect(
    await view.findByText("1 agente · 1 conversa · 1 arquivo"),
  ).toBeTruthy();
  expect(
    await view.findByText("2 agentes · 2 conversas · 2 arquivos"),
  ).toBeTruthy();
  expect(view.queryByText(/1 agentes/)).toBeNull();
  expect(view.queryByText(/1 conversas/)).toBeNull();
});

test("the same counters are plural in English", async () => {
  await i18n.changeLanguage("en");
  const view = draw();
  expect(
    await view.findByText("1 agent · 1 conversation · 1 file"),
  ).toBeTruthy();
  expect(
    await view.findByText("2 agents · 2 conversations · 2 files"),
  ).toBeTruthy();
});

test("the project actions open the menu instead of the project (#559)", async () => {
  const root = createRootRoute({ component: Outlet });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/projects",
    component: () => (
      <ProjectRow
        onDelete={() => undefined}
        onEdit={() => undefined}
        project={project({ id: "one", canManage: true })}
      />
    ),
  });
  const detail = createRoute({
    getParentRoute: () => root,
    path: "/projects/$projectId",
    component: () => <p>Project page</p>,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/projects"] }),
    routeTree: root.addChildren([list, detail]),
  });
  const view = render(<RouterProvider router={router as never} />);
  await view.findByText("Projeto");
  fireEvent.click(
    view.getByRole("button", { name: "Project actions for Projeto" }),
  );
  expect(await view.findByRole("menu")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/projects");
});
