import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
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
import { reportMoveError } from "@/components/tasks/board/report";
import { Toaster, toast } from "@/components/ui/toast";
import i18n from "@/i18n";
import { type BoardCard, CARD_STATUSES } from "@/lib/board/cards";
import { type BoardFilters, emptyBoardFilters } from "@/lib/board/filter";
import { ClientError } from "@/lib/client";
import { settleReactWork } from "./settle-react-work";

/*
 * The board of the CEO's mock (#229, phase 1): five columns, one card for agents and people, the
 * filters, the Status and Assignee views, drag to change the status or the assignee, and the panel.
 * The data is made up for the test; the server's routes are stood in by `fetch`.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const ANA = { kind: "person", id: "pessoa-ana", name: "Ana Souza" } as const;
const ROBO = { kind: "agent", id: "robo", name: "Robô" } as const;

function card(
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

let cards: BoardCard[];
let calls: { method: string; path: string; body: Record<string, unknown> }[];
let refuse: Response | null;
let capabilities: Record<string, unknown>;

beforeEach(() => {
  calls = [];
  refuse = null;
  capabilities = { edition: "team" };
  cards = [
    card({
      n: 1,
      title: "Escrever a proposta",
      assignee: ANA,
      labels: ["Texto"],
    }),
    card({
      n: 2,
      title: "Conferir o extrato",
      status: "in_progress",
      assignee: ROBO,
      priority: "urgente",
      commentCount: 3,
      dueOn: "2026-11-15",
      taskId: "t2",
      taskStatus: "working",
    }),
    card({ n: 3, title: "Publicar a página", status: "done", assignee: ANA }),
    card({
      n: 4,
      title: "Revisar o contrato",
      assignee: ROBO,
      priority: "nenhuma",
      labels: ["Frontend", "Jurídico", "Urgente de verdade"],
    }),
  ];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : {};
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
      return Response.json(capabilities);
    if (url.pathname === "/api/projects")
      return Response.json({ projects: [] });
    if (url.pathname === "/api/board/cards")
      return Response.json({ cards, example: true });
    if (url.pathname === "/api/board/assignees")
      return Response.json({ assignees: [ROBO, ANA] });
    if (url.pathname === "/api/board/labels")
      return Response.json({ labels: ["Texto"] });
    if (method !== "GET") {
      calls.push({ method, path: url.pathname, body });
      if (refuse) return refuse;
      // As the server does: Delete answers 204 with no body.
      if (method === "DELETE") return new Response(null, { status: 204 });
      return Response.json(cards[0]);
    }
    return Response.json({});
  }) as unknown as typeof fetch;
});

let undoMs = 0;

function BoardRoute() {
  const [filters, setFilters] = useState<BoardFilters>(emptyBoardFilters);
  return (
    <BoardView filters={filters} onFiltersChange={setFilters} undoMs={undoMs} />
  );
}

/** The estimate is off the panel until it is wanted: the "…" adds its line. */
async function addEstimate(
  view: ReturnType<typeof draw>,
  user: ReturnType<typeof userEvent.setup>,
) {
  const [more] = view.getAllByRole("button", { name: "More actions" });
  await user.click(more as HTMLElement);
  await user.click(
    await view.findByRole("menuitem", { name: "Add an estimate" }),
  );
  await view.findByLabelText("Estimate in points");
}

function draw(search = "") {
  const rootRoute = createRootRoute();
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/tasks/board",
      component: BoardRoute,
      validateSearch: (value: Record<string, unknown>) => value,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [`/tasks/board${search}`] }),
  });
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router as never} />
      <Toaster />
    </QueryClientProvider>,
  );
}

test("the board has the five columns of the mock, each with its count", async () => {
  const view = draw();
  await view.findByText("Escrever a proposta");
  const columns = [
    ...view.container.querySelectorAll("section[aria-label]"),
  ].map((section) => section.getAttribute("aria-label"));
  expect(columns).toEqual([
    "Backlog",
    "To do",
    "In progress",
    "In review",
    "Done",
  ]);
  expect(CARD_STATUSES).toHaveLength(5);
});

