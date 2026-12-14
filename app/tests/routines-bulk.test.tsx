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
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  RoutinesBulkButton,
  RoutinesBulkProvider,
} from "@/components/routines/routines-bulk";
import { RoutinesList } from "@/components/routines/routines-list";
import { Toaster } from "@/components/ui/toast";
import { UndoToaster } from "@/components/ui/undo-toast";
import i18n from "@/i18n";
import type { RoutineRecord } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * #611: "Pause all" and "Resume all" on the Routines page.
 *
 * No confirm: the action runs and a toast says how many it paused, with Undo. Resume all turns back
 * on only what Pause all turned off and that is still off; a switch used by hand takes that routine
 * out of the set. The set is kept per list in sessionStorage, so leaving the page and coming back
 * still offers Resume all.
 */

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("en");
});
beforeEach(() => {
  sessionStorage.clear();
});
afterEach(async () => {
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

function routine(
  id: string,
  overrides: Partial<RoutineRecord> = {},
): RoutineRecord {
  return {
    id,
    agentId: "lead-desk",
    schedule: "Weekdays at 09:00",
    cron: "0 9 * * 1-5",
    timezone: "Europe/Madrid",
    instruction: `Do the ${id} work.`,
    title: `Routine ${id}`,
    channel: { id: `c-${id}`, name: "Lead Desk", title: "Leads", gone: false },
    dedicatedChannel: false,
    enabled: true,
    nextRunAt: "2099-01-01T08:00:00.000Z",
    lastRun: null,
    recentRuns: [],
    ...overrides,
  };
}

type Call = { method: string; path: string; enabled?: boolean };

type Serving = {
  calls: Call[];
  /** Releases the writes held for the concurrency test. */
  pending: Array<() => void>;
  started: number;
  maxInFlight: number;
};

/**
 * `/api/routines` and `/api/agents` as the server sends them, and `PUT .../enabled` applied to the
 * rows the next read returns. `holdWrites` leaves each write waiting until the test releases it.
 */
function serving(
  rows: RoutineRecord[],
  holdWrites = false,
  failOnce: Set<string> = new Set(),
): Serving {
  const state = {
    calls: [] as Call[],
    pending: [] as Array<() => void>,
    started: 0,
    maxInFlight: 0,
  };
  let inFlight = 0;
  let current = rows;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (path === "/api/routines" && method === "GET") {
      return Response.json({
        routines: current,
        sweep: { lastSweptAt: new Date().toISOString(), working: true },
      });
    }
    if (path.startsWith("/api/agents")) {
      return Response.json({
        agents: path.includes("hidden=true")
          ? []
          : [
              {
                id: "lead-desk",
                name: "Lead Desk",
                avatarSeed: "lead-desk",
              },
            ],
      });
    }
    if (path.startsWith("/api/routines/") && path.endsWith("/enabled")) {
      const id = path.split("/")[3] as string;
      const enabled = JSON.parse(String(init?.body)).enabled as boolean;
      state.calls.push({ method, path, enabled });
      state.started += 1;
      inFlight += 1;
      state.maxInFlight = Math.max(state.maxInFlight, inFlight);
      if (holdWrites) {
        await new Promise<void>((resolve) => state.pending.push(resolve));
      }
      if (failOnce.delete(id)) {
        inFlight -= 1;
        throw new Error("The server is restarting");
      }
      inFlight -= 1;
      current = current.map((row) =>
        row.id === id ? { ...row, enabled } : row,
      );
      return Response.json({ enabled });
    }
    return Response.json({});
  }) as unknown as typeof fetch;
  return state;
}

function draw(agentId?: string) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={queryClient}>
          <RoutinesBulkProvider agentId={agentId}>
            <RoutinesBulkButton />
            <RoutinesList agentId={agentId} />
          </RoutinesBulkProvider>
          <Toaster />
          <UndoToaster />
        </QueryClientProvider>
      ),
    }),
  });
  return render(<RouterProvider router={router as never} />);
}

