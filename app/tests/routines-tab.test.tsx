import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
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
import { useState } from "react";
import { NewRoutinePanelContent } from "@/components/routines/new-routine-panel";
import {
  RoutinesScreen,
  type RoutinesSearch,
} from "@/components/routines/routines-screen";
import { Toaster } from "@/components/ui/toast";
import { UndoToaster } from "@/components/ui/undo-toast";
import i18n from "@/i18n";
import type { RoutineRecord, RoutineRunRecord } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The Routines tab approved on 04/12 (#697): the 56px rows with eight firings, the main conversation
 * as the publishing default, Pause/Resume all, Delete held for Undo, and the column that replaces
 * `/routines/new`.
 */

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("en");
});
beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  sessionStorage.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

type Call = { method: string; path: string; body: unknown };

function run(
  status: RoutineRunRecord["status"],
  hoursAgo: number,
  extra: Partial<RoutineRunRecord> = {},
): RoutineRunRecord {
  return {
    id: `run-${status}-${hoursAgo}`,
    status,
    startedAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
    finishedAt:
      status === "running"
        ? null
        : new Date(Date.now() - hoursAgo * 3_600_000 + 41_000).toISOString(),
    error: null,
    summary: null,
    source: "schedule",
    ...extra,
  };
}

function routine(overrides: Partial<RoutineRecord> = {}): RoutineRecord {
  return {
    id: "routine-1",
    agentId: "lead-desk",
    schedule: "Weekdays at 09:00",
    cron: "0 9 * * 1-5",
    cadence: { repeat: "weekdays", time: "09:00", weekday: 1 },
    timezone: "America/Sao_Paulo",
    instruction: "Read the new leads and rank them.",
    title: "Morning triage",
    channel: { id: "main-1", name: "Lead Desk", title: "Leads", gone: false },
    dedicatedChannel: false,
    enabled: true,
    nextRunAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
    lastRun: {
      status: "succeeded",
      at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    },
    recentRuns: [],
    ...overrides,
  };
}

function serving(rows: RoutineRecord[], runs: RoutineRunRecord[] = []) {
  const state = { calls: [] as Call[], routines: rows };
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    state.calls.push({ method, path: url.pathname, body });
    if (url.pathname === "/api/routines" && method === "GET")
      return Response.json({
        routines: state.routines,
        sweep: { lastSweptAt: new Date().toISOString(), working: true },
      });
    if (url.pathname === "/api/routines" && method === "POST")
      return Response.json({ routine: { id: "created" } }, { status: 201 });
    if (/\/api\/routines\/[^/]+\/runs$/.test(url.pathname))
      return Response.json({
        runs:
          runs.length > 0
            ? runs
            : [
                run("succeeded", 3, {
                  summary: "Listed 4 stalled proposals.",
                }),
              ],
      });
    if (url.pathname.startsWith("/api/routines/") && method === "DELETE") {
      const id = url.pathname.split("/")[3] as string;
      state.routines = state.routines.filter((row) => row.id !== id);
      return Response.json({ deleted: true });
    }
    if (
      url.pathname.startsWith("/api/routines/") &&
      url.pathname.endsWith("/enabled")
    ) {
      const id = url.pathname.split("/")[3] as string;
      state.routines = state.routines.map((row) =>
        row.id === id ? { ...row, enabled: body.enabled } : row,
      );
      return Response.json({ enabled: body.enabled });
    }
    if (url.pathname === "/api/channels")
      return Response.json({ channels: [], nextCursor: null });
    if (url.pathname.startsWith("/api/agents"))
      return Response.json(
        url.pathname === "/api/agents"
          ? {
              agents: [
                {
                  id: "lead-desk",
                  name: "Lead Desk",
                  avatarSeed: "lead-desk",
                },
              ],
            }
          : {
              agent: {
                id: "lead-desk",
                name: "Lead Desk",
                avatarSeed: "lead-desk",
              },
            },
      );
    if (url.pathname.startsWith("/api/plugins/for/"))
      return Response.json({ tools: [], skills: [] });
    return Response.json({});
  }) as unknown as typeof fetch;
  return state;
}

function draw({
  deleteHoldMs = 6_000,
  initial = {},
}: {
  deleteHoldMs?: number;
  initial?: RoutinesSearch;
} = {}) {
  function Harness() {
    const [search, setSearch] = useState<RoutinesSearch>(initial);
    return (
      <RoutinesScreen
        deleteHoldMs={deleteHoldMs}
        onSearchChange={setSearch}
        search={search}
      />
    );
  }
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: Harness }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
      <Toaster />
      <UndoToaster />
    </QueryClientProvider>,
  );
}