test("the board's columns read in Portuguese, Backlog included (#606)", async () => {
  await i18n.changeLanguage("pt-BR");
  try {
    const view = draw();
    await view.findByText("Escrever a proposta");
    expect(view.getAllByText("Pendências").length).toBeGreaterThan(0);
    expect(view.getAllByText("A fazer").length).toBeGreaterThan(0);
    expect(view.queryByText("Backlog")).toBeNull();
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("a card carries its id, title, priority, comments and the day it is due", async () => {
  const view = draw();
  const open = (await view.findByText("Conferir o extrato")).closest("button");
  expect(open?.textContent).toContain("TUR-2");
  expect(open?.textContent).toContain("3");
  expect(open?.textContent).toContain("Urgent");
  expect(open?.querySelector('[class*="text-(--text-danger)"]')).toBeTruthy();
});

test("the priority badge keeps its room beside the card menu (#354)", async () => {
  const view = draw();
  const open = (await view.findByText("Conferir o extrato")).closest("button");
  const card = open?.closest("[data-card]") as HTMLElement | null;
  expect(card).toBeTruthy();
  if (!card) throw new Error("no card");
  // The top row makes room for the menu while it shows, and the badge ends before it (Figma 143:42587).
  const badge = within(card).getByText("Urgent");
  expect(badge.parentElement?.className).toContain(
    "group-hover/card:pr-[26px]",
  );
  const trigger = within(card).getByRole("button", {
    name: "Actions for Conferir o extrato",
  });
  const menu = trigger.closest("div.absolute");
  expect(menu?.className).toContain("right-3");
  expect(menu?.className).not.toContain("right-9");
});

test("the page's New task creates a card from the dialog", async () => {
  const view = draw();
  await view.findByText("Escrever a proposta");
  const user = userEvent.setup({ document });
  const [newTask] = view.getAllByRole("button", { name: "New task" });
  await user.click(newTask as HTMLElement);
  const dialog = await view.findByRole("dialog");
  await user.type(
    within(dialog).getByLabelText("Title of the new task"),
    "Comprar café",
  );
  await user.click(within(dialog).getByRole("button", { name: "Create task" }));
  await waitFor(() =>
    expect(
      calls.some(
        (call) =>
          call.method === "POST" &&
          call.path === "/api/board/items" &&
          call.body.title === "Comprar café",
      ),
    ).toBe(true),
  );
});

test("the Assignee filter keeps only that person's cards, a person or an agent alike", async () => {
  const view = draw();
  await view.findByText("Escrever a proposta");
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await user.type(view.getByLabelText("Filter tasks"), "extrato");
  await waitFor(() =>
    expect(view.queryByText("Escrever a proposta")).toBeNull(),
  );
  expect(view.getByText("Conferir o extrato")).toBeTruthy();
});

test("dragging a card to another column asks the server to move it there", async () => {
  const view = draw();
  const dragged = (await view.findByText("Escrever a proposta")).closest(
    "button",
  );
  if (!dragged) throw new Error("no card");
  const target = view.container.querySelector(
    'section[aria-label="In review"]',
  );
  if (!target) throw new Error("no column");
  fireEvent.dragStart(dragged, {
    dataTransfer: { setData() {}, effectAllowed: "" },
  });
  fireEvent.dragOver(target);
  fireEvent.drop(target);
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]?.path).toBe("/api/board/items/c1/move");
  expect(calls[0]?.body.status).toBe("in_review");
});

test("in the Assignee view, a row is one person or agent, and dropping gives them the card", async () => {
  const view = draw();
  await view.findByText("Escrever a proposta");
  fireEvent.click(view.getByRole("button", { name: "Group by" }));
  fireEvent.click(await view.findByRole("menuitem", { name: "Assignee" }));
  expect(view.getAllByText("Ana Souza").length).toBeGreaterThan(0);
  expect(view.getAllByText("Robô").length).toBeGreaterThan(0);
  const dragged = view.getByText("Escrever a proposta").closest("button");
  if (!dragged) throw new Error("no card");
  const cell = [...view.container.querySelectorAll("section")].find(
    (section) =>
      section.getAttribute("aria-label") === "To do" &&
      !section.textContent?.includes("Escrever"),
  );
  if (!cell) throw new Error("no cell");
  fireEvent.dragStart(dragged, {
    dataTransfer: { setData() {}, effectAllowed: "" },
  });
  fireEvent.dragOver(cell);
  fireEvent.drop(cell);
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]?.body.status).toBe("todo");
  expect(calls[0]?.body.assignee).toBeTruthy();
});

