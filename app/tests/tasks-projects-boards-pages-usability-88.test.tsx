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
import { BoardPanel } from "@/components/boards/board-panel";
import { ProjectPage } from "@/components/projects/project-page";
import { ProjectsPage } from "@/components/projects/projects-page";
import { isOverdue } from "@/components/tasks/board/board-card";
import { BoardView } from "@/components/tasks/board/board-view";
import { NewTaskPanel } from "@/components/tasks/board/new-task-panel";
import { TaskRow } from "@/components/tasks/task-row";
import { Toaster } from "@/components/ui/toast";
import i18n from "@/i18n";
import type { BoardCard as BoardCardData } from "@/lib/board/cards";
import { emptyBoardFilters } from "@/lib/board/filter";
import type { ProjectDetail } from "@/lib/projects/queries";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

function withProviders(node: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        {node}
        <Toaster />
      </QueryClientProvider>,
    ),
  };
}

function withRouter(node: React.ReactNode, initialEntry = "/") {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const rootRoute = createRootRoute();
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <>{node}</>,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: () => <div>Channel</div>,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
      <Toaster />
    </QueryClientProvider>,
  );
}

test("ProjectPage Pages tab shows LoadError and retries when pages fail to load", async () => {
  let pageRequests = 0;

  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.includes("/channels")) {
      return Response.json({ channels: [] });
    }
    if (url.pathname.includes("/pages")) {
      pageRequests += 1;
      if (pageRequests === 1) {
        return new Response("bad request", { status: 400 });
      }
      return Response.json({ pages: [] });
    }
    if (url.pathname.includes("/boards")) return Response.json({ boards: [] });
    if (url.pathname.includes("/members")) {
      return Response.json({ members: [], canManage: true });
    }
    if (url.pathname.includes("/files")) return Response.json({ files: [] });
    return Response.json({});
  }) as unknown as typeof fetch;

  const project: ProjectDetail = {
    id: "proj-1",
    name: "Turno Core",
    icon: null,
    description: "",
    owner: null,
    agentCount: 1,
    channelCount: 0,
    fileCount: 0,
    lastActivityAt: null,
    instructions: "",
    canManage: true,
    agents: [
      {
        id: "ag-1",
        name: "Helper",
        title: "Assistant",
        avatarSeed: "helper",
        avatarImageUrl: null,
      },
    ],
  };

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rootRoute = createRootRoute();
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/projects/$projectId",
      component: () => <ProjectPage initialTab="pages" project={project} />,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/projects",
      component: () => <div>Projects list</div>,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/projects/proj-1"] }),
  });

  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
      <Toaster />
    </QueryClientProvider>,
  );

  expect(
    await view.findByText("Couldn't load this project's pages."),
  ).toBeTruthy();
  const retryBtn = await view.findByRole("button", { name: "Retry" });
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await user.click(retryBtn);

  await waitFor(() => {
    expect(pageRequests).toBeGreaterThanOrEqual(2);
  });
});

test("NewTaskPanel preserves pt-BR formatted dueOn on re-blur and isOverdue uses local date", async () => {
  await i18n.changeLanguage("pt-BR");
  try {
    global.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/agents") return Response.json({ agents: [] });
      if (url.pathname === "/api/board/assignees")
        return Response.json({ assignees: [] });
      if (url.pathname === "/api/board/labels")
        return Response.json({ labels: [] });
      if (url.pathname === "/api/projects")
        return Response.json({ projects: [] });
      return Response.json({});
    }) as unknown as typeof fetch;

    const view = withProviders(
      <NewTaskPanel
        assignees={[]}
        labels={[]}
        onOpenChange={() => {}}
        open={true}
        projectId={null}
        status="todo"
      />,
    );

    const dueInput = (await view.findByLabelText("Prazo")) as HTMLInputElement;
    expect(dueInput.placeholder).toBe("dd/mm/aaaa");

    fireEvent.change(dueInput, { target: { value: "25/12/2026" } });
    fireEvent.blur(dueInput);
    expect(dueInput.value).toBe("25/12/2026");

    // Re-blurring the already-formatted pt-BR value must NOT clear it
    fireEvent.blur(dueInput);
    expect(dueInput.value).toBe("25/12/2026");
  } finally {
    await i18n.changeLanguage("en");
  }

  // BoardCard local date check: today should NOT be overdue, yesterday SHOULD be overdue
  const now = new Date(2026, 11, 10, 23, 30, 0);
  const localToday = "2026-12-10";
  const localYesterday = "2026-12-09";

  const baseCard: BoardCardData = {
    id: "card-1",
    code: "TUR-1",
    title: "Check date",
    bodyMd: "",
    status: "todo",
    priority: "media",
    assignee: null,
    labels: [],
    dueOn: localToday,
    estimate: null,
    commentCount: 0,
    projectId: null,
    taskId: null,
    taskStatus: null,
    position: 1,
    createdAt: "2026-11-01T10:00:00Z",
    updatedAt: "2026-11-01T10:00:00Z",
  };

  expect(isOverdue(baseCard, now)).toBe(false);
  expect(isOverdue({ ...baseCard, dueOn: localYesterday }, now)).toBe(true);
});

