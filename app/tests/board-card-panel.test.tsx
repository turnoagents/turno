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
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { BoardView } from "@/components/tasks/board/board-view";
import { eventTime } from "@/components/tasks/board/card-activity";
import type { BoardCard } from "@/lib/board/cards";
import { type BoardFilters, emptyBoardFilters } from "@/lib/board/filter";
import type { BoardItemEvent } from "@/lib/board/stage2";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * One card beside the board (#703, Figma 143:45307 and 143:46370): what it waits for, the overview,
 * the story and the files. The server's routes are stood in by `fetch`.
 */

beforeAll(() => GlobalRegistrator.register());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = global.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
});

const LYRA = { kind: "agent", id: "lyra", name: "Lyra" } as const;
let card: BoardCard;
let canAskAgent: boolean;
let events: BoardItemEvent[];
let plan: { id: string; content: string; status: string }[];
let calls: { path: string; body: unknown }[];

const event = (
  patch: Partial<BoardItemEvent> & Pick<BoardItemEvent, "id" | "kind">,
): BoardItemEvent => ({
  itemId: "c1",
  actor: LYRA,
  bodyMd: null,
  fromStatus: null,
  toStatus: null,
  attachments: [],
  createdAt: "2026-12-11T10:38:00Z",
  ...patch,
});

beforeEach(() => {
  calls = [];
  canAskAgent = true;
  plan = [];
  card = {
    id: "c1",
    code: "TUR-338",
    title: "Proposta para a clínica",
    bodyMd: "",
    status: "in_review",
    priority: "alta",
    assignee: LYRA,
    labels: [],
    dueOn: null,
    estimate: null,
    commentCount: 0,
    projectId: null,
    taskId: "t1",
    taskStatus: "ready_for_review",
    position: 1,
    createdAt: "2026-12-10T10:00:00Z",
    updatedAt: "2026-12-10T10:00:00Z",
  };
  events = [
    event({
      id: "e1",
      kind: "created",
      actor: { kind: "person", id: "ana", name: "Ana" },
    }),
    event({ id: "e2", kind: "agent_started", toStatus: "in_progress" }),
    event({
      id: "e3",
      kind: "agent_comment",
      bodyMd: "Montei a proposta com os 3 planos.",
      attachments: [
        {
          id: "f1",
          name: "Proposta.pdf",
          mimeType: "application/pdf",
          kind: "pdf",
          sizeBytes: 240_000,
          downloadUrl: "",
          previewUrl: "",
        },
      ],
    }),
    event({ id: "e4", kind: "moved_to_review", toStatus: "in_review" }),
  ];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const path = url.pathname;
    if ((init?.method ?? "GET").toUpperCase() !== "GET") {
      calls.push({
        path,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return Response.json({ card, event: events[0] });
    }
    if (path === "/api/agents") return Response.json({ agents: [] });
    if (path === "/api/board/cards") return Response.json({ cards: [card] });
    if (path === "/api/board/assignees")
      return Response.json({ assignees: [LYRA] });
    if (path === "/api/board/labels") return Response.json({ labels: [] });
    if (path.endsWith("/activity"))
      return Response.json({
        events,
        nextCursor: null,
        hasMore: false,
        canAskAgent,
      });
    if (path.endsWith("/subtasks"))
      return Response.json({ subtasks: plan, counts: {}, taskId: "t1" });
    if (path.endsWith("/deliveries"))
      return Response.json({
        deliveries: [],
        taskId: "t1",
        channelId: canAskAgent ? "ch1" : null,
        truncated: false,
      });
    if (path === "/api/projects")
      return Response.json({ projects: [{ id: "p1", name: "Site novo" }] });
    return Response.json({});
  }) as typeof fetch;
});

