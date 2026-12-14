import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BoardPage } from "@/components/tasks/board/board-page";
import { Toaster } from "@/components/ui/toast";
import i18n from "@/i18n";
import { authKeys } from "@/lib/auth/queries";
import type { BoardCard } from "@/lib/board/cards";
import { hiddenStatusesStorageKey } from "@/lib/board/filter";
import { settleReactWork } from "./settle-react-work";

/**
 * #788 — Hide status columns on the Tasks board:
 * - Filters > Status hides/shows columns on the board and groups in the list.
 * - Column header menu "Hide column" hides the column directly.
 * - The hidden-columns pill restores every column on click.
 * - Reloading keeps the choice per user in localStorage, while another user sees all columns.
 * - pt-BR renders all new strings in Portuguese without English leaks.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  window.localStorage.clear();
});

const ANA = { kind: "person", id: "pessoa-ana", name: "Ana Souza" } as const;
const ROBO = { kind: "agent", id: "robo", name: "Robô" } as const;

function makeCard(
  patch: Partial<BoardCard> & { n: number; title: string },
): BoardCard {
  const { n, ...rest } = patch;
  return {
    id: `c${n}`,
    code: `TUR-${n}`,
    bodyMd: "",
    status: "backlog",
    priority: "media",
    assignee: null,
    labels: [],
    dueOn: null,
    estimate: null,
    commentCount: 0,
    projectId: null,
    taskId: null,
    taskStatus: null,
    position: n,
    createdAt: "2026-11-01T10:00:00Z",
    updatedAt: "2026-11-01T10:00:00Z",
    ...rest,
  };
}

let activeUser = {
  id: "user-ana",
  email: "ana@example.com",
  name: "Ana",
  role: "user" as const,
};

beforeEach(() => {
  window.localStorage.clear();
  activeUser = {
    id: "user-ana",
    email: "ana@example.com",
    name: "Ana",
    role: "user",
  };
  const cards: BoardCard[] = [
    makeCard({ n: 1, title: "Item backlog", status: "backlog", assignee: ANA }),
    makeCard({ n: 2, title: "Item a fazer", status: "todo", assignee: ROBO }),
    makeCard({
      n: 3,
      title: "Item andamento",
      status: "in_progress",
      assignee: ROBO,
    }),
    makeCard({
      n: 4,
      title: "Item revisao",
      status: "in_review",
      assignee: ANA,
    }),
    makeCard({ n: 5, title: "Item feito", status: "done", assignee: ANA }),
  ];

  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/me") return Response.json({ user: activeUser });
    if (url.pathname === "/api/agents")
      return Response.json({
        agents: [
          {
            id: "robo",
            name: "Robô",
            title: "",
            roleDescription: "",
            avatarSeed: "robo",
            visibility: "private",
            builtIn: true,
          },
        ],
      });
    if (url.pathname === "/api/capabilities")
      return Response.json({ edition: "team" });
    if (url.pathname === "/api/projects")
      return Response.json({ projects: [] });
    if (url.pathname === "/api/board/cards") return Response.json({ cards });
    if (url.pathname === "/api/board/assignees")
      return Response.json({ assignees: [ROBO, ANA] });
    if (url.pathname === "/api/board/labels")
      return Response.json({ labels: [] });
    return Response.json({});
  }) as unknown as typeof fetch;
});

function drawPage(user = activeUser) {
  activeUser = user;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(authKeys.currentUser(), {
    ...user,
    onboarding: { step: 0, completedAt: "2026-01-01T00:00:00.000Z" },
  });
  const rootRoute = createRootRoute();
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/tasks/board",
      component: BoardPage,
      validateSearch: (value: Record<string, unknown>) => value,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/tasks/board"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
      <Toaster />
    </QueryClientProvider>,
  );
}

test("unchecking In review in Filters removes the column from the board and the group from the list", async () => {
  await i18n.changeLanguage("en");
  const view = drawPage();
  const user = userEvent.setup({
    document: view.baseElement.ownerDocument,
    pointerEventsCheck: 0,
  });
  await view.findByText("Item revisao");

  const [filtersButton] = view.getAllByRole("button", { name: /^Filters/ });
  await user.click(filtersButton!);
  await user.hover(await view.findByRole("menuitem", { name: "Status" }));
  fireEvent.click(
    await view.findByRole("menuitemcheckbox", { name: "In review" }),
  );

  await waitFor(() => {
    expect(
      view.container.querySelector('[data-column="in_review"]'),
    ).toBeNull();
  });
  expect(view.queryByText("Item revisao")).toBeNull();

  // Switch to List view: the In review group must also be hidden.
  await user.click(view.getByRole("button", { name: "List" }));
  await waitFor(() => {
    expect(view.queryByText("Item revisao")).toBeNull();
    expect(
      view.container.querySelector('section[data-column="in_review"]'),
    ).toBeNull();
  });
  expect(view.getAllByText("Item a fazer").length).toBeGreaterThan(0);
});

test("Hide column in the column header hides it and the pill restores all columns", async () => {
  await i18n.changeLanguage("en");
  const view = drawPage();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await view.findByText("Item revisao");

  await user.click(
    view.getByRole("button", { name: "Column actions for In review" }),
  );
  await user.click(await view.findByRole("menuitem", { name: "Hide column" }));

  await waitFor(() => {
    expect(
      view.container.querySelector('[data-column="in_review"]'),
    ).toBeNull();
  });
  const [pill] = view.getAllByRole("button", { name: "Show all columns" });
  expect(pill).toBeTruthy();

  await user.click(pill!);
  await waitFor(() => {
    expect(
      view.container.querySelector('[data-column="in_review"]'),
    ).toBeTruthy();
  });
  expect(view.queryByRole("button", { name: "Show all columns" })).toBeNull();
});

test("reloading keeps the hidden columns for the same user, while another user sees all columns", async () => {
  await i18n.changeLanguage("en");
  const first = drawPage(activeUser);
  const user = userEvent.setup({ document: first.baseElement.ownerDocument });
  await first.findByText("Item revisao");

  await user.click(
    first.getByRole("button", { name: "Column actions for In review" }),
  );
  await user.click(await first.findByRole("menuitem", { name: "Hide column" }));
  await waitFor(() => {
    expect(
      window.localStorage.getItem(hiddenStatusesStorageKey("user-ana")),
    ).toContain("in_review");
  });
  first.unmount();

  // Same user reloads -> In review stays hidden
  const reloaded = drawPage(activeUser);
  await reloaded.findByText("Item a fazer");
  expect(
    reloaded.container.querySelector('[data-column="in_review"]'),
  ).toBeNull();
  reloaded.unmount();

  // Different user -> sees all 5 columns
  const other = drawPage({
    id: "user-bia",
    email: "bia@example.com",
    name: "Bia",
    role: "user",
  });
  await other.findByText("Item revisao");
  expect(
    other.container.querySelector('[data-column="in_review"]'),
  ).toBeTruthy();
});

test("pt-BR translates Hide column, hidden columns pill and Status without English leaks", async () => {
  await i18n.changeLanguage("pt-BR");
  try {
    const view = drawPage();
    const user = userEvent.setup({ document: view.baseElement.ownerDocument });
    await view.findByText("Item revisao");

    await user.click(
      view.getByRole("button", { name: "Ações da coluna Em revisão" }),
    );
    const hideItem = await view.findByRole("menuitem", {
      name: "Ocultar coluna",
    });
    expect(hideItem.textContent).toContain("Ocultar coluna");
    await user.click(hideItem);

    await waitFor(() => {
      expect(view.baseElement.textContent).toContain("1 coluna oculta");
    });
    expect(view.baseElement.textContent).not.toContain("Hide column");
    expect(view.baseElement.textContent).not.toContain("hidden columns");
    expect(view.baseElement.textContent).not.toContain("Show all columns");
  } finally {
    await i18n.changeLanguage("en");
  }
});