test("ProjectsPage shows LoadError on capabilities failure instead of ProjectsSoonPage", async () => {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/capabilities") {
      return new Response(JSON.stringify({ message: "Server unavailable" }), {
        status: 500,
      });
    }
    return Response.json({});
  }) as unknown as typeof fetch;

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rootRoute = createRootRoute();
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/projects",
      component: ProjectsPage,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/projects"] }),
  });

  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );

  expect(await view.findByRole("alert")).toBeTruthy();
  expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(view.queryByText("Coming soon")).toBeNull();
});

test("BoardView shows LoadError with Retry when board cards fail to load", async () => {
  let attempts = 0;
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/agents") return Response.json({ agents: [] });
    if (url.pathname === "/api/board/assignees")
      return Response.json({ assignees: [] });
    if (url.pathname === "/api/board/labels")
      return Response.json({ labels: [] });
    if (url.pathname === "/api/projects")
      return Response.json({ projects: [] });
    if (url.pathname === "/api/board/cards") {
      attempts += 1;
      if (attempts === 1) {
        return new Response(JSON.stringify({ message: "Failed to load" }), {
          status: 500,
        });
      }
      return Response.json({ cards: [] });
    }
    return Response.json({});
  }) as unknown as typeof fetch;

  const view = withRouter(
    <BoardView filters={emptyBoardFilters()} onFiltersChange={() => {}} />,
  );

  const retryBtn = await view.findByRole("button", { name: "Retry" });
  expect(retryBtn).toBeTruthy();

  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await user.click(retryBtn);

  await waitFor(() => {
    expect(attempts).toBeGreaterThanOrEqual(2);
  });
});

test("BoardPanel shows LoadError on board load error and TaskRow renders pt-BR translations", async () => {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.startsWith("/api/boards/")) {
      return new Response(JSON.stringify({ message: "Board fetch failed" }), {
        status: 500,
      });
    }
    return Response.json({});
  }) as unknown as typeof fetch;

  const boardView = withProviders(<BoardPanel boardId="b-1" />);
  expect(await boardView.findByRole("alert")).toBeTruthy();
  expect(boardView.getByRole("button", { name: "Retry" })).toBeTruthy();
  boardView.unmount();

  await i18n.changeLanguage("pt-BR");
  try {
    const rowView = withRouter(
      <TaskRow
        botName="Robô"
        listed={{
          status: "working",
          task: {
            id: "t-1",
            title: "Revisar PR",
            channelId: "ch-1",
            updatedAt: new Date().toISOString(),
            next: null,
            failure: null,
            status: "working",
            channelName: "geral",
            channelKind: "agent",
            agentIds: ["ag-1"],
          } as never,
        }}
      />,
    );

    await rowView.findByText("Revisar PR");
    expect(rowView.baseElement.textContent).toContain("Recém-iniciada.");
    expect(rowView.baseElement.textContent).toContain("Trabalhando");
    expect(rowView.getByRole("button", { name: "Concluir" })).toBeTruthy();
    expect(rowView.getByText("Abrir")).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});
