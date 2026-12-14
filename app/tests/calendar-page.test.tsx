import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setSystemTime,
  test,
} from "bun:test";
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
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { MonthGrid } from "@/components/calendar/calendar-grid";
import { MobileDayAgenda } from "@/components/calendar/calendar-mobile";
import {
  CALENDAR_MODES,
  CalendarToolbar,
  CalendarView,
  initialMode,
  modeForWidth,
} from "@/components/calendar/calendar-page";
import { SegmentedControl } from "@/components/ui/segmented-control";
import i18n from "@/i18n";
import { rangeFor, startOfDay } from "@/lib/calendar/date";
import type { CalendarItem, CalendarMode } from "@/lib/calendar/types";
import { settleReactWork } from "./settle-react-work";

/*
 * The calendar page against the server's contract (#328): the four modes, the agent filter and the
 * popover that pauses or opens the routine. The window is answered by the mock, never by cron logic
 * in the browser.
 */

const originalFetch = globalThis.fetch;

beforeAll(async () => {
  setSystemTime(now);
  GlobalRegistrator.register();
  await i18n.changeLanguage("en");
  // The page opens on the week when the window has room for one.
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

beforeEach(() => {
  setSystemTime(now);
});

afterAll(async () => {
  setSystemTime();
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

afterEach(cleanup);

/** The clock is fixed: the test must not depend on the day it runs (#617). */
const now = new Date("2026-11-18T12:00:00-03:00");
/** The month grid names the current day; the fixed clock makes it November 18. */
const TODAY_LABEL = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
}).format(now);
const at = (hour: number, minute = 0) =>
  new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    hour,
    minute,
  ).toISOString();

function agent(id: string, name: string, seed: string) {
  return { id, name, avatarSeed: seed, avatarImageUrl: null };
}

const RUMO = agent("agent-0", "Rumo", "turno2:circle:calm:none:teal");
const FAROL = agent("agent-1", "Farol", "turno2:squircle:focus:none:violet");

function routine(overrides: Partial<CalendarItem> = {}): CalendarItem {
  return {
    id: "routine:1:1",
    kind: "routine",
    title: "Morning routine",
    start: at(9),
    end: at(9, 30),
    allDay: false,
    date: null,
    agent: RUMO,
    status: "scheduled",
    paused: false,
    estimatedMinutes: 30,
    durationMinutes: null,
    href: null,
    routine: {
      id: "routine-1",
      title: "Morning routine",
      schedule: "Every day at 09:00",
      cron: "0 9 * * *",
      timezone: "America/Sao_Paulo",
      enabled: true,
      everyNWeeks: null,
      anchorAt: null,
      channelId: "channel-1",
      channelName: "Conversa",
      channelDeleted: false,
    },
    run: null,
    task: null,
    lastRun: {
      status: "succeeded",
      finishedAt: at(8),
      summary: "Briefing sent.",
    },
    summary: false,
    occurrenceCount: 1,
    recurrence: null,
    ...overrides,
  };
}

function task(overrides: Partial<CalendarItem> = {}): CalendarItem {
  return {
    id: "task:1",
    kind: "task",
    title: "Send proposal",
    start: null,
    end: null,
    allDay: true,
    date: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`,
    agent: FAROL,
    status: "in_progress",
    paused: null,
    estimatedMinutes: null,
    durationMinutes: null,
    href: "/tasks/board?card=card-1",
    routine: null,
    run: null,
    task: {
      id: "task-1",
      boardItemId: "card-1",
      dueOn: "2026-11-18",
      status: "in_progress",
      channelId: null,
    },
    lastRun: null,
    summary: false,
    occurrenceCount: 1,
    recurrence: null,
    ...overrides,
  };
}

function serving(items: CalendarItem[]) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.startsWith("/api/calendar"))
      return Response.json({
        items,
        truncated: false,
        window: { from: "", to: "", timezone: "America/Sao_Paulo" },
      });
    return Response.json({});
  }) as typeof fetch;
}

function CalendarRoute() {
  const [mode, setMode] = useState<CalendarMode>(initialMode);
  const [anchor, setAnchor] = useState<Date>(() => startOfDay(new Date()));
  return (
    <div>
      <CalendarToolbar anchor={anchor} mode={mode} onAnchorChange={setAnchor} />
      <SegmentedControl
        aria-label="View"
        onValueChange={(value) => setMode(value as CalendarMode)}
        options={CALENDAR_MODES.map((entry) => ({
          id: entry.id,
          label: entry.label,
        }))}
        value={mode}
      />
      <CalendarView
        anchor={anchor}
        mode={mode}
        onAnchorChange={setAnchor}
        onModeChange={setMode}
      />
    </div>
  );
}

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute({ component: Outlet });
  const calendar = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: CalendarRoute,
  });
  const bot = createRoute({
    getParentRoute: () => root,
    path: "/bots/$agentId/routines",
    component: () => <p>Routines</p>,
  });
  const board = createRoute({
    getParentRoute: () => root,
    path: "/tasks/board",
    component: () => <p>Board</p>,
  });
  const channel = createRoute({
    getParentRoute: () => root,
    path: "/channel/$channelId",
    component: () => <p>Channel</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([calendar, bot, board, channel]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("a phone width opens on the day, not a squeezed week (#597)", () => {
  const media = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  try {
    expect(initialMode()).toBe("day");
  } finally {
    window.matchMedia = media;
  }
});

test("a window that shrinks leaves Week for the Day (#597)", () => {
  expect(modeForWidth("week", true)).toBe("day");
  expect(modeForWidth("workweek", true)).toBe("day");
  expect(modeForWidth("week", false)).toBe("week");
  expect(modeForWidth("day", true)).toBe("day");
});

test("short firings at nearly the same time are one chip with +N (#597)", async () => {
  serving([
    routine({
      id: "run:1",
      title: "Sweep 1",
      start: at(14, 35),
      end: at(14, 40),
    }),
    routine({
      id: "run:2",
      title: "Sweep 2",
      start: at(14, 40),
      end: at(14, 45),
    }),
    routine({
      id: "run:3",
      title: "Sweep 3",
      start: at(14, 45),
      end: at(14, 50),
    }),
  ]);
  const view = draw();
  const plus = await view.findByText("+2");
  expect(plus).toBeTruthy();
  fireEvent.click(plus);
  for (const title of ["Sweep 1", "Sweep 2", "Sweep 3"]) {
    expect((await view.findAllByText(title)).length).toBeGreaterThan(0);
  }
  expect(await view.findByText(/3 at/)).toBeTruthy();
});

test("the agent filter is a menu on a phone, with the same chips (#597)", async () => {
  serving([routine()]);
  const view = draw();
  const menu = await view.findByRole("button", {
    name: "Filter by agent",
  });
  fireEvent.click(menu);
  expect(await view.findAllByRole("button", { name: /Rumo/ })).not.toHaveLength(
    0,
  );
});

test("the week draws the routine, the run and the all-day task", async () => {
  serving([
    routine(),
    routine({
      id: "routine:2:2",
      title: "Nightly sweep",
      start: at(10),
      end: at(10, 15),
      agent: FAROL,
    }),
    task(),
  ]);
  const view = draw();
  const grid = await view.findByTestId("calendar-time-grid");
  expect(within(grid).getByText("Morning routine")).toBeTruthy();
  expect(within(grid).getByText("Nightly sweep")).toBeTruthy();
  expect(within(grid).getByText("Send proposal")).toBeTruthy();
  expect(view.getAllByTestId("bot-turno-face").length).toBeGreaterThan(2);
});

test("a block opens the popover with the agent, the recurrence and its two actions", async () => {
  serving([routine()]);
  const view = draw();
  const grid = await view.findByTestId("calendar-time-grid");
  const block = await within(grid).findByRole("button", {
    name: /Morning routine/,
  });
  fireEvent.click(block);
  await view.findByText("Last result");
  const popover = view.getByRole("dialog");
  expect(within(popover).getByText("Every day at 09:00")).toBeTruthy();
  expect(within(popover).getByText("Rumo")).toBeTruthy();
  expect(within(popover).getByRole("button", { name: "Pause" })).toBeTruthy();
  expect(
    within(popover)
      .getByText("Edit routine")
      .closest("a")
      ?.getAttribute("href"),
  ).toBe("/bots/agent-0/routines");
  expect(
    within(popover)
      .getByRole("link", { name: /See the run/ })
      .getAttribute("href"),
  ).toBe("/channel/channel-1");
});

test("the recurrence is read in the screen's language, not the server's", async () => {
  serving([routine()]);
  await i18n.changeLanguage("pt-BR");
  try {
    const view = draw();
    const grid = await view.findByTestId("calendar-time-grid");
    fireEvent.click(
      await within(grid).findByRole("button", { name: /Morning routine/ }),
    );
    const popover = await view.findByRole("dialog");
    expect(within(popover).getByText("Todos os dias às 09:00")).toBeTruthy();
    expect(within(popover).queryByText("Every day at 09:00")).toBeNull();
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("the agent chip turns that agent's items off and on", async () => {
  serving([routine(), task()]);
  const view = draw();
  const grid = await view.findByTestId("calendar-time-grid");
  expect(within(grid).getByText("Morning routine")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Rumo" }));
  expect(within(grid).queryByText("Morning routine")).toBeNull();
  expect(within(grid).getByText("Send proposal")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Rumo" }));
  expect(await within(grid).findByText("Morning routine")).toBeTruthy();
});

test("an empty range still draws the week and says there is nothing", async () => {
  serving([]);
  const view = draw();
  expect(await view.findByTestId("calendar-time-grid")).toBeTruthy();
  expect(view.getAllByText("Nothing scheduled.").length).toBeGreaterThan(0);
});

test("the month opens on the last day of the month in São Paulo when UTC is already next month", async () => {
  const previous = process.env.TZ;
  process.env.TZ = "America/Sao_Paulo";
  try {
    // 30 Nov 23:30 in São Paulo is already 1 Dec in UTC. The month the person sees is November.
    const lastDay = new Date("2026-12-01T02:30:00Z");
    expect(lastDay.getMonth()).toBe(10);
    setSystemTime(lastDay);
    serving([]);
    const view = draw();
    fireEvent.click(await view.findByRole("button", { name: "Month" }));
    expect(await view.findByTestId("calendar-month-grid")).toBeTruthy();
    expect(view.getByText("November 2026")).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Monday, November 30" }),
    ).toBeTruthy();
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
    setSystemTime(now);
  }
});

test("the month keeps three items per day and counts the rest", async () => {
  serving([
    routine(),
    task(),
    task({ id: "task:2", title: "Second task" }),
    task({ id: "task:3", title: "Third task" }),
    task({ id: "task:4", title: "Fourth task" }),
  ]);
  const view = draw();
  const grid = await view.findByTestId("calendar-time-grid");
  await within(grid).findByText("Morning routine");
  fireEvent.click(view.getByRole("button", { name: "Month" }));
  expect(await view.findByTestId("calendar-month-grid")).toBeTruthy();
  expect(view.getAllByText("+2").length).toBeGreaterThan(0);
  // A day opens its own view, where the items have room.
  fireEvent.click(
    view.getByRole("button", { name: new RegExp(`${TODAY_LABEL}$`) }),
  );
  expect(await view.findByTestId("calendar-time-grid")).toBeTruthy();
});

test("the month groups two routines at the same time (#708 r2)", async () => {
  const day = startOfDay(new Date());
  const items = [
    routine({
      id: "g1",
      title: "Contatos da manhã",
      start: at(8),
      end: at(8, 45),
    }),
    routine({
      id: "g2",
      title: "Revisar currículos",
      start: at(8),
      end: at(8, 30),
    }),
  ];
  const view = render(
    <MonthGrid days={[day]} items={items} onOpenDay={() => {}} />,
  );
  expect(await view.findByText("2 routines")).toBeTruthy();
});

test("all-day band formats frequent and running routines as in Figma (#708 r3)", async () => {
  serving([
    routine({
      id: "freq:1",
      title: "Check emails",
      allDay: true,
      summary: true,
      occurrenceCount: 13,
      status: "scheduled",
    }),
    routine({
      id: "freq:2",
      title: "Monitor inbox",
      allDay: true,
      summary: true,
      occurrenceCount: 13,
      status: "running",
    }),
  ]);
  const view = draw();
  const grid = await view.findByTestId("calendar-time-grid");
  expect(await within(grid).findByText("Check emails · 13×")).toBeTruthy();
  expect(within(grid).getByText("Monitor inbox · now")).toBeTruthy();
});

/** A component under the providers a screen has: a query client and a router with /bots. */
function inShell(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute({ component: () => <>{node}</> });
  const bots = createRoute({
    getParentRoute: () => root,
    path: "/bots",
    component: () => <p>Bots</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([bots]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("mobile agenda draws the week strip, day cards and now line (#708 r3)", async () => {
  const day = startOfDay(new Date());
  const days = rangeFor("week", day).days;
  /* The header's bell reads the attention count and links to /bots: a query client and a router. */
  const agenda = (
    <MobileDayAgenda
      anchor={day}
      days={days}
      items={[
        routine({
          id: "m:all",
          title: "Check emails",
          allDay: true,
          summary: true,
          status: "running",
        }),
        routine({
          id: "m:1",
          title: "Morning contacts",
          start: at(8),
          end: at(8, 30),
          status: "succeeded",
        }),
      ]}
      onNew={() => {}}
      onSelectDay={() => {}}
      onToday={() => {}}
    />
  );
  const view = inShell(agenda);
  await view.findByTestId("calendar-mobile-week-strip");
  expect(view.getByTestId("calendar-mobile-week-strip")).toBeTruthy();
  expect(view.getByText("Check emails · running now")).toBeTruthy();
  expect(view.getByText("Morning contacts")).toBeTruthy();
  expect(view.getByTestId("calendar-mobile-now")).toBeTruthy();
});