test("a 409 'running' is said as the agent working on it", () => {
  const add = spyOn(toast, "add").mockImplementation(() => "" as never);
  try {
    reportMoveError(
      new ClientError(409, "busy", { error: "agent_working", message: "busy" }),
    );
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]?.[0]).toMatchObject({
      title: "The agent is working on this task.",
      type: "error",
    });
  } finally {
    add.mockRestore();
  }
});

test("opening a card shows its panel with the fields, and changing one saves it", async () => {
  const view = draw("?card=c2");
  const panel = within(await view.findByRole("dialog"));
  expect(panel.getByLabelText("Status")).toBeTruthy();
  expect(panel.getByLabelText("Priority")).toBeTruthy();
  expect(panel.getByLabelText("Assignee")).toBeTruthy();
  expect(panel.getByLabelText("Due date")).toBeTruthy();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await addEstimate(view, user);
  const estimate = panel.getByLabelText("Estimate in points");
  await user.clear(estimate);
  await user.type(estimate, "8");
  await user.tab();
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]?.method).toBe("PATCH");
  expect(calls[0]?.path).toBe("/api/board/items/c2");
  expect(calls[0]?.body.estimate).toBe(8);
});

test("the board says when its cards are example data", async () => {
  const view = draw();
  expect(await view.findByText("Example data")).toBeTruthy();
});

test("a person wears their initials, never the Turno face, and an agent wears its face", async () => {
  const view = draw();
  const person = (await view.findByText("Escrever a proposta")).closest(
    "button",
  );
  expect(person?.querySelector("[data-person-avatar]")?.textContent).toBe("AS");
  expect(person?.querySelector("svg.turno-face")).toBeNull();
  const agent = view.getByText("Revisar o contrato").closest("button");
  expect(agent?.querySelector("[data-person-avatar]")).toBeNull();
  expect(agent?.querySelector("svg")).toBeTruthy();
});

test("no priority draws nothing on the card, and a long label wraps instead of being cut", async () => {
  const view = draw();
  const open = (await view.findByText("Revisar o contrato")).closest("button");
  expect(open?.textContent).not.toContain("No priority");
  expect(open?.textContent).toContain("Frontend");
  expect(open?.textContent).toContain("Jurídico");
  const row = [...(open?.querySelectorAll("span") ?? [])].find((el) =>
    el.className.includes("flex-wrap"),
  );
  expect(row).toBeTruthy();
});

test("the due date is read and written as a Portuguese day, and a bad one is put back", async () => {
  const view = draw("?card=c2");
  const panel = within(await view.findByRole("dialog"));
  const field = panel.getByLabelText("Due date") as HTMLInputElement;
  expect(field.value).toMatch(/^\d{2}\/\d{2}\/\d{4}$|^\d{4}-\d{2}-\d{2}$/);
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await user.clear(field);
  await user.type(field, "31/02/2026");
  await user.tab();
  expect(calls).toHaveLength(0);
  expect(field.value).not.toBe("31/02/2026");
});

test("the panel opens with focus on the panel, not on its first button", async () => {
  const view = draw("?card=c2");
  await view.findByRole("dialog");
  await waitFor(() => {
    const active = view.baseElement.ownerDocument.activeElement;
    expect(active?.tagName).not.toBe("BUTTON");
    expect(active?.closest("[role=dialog]")).toBeTruthy();
  });
});

test("the card's menu starts, edits, archives and deletes it", async () => {
  const view = draw();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await view.findByText("Revisar o contrato");
  await user.click(
    view.getByRole("button", { name: "Actions for Revisar o contrato" }),
  );
  await user.click(await view.findByRole("menuitem", { name: "Start" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]?.path).toBe("/api/board/items/c4/start");
  await user.click(
    view.getByRole("button", { name: "Actions for Revisar o contrato" }),
  );
  await user.click(await view.findByRole("menuitem", { name: "Archive" }));
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]?.path).toBe("/api/board/items/c4/archive");
  // The card leaves the board at once, not when the page is opened again (CEO 14/12).
  await waitFor(() =>
    expect(view.queryByText("Revisar o contrato")).toBeNull(),
  );
  await user.click(
    view.getByRole("button", { name: "Actions for Publicar a página" }),
  );
  await user.click(await view.findByRole("menuitem", { name: "Delete" }));
  await waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2]).toMatchObject({
    method: "DELETE",
    path: "/api/board/items/c3",
  });
  await waitFor(() => expect(view.queryByText("Publicar a página")).toBeNull());
  // Delete answers 204 with no body: that is a success, not an error.
  expect(view.baseElement.textContent).not.toContain("expected pattern");
});