test("Pause all turns off every routine on in the list without asking, and Undo turns them back on", async () => {
  const server = serving([
    routine("morning"),
    routine("evening", {
      schedule: "Every day at 18:30",
      cron: "30 18 * * *",
    }),
  ]);
  const view = draw();
  const button = await view.findByRole("button", { name: "Pause all" });
  const confirm = global.confirm;
  let asked = 0;
  global.confirm = () => {
    asked += 1;
    return true;
  };
  try {
    fireEvent.click(button);
    await waitFor(() =>
      expect(server.calls.filter((call) => call.method === "PUT")).toHaveLength(
        2,
      ),
    );
    expect(
      server.calls
        .map((call) => [call.path, call.enabled] as const)
        .sort(([left], [right]) => left.localeCompare(right)),
    ).toEqual([
      ["/api/routines/evening/enabled", false],
      ["/api/routines/morning/enabled", false],
    ]);
    expect(asked).toBe(0);
    await view.findByText("2 routines paused");
    expect(
      await view.findByRole("button", { name: "Resume all" }),
    ).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(server.calls.filter((call) => call.enabled === true)).toHaveLength(
        2,
      ),
    );
    expect(await view.findByRole("button", { name: "Pause all" })).toBeTruthy();
  } finally {
    global.confirm = confirm;
  }
});

test("Resume all turns on only what Pause all turned off: one already paused stays off", async () => {
  const server = serving([
    routine("morning"),
    routine("evening", {
      schedule: "Every day at 18:30",
      cron: "30 18 * * *",
      enabled: false,
    }),
  ]);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Pause all" }));
  await waitFor(() =>
    expect(server.calls.filter((call) => call.enabled === false)).toHaveLength(
      1,
    ),
  );
  fireEvent.click(await view.findByRole("button", { name: "Resume all" }));
  await waitFor(() =>
    expect(server.calls.filter((call) => call.enabled === true)).toHaveLength(
      1,
    ),
  );
  expect(server.calls.filter((call) => call.enabled === true)[0]?.path).toBe(
    "/api/routines/morning/enabled",
  );
  expect(
    server.calls.some(
      (call) =>
        call.path === "/api/routines/evening/enabled" && call.enabled === true,
    ),
  ).toBe(false);
  expect(await view.findByRole("button", { name: "Pause all" })).toBeTruthy();
});

test("a routine switched by hand leaves the set: Resume all does not touch it", async () => {
  const server = serving([
    routine("morning"),
    routine("evening", {
      schedule: "Every day at 18:30",
      cron: "30 18 * * *",
    }),
    routine("weekly", {
      schedule: "Mondays at 08:00",
      cron: "0 8 * * 1",
    }),
  ]);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Pause all" }));
  await view.findByRole("button", { name: "Resume all" });

  const morningSwitch = view.getByRole("switch", {
    name: "Enable the routine scheduled Weekdays at 09:00",
  });
  fireEvent.click(morningSwitch);
  await waitFor(() =>
    expect(
      server.calls.some(
        (call) =>
          call.path === "/api/routines/morning/enabled" &&
          call.enabled === true,
      ),
    ).toBe(true),
  );
  fireEvent.click(morningSwitch);
  await waitFor(() =>
    expect(
      server.calls.filter(
        (call) =>
          call.path === "/api/routines/morning/enabled" &&
          call.enabled === false,
      ),
    ).toHaveLength(2),
  );

  const before = server.calls.length;
  fireEvent.click(await view.findByRole("button", { name: "Resume all" }));
  await waitFor(() =>
    expect(
      server.calls.slice(before).filter((call) => call.enabled),
    ).toHaveLength(2),
  );
  expect(
    server.calls
      .slice(before)
      .filter((call) => call.enabled)
      .map((call) => call.path)
      .sort(),
  ).toEqual(["/api/routines/evening/enabled", "/api/routines/weekly/enabled"]);
});

test("keeps the set per list and after leaving the page, and never resumes what it did not pause", async () => {
  const server = serving([routine("morning"), routine("evening")]);
  const first = draw();
  fireEvent.click(await first.findByRole("button", { name: "Pause all" }));
  await first.findByRole("button", { name: "Resume all" });
  first.unmount();
  queryClient.clear();

  const again = draw();
  expect(await again.findByRole("button", { name: "Resume all" })).toBeTruthy();
  again.unmount();

  sessionStorage.clear();
  queryClient.clear();
  const cleared = draw();
  await cleared.findByText("Routine morning");
  // Everything is off and nothing is remembered as this action's, so there is neither a Pause all
  // to turn anything off nor a Resume all that would claim work it did not do.
  expect(cleared.queryByRole("button", { name: "Pause all" })).toBeNull();
  expect(cleared.queryByRole("button", { name: "Resume all" })).toBeNull();
  expect(server.calls.some((call) => call.enabled === true)).toBe(false);
});