test("the row draws eight firings, the situation and a fixed 136px action column", async () => {
  serving([
    routine({
      recentRuns: Array.from({ length: 10 }, (_, index) => ({
        status: index === 0 ? "failed" : "succeeded",
        startedAt: new Date(Date.now() - index * 3_600_000).toISOString(),
        finishedAt: new Date(
          Date.now() - index * 3_600_000 + 40_000,
        ).toISOString(),
      })),
    }),
  ]);
  const view = draw();
  await view.findByText("Morning triage");
  const strip = view.getByTestId("run-strip");
  expect(strip.children).toHaveLength(8);
  // The newest ten firings are cut to the last eight, oldest first: one failure remains.
  expect(
    [...strip.children].filter(
      (bar) => bar.getAttribute("data-kind") === "failed",
    ),
  ).toHaveLength(1);
  expect(view.getByTestId("routine-status").textContent).toContain("Next run");
  const actions = view.getByTestId("routine-actions");
  expect(actions.className).toContain("md:w-[136px]");
});

test("a paused routine is Pausada, and the row's arrow reads its own state", async () => {
  serving([routine({ enabled: false })]);
  const view = draw();
  await view.findByText("Morning triage");
  expect(view.getByTestId("routine-status").textContent).toContain("Paused");
  expect(view.getByTestId("routine-row").getAttribute("data-enabled")).toBe(
    "false",
  );
});

test("clicking a routine opens the column with Overview and History", async () => {
  serving([routine()]);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Morning triage" }));
  expect(await view.findByRole("tab", { name: "Overview" })).toBeTruthy();
  expect(view.getByRole("tab", { name: /History/ })).toBeTruthy();
  expect(view.getByText("Read the new leads and rank them.")).toBeTruthy();
});

test("History says why a run failed and offers the way to try again", async () => {
  const failed = run("failed", 1, {
    error: "agent_unreachable",
    summary: "agent_unreachable",
  });
  serving(
    [
      routine({
        lastRun: { status: "failed", at: failed.finishedAt },
        recentRuns: [
          {
            status: "failed",
            startedAt: failed.startedAt,
            finishedAt: failed.finishedAt,
            summary: failed.summary,
          },
        ],
      }),
    ],
    [failed],
  );
  const view = draw({ initial: { routine: "routine-1", tab: "history" } });
  expect(
    await view.findByText(/couldn't reach this routine's agent/),
  ).toBeTruthy();
  expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(
    view.getByRole("link", { name: "Check the agent's setup" }),
  ).toBeTruthy();
});

function drawNewPanel() {
  return render(
    <QueryClientProvider client={queryClient}>
      <NewRoutinePanelContent
        draft={{
          agentId: "lead-desk",
          instruction: "Summarize the inbox.",
        }}
        onDone={() => undefined}
      />
    </QueryClientProvider>,
  );
}

test("New routine publishes in the agent's main conversation by default", async () => {
  const server = serving([]);
  const view = drawNewPanel();
  const radio = await view.findByRole("radio", {
    name: /Main conversation of Lead Desk/,
  });
  expect((radio as HTMLInputElement).checked).toBe(true);
  const instruction = view.getByLabelText("What to do");
  fireEvent.submit(instruction.closest("form") as HTMLFormElement);
  await waitFor(() =>
    expect(
      server.calls.some(
        (call) => call.method === "POST" && call.path === "/api/routines",
      ),
    ).toBe(true),
  );
  const posted = server.calls.find(
    (call) => call.method === "POST" && call.path === "/api/routines",
  );
  // The server's own fallback is the main conversation: no id is invented here.
  expect(posted?.body).not.toHaveProperty("channelId");
});

test("the second publishing choice sends the new-conversation sentinel", async () => {
  const server = serving([]);
  const view = drawNewPanel();
  fireEvent.click(
    await view.findByRole("radio", {
      name: /A new conversation each time/,
    }),
  );
  const instruction = view.getByLabelText("What to do");
  fireEvent.submit(instruction.closest("form") as HTMLFormElement);
  await waitFor(() =>
    expect(
      server.calls.some(
        (call) => call.method === "POST" && call.path === "/api/routines",
      ),
    ).toBe(true),
  );
  expect(
    server.calls.find(
      (call) => call.method === "POST" && call.path === "/api/routines",
    )?.body,
  ).toMatchObject({ channelId: "new" });
});