function draw(search = "?card=c1") {
  const root = createRootRoute();
  function Board() {
    const [filters, setFilters] = useState<BoardFilters>(emptyBoardFilters());
    return <BoardView filters={filters} onFiltersChange={setFilters} />;
  }
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/tasks/board",
        component: Board,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/tasks/board${search}`] }),
  });
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("a card in review opens on its story, with the agent's words and file, and can be approved", async () => {
  const view = draw();
  const panel = within(await view.findByRole("dialog"));
  await panel.findByText("Lyra finished and is waiting for your review");
  await panel.findByText("Montei a proposta com os 3 planos.");
  expect(panel.getByRole("button", { name: "Open Proposta.pdf" })).toBeTruthy();
  expect(panel.getByText("created the task")).toBeTruthy();
  expect(panel.getByText("moved it to In review")).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "Approve and complete" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]?.path).toBe("/api/board/items/c1/approve");
});

test("what is written on a card in review goes to the agent as a change to make", async () => {
  const view = draw();
  const panel = within(await view.findByRole("dialog"));
  const field = await panel.findByLabelText(
    "Comment or ask Lyra for a change…",
  );
  fireEvent.click(panel.getByRole("button", { name: "Ask for a change" }));
  expect(view.baseElement.ownerDocument.activeElement).toBe(field);
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await user.type(field, "  Troque o preço  ");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toEqual({
    path: "/api/board/items/c1/request-changes",
    body: { text: "Troque o preço" },
  });
});

test("a colleague leaves a comment: the owner's agent is not theirs to ask", async () => {
  canAskAgent = false;
  const view = draw();
  const panel = within(await view.findByRole("dialog"));
  await panel.findByText("created the task");
  const field = panel.getByLabelText("Write a comment…");
  expect(panel.queryByRole("button", { name: "Ask for a change" })).toBeNull();
  expect(panel.queryByRole("button", { name: "Open conversation" })).toBeNull();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await user.type(field, "Ficou bom");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toEqual({
    path: "/api/board/items/c1/comments",
    body: { bodyMd: "Ficou bom" },
  });
});

test("while the agent works, the overview shows its plan and the way to the conversation", async () => {
  card = { ...card, status: "in_progress", taskStatus: "working" };
  plan = [
    { id: "1", content: "Ler a planilha", status: "completed" },
    { id: "2", content: "Montar os planos", status: "in_progress" },
  ];
  const view = draw();
  const panel = within(await view.findByRole("dialog"));
  await panel.findByText("Lyra is working on this");
  await panel.findByText("Montar os planos");
  expect(panel.getByText("1/2")).toBeTruthy();
  expect(
    await panel.findByRole("button", { name: "Open conversation" }),
  ).toBeTruthy();
  expect(
    panel.queryByRole("button", { name: "Approve and complete" }),
  ).toBeNull();
});

test("held over another column the card says where it lands; over its own it says nothing", async () => {
  const view = draw("");
  const dragged = (await view.findByText(card.title)).closest("button");
  const column = (name: string) =>
    view.container.querySelector(`section[aria-label="${name}"]`) as Element;
  fireEvent.dragStart(dragged as Element, {
    dataTransfer: { setData() {}, effectAllowed: "" },
  });
  fireEvent.dragOver(column("In review"));
  expect(view.queryByText(/^Drop in/)).toBeNull();
  fireEvent.dragOver(column("Done"));
  expect(view.getByText("Drop in Done")).toBeTruthy();
});

test("with one project on view, its empty columns say so and its chip takes the filter off", async () => {
  card = { ...card, projectId: "p1" };
  const view = draw("?project=p1");
  await view.findByText(card.title);
  expect(
    (await view.findAllByText("Nothing from this project here")).length,
  ).toBe(4);
  fireEvent.click(
    view.getByRole("button", { name: "Stop filtering by Site novo" }),
  );
  await waitFor(() =>
    expect(view.queryByText("Nothing from this project here")).toBeNull(),
  );
});

test("a line's time is the clock today, the word yesterday, and the day before that", () => {
  const now = new Date(2026, 11, 12, 12, 0);
  const at = (day: number, hour: number) =>
    new Date(2026, 11, day, hour, 5).toISOString();
  expect(eventTime(at(12, 10), "pt-BR", now)).toBe("10:05");
  expect(eventTime(at(11, 14), "pt-BR", now)).toBe("ontem 14:05");
  expect(eventTime(at(6, 14), "pt-BR", now)).toBe("6 dez 14:05");
});