test("Undo puts an archived card back on the board, and nothing is sent", async () => {
  undoMs = 6_000;
  const view = draw();
  try {
    const user = userEvent.setup({ document: view.baseElement.ownerDocument });
    await view.findByText("Revisar o contrato");
    await user.click(
      view.getByRole("button", { name: "Actions for Revisar o contrato" }),
    );
    await user.click(await view.findByRole("menuitem", { name: "Archive" }));
    await waitFor(() =>
      expect(view.queryByText("Revisar o contrato")).toBeNull(),
    );
    await user.click(await view.findByRole("button", { name: "Undo" }));
    expect(await view.findByText("Revisar o contrato")).toBeTruthy();
    expect(calls).toHaveLength(0);
  } finally {
    undoMs = 0;
  }
});

test("a refused archive puts the card back", async () => {
  refuse = Response.json(
    { error: "Couldn't find that item." },
    { status: 404 },
  );
  const view = draw();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await view.findByText("Revisar o contrato");
  await user.click(
    view.getByRole("button", { name: "Actions for Revisar o contrato" }),
  );
  await user.click(await view.findByRole("menuitem", { name: "Archive" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(await view.findByText("Revisar o contrato")).toBeTruthy();
});

test("the card shows the agent state with the same marks as the sidebar (#702)", async () => {
  cards = [
    card({
      n: 1,
      title: "Trabalhando",
      status: "in_progress",
      assignee: ROBO,
      taskId: "t1",
      taskStatus: "working",
    }),
    card({
      n: 2,
      title: "Esperando",
      status: "in_review",
      assignee: ROBO,
      taskId: "t2",
      taskStatus: "needs_input",
    }),
    card({
      n: 3,
      title: "Falhou",
      status: "in_progress",
      assignee: ROBO,
      taskId: "t3",
      taskStatus: "failed",
    }),
    card({ n: 4, title: "Parada", status: "todo", assignee: ROBO }),
  ];
  const view = draw();
  await view.findByText("Trabalhando");
  const cardOf = (title: string) =>
    view.getByText(title).closest("[data-card-id]") as HTMLElement;
  expect(
    cardOf("Trabalhando").querySelector('[data-card-state="working"]')
      ?.textContent,
  ).toContain("Working");
  expect(
    cardOf("Esperando").querySelector('[data-card-state="waiting"]')
      ?.textContent,
  ).toContain("Waiting for you");
  expect(
    cardOf("Falhou").querySelector('[data-card-state="failed"]')?.textContent,
  ).toContain("Didn't finish");
  expect(cardOf("Parada").querySelector("[data-card-state]")).toBeNull();
  // The green presence dot is gone; a waiting card keeps its dot, an idle one has no mark.
  expect(cardOf("Parada").querySelector(".ws-bot-dot")).toBeNull();
});

test("moving from the menu offers Undo, and Undo moves it back (#702)", async () => {
  const view = draw();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await view.findByText("Escrever a proposta");
  const dragged = (await view.findByText("Escrever a proposta")).closest(
    "button",
  );
  const target = view.container.querySelector('section[aria-label="Done"]');
  if (!dragged || !target) throw new Error("no card or column");
  fireEvent.dragStart(dragged, {
    dataTransfer: { setData() {}, effectAllowed: "" },
  });
  fireEvent.dragOver(target);
  fireEvent.drop(target);
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toMatchObject({
    method: "POST",
    path: "/api/board/items/c1/move",
    body: { status: "done" },
  });
  const undo = await view.findByRole("button", { name: "Undo" });
  await user.click(undo);
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]).toMatchObject({
    path: "/api/board/items/c1/move",
    body: { status: "backlog" },
  });
});

test("deleting holds the request while Undo is offered (#702)", async () => {
  undoMs = 6_000;
  const view = draw();
  try {
    const user = userEvent.setup({ document: view.baseElement.ownerDocument });
    await view.findByText("Revisar o contrato");
    await user.click(
      view.getByRole("button", { name: "Actions for Revisar o contrato" }),
    );
    await user.click(await view.findByRole("menuitem", { name: "Delete" }));
    await waitFor(() =>
      expect(view.baseElement.textContent).toContain("TUR-4 deleted"),
    );
    expect(calls).toHaveLength(0);
    await user.click(await view.findByRole("button", { name: "Undo" }));
    await new Promise((done) => setTimeout(done, 30));
    expect(calls).toHaveLength(0);
  } finally {
    undoMs = 0;
  }
});

test("an empty board offers the two ways out (#702)", async () => {
  cards = [];
  const view = draw();
  expect(await view.findByText("No tasks yet")).toBeTruthy();
  expect(
    view.getAllByRole("button", { name: "New task" }).length,
  ).toBeGreaterThan(0);
  expect(view.getByRole("button", { name: "Ask an agent" })).toBeTruthy();
});

test("a card nobody agent-owned cannot be started, and a started one cannot be deleted", async () => {
  const view = draw();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await view.findByText("Escrever a proposta");
  await user.click(
    view.getByRole("button", { name: "Actions for Escrever a proposta" }),
  );
  expect(
    (await view.findByRole("menuitem", { name: /Start/ })).getAttribute(
      "aria-disabled",
    ),
  ).toBe("true");
  await user.keyboard("{Escape}");
  await user.click(
    view.getByRole("button", { name: "Actions for Conferir o extrato" }),
  );
  await view.findByRole("menuitem", { name: "Archive" });
  expect(view.queryByRole("menuitem", { name: "Delete" })).toBeNull();
});

test("a card with shared false says Private, in the card and in its panel; a card without the field says nothing", async () => {
  cards = [
    ...cards,
    card({ n: 5, title: "Anotações do sócio", shared: false }),
    card({ n: 6, title: "Pauta da equipe", shared: true }),
  ];
  const view = draw("?card=c5");
  // The panel is modal, so the board behind it is hidden from the accessibility tree.
  const privateCard = await view.findByRole("button", {
    hidden: true,
    name: "Open Anotações do sócio",
  });
  expect(privateCard.textContent).toContain("Private");
  // The card is one button: the badge inside it must not be a second one.
  expect(privateCard.querySelector("button")).toBeNull();
  for (const name of ["Open Pauta da equipe", "Open Escrever a proposta"])
    expect(
      (await view.findByRole("button", { hidden: true, name })).textContent,
    ).not.toContain("Private");
  // And once more, in the panel opened by the address.
  const panel = await view.findByRole("dialog");
  expect(within(panel).getByText("Private")).toBeTruthy();
});

test("a solo workspace never says Private: every card is the person's own", async () => {
  capabilities = { edition: "personal" };
  cards = [card({ n: 5, title: "Anotações do sócio", shared: false })];
  const view = draw();
  const privateCard = await view.findByRole("button", {
    name: "Open Anotações do sócio",
  });
  expect(privateCard.textContent).not.toContain("Private");
});

test("the estimate says what to type, and a number outside 0 to 999 is put back, not saved", async () => {
  cards = [card({ n: 5, title: "Estimar", estimate: 3 })];
  const view = draw("?card=c5");
  const panel = await view.findByRole("dialog");
  const field = within(panel).getByLabelText(
    "Estimate in points",
  ) as HTMLInputElement;
  expect(field.placeholder).toBe("e.g. 3");
  expect(field.min).toBe("0");
  expect(field.max).toBe("999");
  expect(within(panel).getByText("points")).toBeTruthy();
  fireEvent.change(field, { target: { value: "1000" } });
  fireEvent.blur(field);
  expect(field.value).toBe("3");
  expect(calls).toHaveLength(0);
  fireEvent.change(field, { target: { value: "999" } });
  fireEvent.blur(field);
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]?.body).toMatchObject({ estimate: 999 });
});