test("Delete leaves at once, and Undo keeps the routine without a request", async () => {
  const server = serving([routine()]);
  const view = draw({ deleteHoldMs: 10_000 });
  await view.findByText("Morning triage");
  fireEvent.click(
    view.getByRole("button", { name: "More options for Morning triage" }),
  );
  fireEvent.click(await view.findByRole("menuitem", { name: "Delete" }));
  expect(view.queryByText("Morning triage")).toBeNull();
  expect(
    await view.findByText("Routine “Morning triage” deleted"),
  ).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Undo" }));
  expect(await view.findByText("Morning triage")).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(
    server.calls.some(
      (call) =>
        call.method === "DELETE" && call.path === "/api/routines/routine-1",
    ),
  ).toBe(false);
});

test("⌘Z is the same way out as Undo", async () => {
  serving([routine()]);
  const view = draw({ deleteHoldMs: 10_000 });
  await view.findByText("Morning triage");
  fireEvent.click(
    view.getByRole("button", { name: "More options for Morning triage" }),
  );
  fireEvent.click(await view.findByRole("menuitem", { name: "Delete" }));
  fireEvent.keyDown(window, { ctrlKey: true, key: "z" });
  expect(await view.findByText("Morning triage")).toBeTruthy();
});

test("after the hold the DELETE leaves and the routine is gone", async () => {
  const server = serving([routine()]);
  const view = draw({ deleteHoldMs: 30 });
  await view.findByText("Morning triage");
  fireEvent.click(
    view.getByRole("button", { name: "More options for Morning triage" }),
  );
  fireEvent.click(await view.findByRole("menuitem", { name: "Delete" }));
  await waitFor(
    () =>
      expect(
        server.calls.some(
          (call) =>
            call.method === "DELETE" && call.path === "/api/routines/routine-1",
        ),
      ).toBe(true),
    { timeout: 2_000 },
  );
});

test("closing the tab during the hold sends no DELETE", async () => {
  const server = serving([routine()]);
  const view = draw({ deleteHoldMs: 40 });
  await view.findByText("Morning triage");
  fireEvent.click(
    view.getByRole("button", { name: "More options for Morning triage" }),
  );
  fireEvent.click(await view.findByRole("menuitem", { name: "Delete" }));
  view.unmount();
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(server.calls.some((call) => call.method === "DELETE")).toBe(false);
});

test("with every routine paused the bar offers Resume all and resumes them", async () => {
  const server = serving([
    routine({ id: "one", enabled: false }),
    routine({ id: "two", enabled: false }),
  ]);
  const view = draw();
  const banner = await view.findByRole("status");
  expect(banner.textContent).toContain("All 2 routines are paused");
  // The banner and the bar both offer the way back; either runs the same action.
  const resumes = await view.findAllByRole("button", { name: "Resume all" });
  expect(resumes.length).toBe(2);
  fireEvent.click(resumes[0] as HTMLElement);
  await waitFor(() =>
    expect(
      server.calls.filter(
        (call) =>
          call.method === "PUT" &&
          (call.body as { enabled?: boolean } | undefined)?.enabled === true,
      ),
    ).toHaveLength(2),
  );
});

test("the empty state opens New routine already filled", async () => {
  serving([]);
  const view = draw();
  expect(await view.findByText("No routines yet")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: /Inbox summary/ }));
  expect(
    await view.findByRole("button", { name: "Create routine" }),
  ).toBeTruthy();
  expect(
    (view.getByLabelText("What to do") as HTMLTextAreaElement).value,
  ).toContain("unread email");
});

test("an example's draft is the form's, and Esc closes the column", async () => {
  serving([]);
  const view = draw();
  fireEvent.click(
    await view.findByRole("button", { name: /Review overdue tasks/ }),
  );
  expect(
    (view.getByLabelText("What to do") as HTMLTextAreaElement).value,
  ).toContain("overdue");
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(view.queryByLabelText("What to do")).toBeNull());
});

test("the tabs count the runs in the column", async () => {
  serving([routine()], [run("succeeded", 1), run("failed", 2)]);
  const view = draw({ initial: { routine: "routine-1" } });
  const history = await view.findByRole("tab", { name: /History/ });
  expect(within(history).getByText("2")).toBeTruthy();
});