test("each Bot's list keeps its own set", async () => {
  const server = serving([
    routine("mine", { agentId: "lead-desk" }),
    routine("mine-too", {
      agentId: "lead-desk",
      schedule: "Every day at 18:30",
      cron: "30 18 * * *",
    }),
    routine("other", { agentId: "writer" }),
    routine("other-too", {
      agentId: "writer",
      schedule: "Every day at 18:30",
      cron: "30 18 * * *",
    }),
  ]);
  const first = draw("lead-desk");
  fireEvent.click(await first.findByRole("button", { name: "Pause all" }));
  await waitFor(() =>
    expect(server.calls.filter((call) => call.enabled === false)).toHaveLength(
      2,
    ),
  );
  expect(server.calls.map((call) => call.path).sort()).toEqual([
    "/api/routines/mine-too/enabled",
    "/api/routines/mine/enabled",
  ]);
  first.unmount();
  queryClient.clear();

  const other = draw("writer");
  expect(await other.findByRole("button", { name: "Pause all" })).toBeTruthy();
  expect(other.queryByRole("button", { name: "Resume all" })).toBeNull();
  fireEvent.click(other.getByRole("button", { name: "Pause all" }));
  await waitFor(() =>
    expect(server.calls.filter((call) => call.enabled === false)).toHaveLength(
      4,
    ),
  );
  expect(
    server.calls
      .filter((call) => call.path.includes("other"))
      .map((call) => call.path)
      .sort(),
  ).toEqual(["/api/routines/other-too/enabled", "/api/routines/other/enabled"]);
});

test("a refusal partway says how many paused and keeps only those in the set", async () => {
  const server = serving(
    [
      routine("morning"),
      routine("evening", {
        schedule: "Every day at 18:30",
        cron: "30 18 * * *",
      }),
      routine("weekly", { schedule: "Mondays at 08:00", cron: "0 8 * * 1" }),
    ],
    false,
    new Set(["evening"]),
  );
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Pause all" }));
  await view.findByText("2 of 3 routines paused; 1 did not pause");
  expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(await view.findByRole("button", { name: "Resume all" })).toBeTruthy();

  // The refusal is below the list, and Resume all turns on only the two it did pause.
  expect(view.getByRole("alert").textContent).toBe("The server is restarting");
  fireEvent.click(view.getByRole("button", { name: "Resume all" }));
  await waitFor(() =>
    expect(server.calls.filter((call) => call.enabled === true)).toHaveLength(
      2,
    ),
  );
  expect(
    server.calls
      .filter((call) => call.enabled === true)
      .map((call) => call.path)
      .sort(),
  ).toEqual(["/api/routines/morning/enabled", "/api/routines/weekly/enabled"]);
});

test("Retry asks only the routines that failed, and then they join the undo set", async () => {
  const server = serving(
    [
      routine("morning"),
      routine("evening", {
        schedule: "Every day at 18:30",
        cron: "30 18 * * *",
      }),
      routine("weekly", { schedule: "Mondays at 08:00", cron: "0 8 * * 1" }),
    ],
    false,
    new Set(["evening"]),
  );
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Pause all" }));
  await view.findByText("2 of 3 routines paused; 1 did not pause");
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  await view.findByText("1 routine paused");
  expect(
    server.calls.filter(
      (call) =>
        call.path === "/api/routines/evening/enabled" && call.enabled === false,
    ),
  ).toHaveLength(2);
  expect(
    server.calls.filter(
      (call) =>
        (call.path === "/api/routines/morning/enabled" ||
          call.path === "/api/routines/weekly/enabled") &&
        call.enabled === false,
    ),
  ).toHaveLength(2);

  fireEvent.click(await view.findByRole("button", { name: "Resume all" }));
  await waitFor(() =>
    expect(server.calls.filter((call) => call.enabled === true)).toHaveLength(
      3,
    ),
  );
});

test("writes at most four routines at a time", async () => {
  const server = serving(
    Array.from({ length: 9 }, (_, index) => routine(`r${index + 1}`)),
    true,
  );
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Pause all" }));
  await waitFor(() => expect(server.started).toBe(4));
  expect(server.maxInFlight).toBe(4);
  for (let released = 0; released < 9; released += 1) {
    await waitFor(() => expect(server.pending.length).toBeGreaterThan(0));
    server.pending.shift()?.();
  }
  expect(await view.findByRole("button", { name: "Resume all" })).toBeTruthy();
  expect(server.started).toBe(9);
  expect(server.maxInFlight).toBe(4);
  expect(server.calls.filter((call) => call.enabled === false)).toHaveLength(9);
});

test("offers nothing for a list with fewer than two routines", async () => {
  serving([routine("only")]);
  const view = draw();
  expect(await view.findByText("Routine only")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Pause all" })).toBeNull();
  expect(view.queryByRole("button", { name: "Resume all" })).toBeNull();
});
