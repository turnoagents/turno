import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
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
import { RoutinesList } from "@/components/routines/routines-list";
import type {
  RoutineRecord,
  RoutineRunRecord,
  RoutinesPage,
} from "@/lib/routines/queries";
import {
  appIdsOf,
  cronOfCadence,
  durationText,
  modelName,
  modelProviderMark,
  STRIP_LENGTH,
  stripBars,
  untilText,
} from "@/lib/routines/row";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The Routines row in the shape the CEO's references show (#294): name and schedule with the time
 * left, what the Bot reaches → where it posts | its model, the last run's state and a strip of the
 * last twelve. Opened, it carries the latest run, the instructions and the schedule control.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const run = (status: "succeeded" | "failed" | null, hoursAgo: number) => ({
  status,
  startedAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
  finishedAt:
    status === null
      ? null
      : new Date(Date.now() - hoursAgo * 3_600_000 + 41_000).toISOString(),
});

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
    channel: { id: "c1", name: "Lead Desk", title: "Leads", gone: false },
    dedicatedChannel: false,
    enabled: true,
    nextRunAt: new Date(Date.now() + 2 * 3_600_000 + 10 * 60_000).toISOString(),
    lastRun: { status: "succeeded", at: run("succeeded", 3).finishedAt },
    recentRuns: [run("succeeded", 3), run("failed", 27), run("succeeded", 51)],
    ...overrides,
  };
}

type Call = { method: string; path: string; body: unknown };

/** A picture the person added: a data URL, so nothing has to load from a server. */
const PICTURE =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

function serving(
  rows: RoutineRecord[],
  calls: Call[] = [],
  avatarUrl: string | null = null,
  runs: RoutineRunRecord[] = [],
) {
  const runRows =
    runs.length > 0
      ? runs
      : [
          {
            id: "run-1",
            status: "succeeded",
            startedAt: run("succeeded", 3).startedAt,
            finishedAt: run("succeeded", 3).finishedAt,
            error: null,
            summary: "Listed 4 stalled proposals and ranked them by value.",
            source: "schedule",
          },
        ];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const method = init?.method ?? "GET";
    calls.push({
      method,
      path: url.pathname,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url.pathname === "/api/routines" && method === "GET")
      return Response.json({
        routines: rows,
        sweep: { lastSweptAt: new Date().toISOString(), working: true },
      } satisfies RoutinesPage);
    if (/\/api\/routines\/[^/]+\/runs$/.test(url.pathname))
      return Response.json({ runs: runRows });
    if (url.pathname === "/api/plugins/for/lead-desk")
      return Response.json({
        tools: [
          {
            ref: "gmail/GMAIL_FETCH",
            toolName: "x",
            description: "",
            inputSchema: {},
          },
        ],
        skills: [],
      });
    if (url.pathname.startsWith("/api/agents"))
      return Response.json(
        url.pathname === "/api/agents/lead-desk"
          ? {
              agent: {
                id: "lead-desk",
                name: "Lead Desk",
                model: { provider: "anthropic", model: "claude-sonnet-5-5" },
              },
            }
          : {
              agents: [
                {
                  id: "lead-desk",
                  name: "Lead Desk",
                  title: "Lead Desk",
                  roleDescription: "Reads the leads",
                  avatarSeed: "turno2:squircle:focus:none:violet",
                  avatarImageUrl: avatarUrl,
                  visibility: "visible",
                  endpoint: null,
                  builtIn: true,
                  hasAuth: true,
                },
              ],
            },
      );
    return Response.json({ accepted: true });
  }) as typeof fetch;
}

function draw() {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <RoutinesList /> }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The conversation panel's own list: one Bot, embedded in a narrow column. */
function drawEmbedded() {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <RoutinesList agentId="lead-desk" embedded />,
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the strip is twelve places, oldest first, with the empty ones on the left", () => {
  const bars = stripBars([
    { status: "failed", startedAt: "2026-11-17T09:00:00Z", finishedAt: null },
    {
      status: "succeeded",
      startedAt: "2026-11-16T09:00:00Z",
      finishedAt: null,
    },
  ]);
  expect(bars).toHaveLength(STRIP_LENGTH);
  expect(bars.slice(0, 10).every((bar) => bar.kind === "empty")).toBe(true);
  // Newest first in, oldest first out: the older success sits before the newer failure.
  expect(bars.slice(10).map((bar) => bar.kind)).toEqual(["ok", "failed"]);
  // An open run and one waiting for the person are neither a failure nor a success.
  expect(
    stripBars([
      { status: null, startedAt: "2026-11-17T09:00:00Z", finishedAt: null },
    ])[STRIP_LENGTH - 1]?.kind,
  ).toBe("running");
});

test("the time left, the length of a run, a model's name and the cron the control writes", () => {
  const now = Date.parse("2026-11-18T10:00:00Z");
  expect(untilText("2026-11-18T12:10:30Z", now)).toBe("2 h 10 min");
  expect(untilText("2026-11-21T19:00:00Z", now)).toBe("3 d 9 h");
  expect(untilText("2026-11-18T10:10:36Z", now)).toBe("10 min");
  expect(untilText("2026-11-18T10:03:36Z", now)).toBe("3 min 36 s");
  expect(durationText("2026-11-18T09:00:00Z", "2026-11-18T09:00:41Z")).toBe(
    "41 s",
  );
  expect(durationText("2026-11-18T09:00:00Z", null)).toBeNull();
  expect(modelName("claude-sonnet-5-5")).toBe("Claude Sonnet 5.5");
  expect(modelName("gpt-6-astra")).toBe("GPT-6 Astra");
  expect(modelProviderMark("anthropic")).toBe("anthropic");
  expect(modelProviderMark("a-small-lab")).toBeNull();
  expect(cronOfCadence({ repeat: "weekdays", time: "09:05", weekday: 1 })).toBe(
    "5 9 * * 1-5",
  );
  expect(cronOfCadence({ repeat: "weekly", time: "16:00", weekday: 5 })).toBe(
    "0 16 * * 5",
  );
  expect(cronOfCadence({ repeat: "hourly", time: "00:15", weekday: 1 })).toBe(
    "15 * * * *",
  );
});

test("an app is named once however many tools it has, and built-in capabilities are not apps", () => {
  expect(
    appIdsOf([
      "gmail/GMAIL_FETCH",
      "gmail/GMAIL_SEND",
      "@research/web",
      "slack/SLACK_LIST",
    ]),
  ).toEqual(["gmail", "slack"]);
});

test("a row says when it runs and when next, and draws twelve bars for its runs", async () => {
  serving([routine()]);
  const view = draw();
  await view.findByText("Morning triage");
  expect(view.getByText(/Weekdays at 09:00/)).toBeTruthy();
  expect(view.getByText(/Next run in 2 h 10 min/)).toBeTruthy();
  const strip = view.getByTestId("run-strip");
  expect(strip.children).toHaveLength(STRIP_LENGTH);
  expect(
    [...strip.children].filter(
      (bar) => bar.getAttribute("data-kind") === "failed",
    ),
  ).toHaveLength(1);
});

test("a paused routine says Paused instead of a next run", async () => {
  serving([routine({ enabled: false })]);
  const view = draw();
  await view.findByText("Morning triage");
  expect(view.getByText(/Paused/)).toBeTruthy();
  expect(view.queryByText(/Next run in/)).toBeNull();
  expect(view.getByTestId("routine-row").getAttribute("data-enabled")).toBe(
    "false",
  );
});

test("a failed last run reads as failed, in words", async () => {
  serving([
    routine({
      lastRun: { status: "failed", at: run("failed", 1).finishedAt },
      recentRuns: [run("failed", 1)],
    }),
  ]);
  const view = draw();
  expect(await view.findByText(/Failed /)).toBeTruthy();
});

test("a run that could not reach its agent says Failed in, not Posted to (#603)", async () => {
  const failed = run("failed", 1);
  serving(
    [
      routine({
        lastRun: { status: "failed", at: failed.finishedAt },
        recentRuns: [failed],
      }),
    ],
    [],
    null,
    [
      {
        id: "run-unreachable",
        status: "failed",
        startedAt: failed.startedAt,
        finishedAt: failed.finishedAt,
        error: "agent_unreachable",
        summary: "agent_unreachable",
        source: "run_now",
      },
    ],
  );
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Morning triage" }));
  expect(await view.findByText(/Failed in/)).toBeTruthy();
  expect(view.queryByText(/Posted to/)).toBeNull();
  expect(
    (await view.findAllByText(/couldn't reach this routine's agent/)).length,
  ).toBeGreaterThan(0);
});

test("a run that finished on the server stops saying Running… on the card (#559)", async () => {
  /*
   * The list page's `lastRun` is a snapshot taken when it opened; the run's own read is polled. A
   * card whose last run was open must follow that read, or "Executando…" outlives the run it names.
   */
  const started = run(null, 0);
  serving([
    routine({
      lastRun: { status: null, at: started.startedAt },
      recentRuns: [started],
    }),
  ]);
  const view = draw();
  await view.findByText("Running…");
  await view.findByText(/Last run /);
  expect(view.queryByText("Running…")).toBeNull();
});

test("routines are cards in two columns, each with its agent's real face", async () => {
  serving([routine(), routine({ id: "routine-2", title: "Afternoon sweep" })]);
  const view = draw();
  await view.findByText("Afternoon sweep");
  const grid = view.getByTestId("routines-grid").firstElementChild;
  expect(grid?.className).toContain("min-[900px]:grid-cols-2");
  const cards = view.getAllByTestId("routine-row");
  expect(cards).toHaveLength(2);
  for (const card of cards) {
    // The Turno face itself, not an abstract avatar: the agent is recognisable on the card.
    expect(within(card).getByTestId("bot-turno-face")).toBeTruthy();
    expect(within(card).getByRole("link", { name: /Lead Desk/ })).toBeTruthy();
  }
  // An open card takes the whole line, so its history keeps a readable measure.
  fireEvent.click(view.getAllByRole("button", { name: /Morning triage/ })[0]);
  expect(cards[0]?.className).toContain("min-[900px]:col-span-2");
});

test("a Bot with a picture of its own shows it on the routine card (#376, D03)", async () => {
  serving([routine()], [], PICTURE);
  const view = draw();
  await view.findByText("Morning triage");
  const card = view.getAllByTestId("routine-row")[0];
  // The picture the person chose in Change appearance, not the generated face.
  const photo = card?.querySelector("img");
  expect(photo?.getAttribute("src")).toBe(PICTURE);
});

test("embedded in a conversation panel, the cards stay in one column", async () => {
  serving([routine(), routine({ id: "routine-2", title: "Afternoon sweep" })]);
  const view = drawEmbedded();
  await view.findByText("Afternoon sweep");
  const grid = view.getByTestId("routines-grid").firstElementChild;
  expect(grid?.className).toContain("grid-cols-1");
  expect(grid?.className).not.toContain("min-[900px]:grid-cols-2");
  fireEvent.click(view.getByRole("button", { name: /Morning triage/ }));
  const card = view.getAllByTestId("routine-row")[0];
  // `col-span-2` in a one-column grid would create an implicit second column.
  expect(card?.className).not.toContain("min-[900px]:col-span-2");
});

test("opened, the row shows the latest run, the instructions and the schedule with its cron", async () => {
  serving([routine()]);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Morning triage" }));
  expect(await view.findByText("Latest run")).toBeTruthy();
  expect(view.getByText("Read the new leads and rank them.")).toBeTruthy();
  expect((await view.findByTestId("cron-text")).textContent).toBe(
    "0 9 * * 1-5",
  );
  // The model reads by its name, from the Bot's own record.
  // Once under the mark on the row, once in the latest run's line.
  expect((await view.findAllByText(/Claude Sonnet 5\.5/)).length).toBe(2);
});

test("Run now uses the route that already starts a routine, and nothing new", async () => {
  const calls: Call[] = [];
  serving([routine()], calls);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Morning triage" }));
  fireEvent.click(
    await view.findByRole("button", { name: /^Run the routine scheduled/ }),
  );
  await waitFor(() =>
    expect(
      calls.some(
        (call) =>
          call.method === "POST" && call.path === "/api/routines/routine-1/run",
      ),
    ).toBe(true),
  );
});

test("choosing Daily saves one field, the cron, through the schedule route", async () => {
  const calls: Call[] = [];
  serving([routine()], calls);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Morning triage" }));
  fireEvent.click(await view.findByRole("tab", { name: "Daily" }));
  await waitFor(() =>
    expect(
      calls.find(
        (call) =>
          call.method === "PUT" &&
          call.path === "/api/routines/routine-1/schedule",
      )?.body,
    ).toEqual({ cron: "0 9 * * *" }),
  );
});

test("a schedule the control cannot read shows its cron and sends the person to the agent", async () => {
  serving([
    routine({ cadence: null, cron: "0 9 1 * *", schedule: "0 9 1 * *" }),
  ]);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Morning triage" }));
  expect(
    await view.findByText("This schedule is changed by asking the agent."),
  ).toBeTruthy();
  expect(view.queryByRole("tab", { name: "Daily" })).toBeNull();
});

test("the latest run says what the agent did, and the history carries one line for each run", async () => {
  serving([routine()]);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Morning triage" }));
  expect((await view.findByTestId("latest-run-summary")).textContent).toBe(
    "Listed 4 stalled proposals and ranked them by value.",
  );
  // The history draws the same run as one line, with the whole text in the tooltip.
  const line = await view.findByTestId("run-summary");
  expect(line.getAttribute("title")).toBe(
    "Listed 4 stalled proposals and ranked them by value.",
  );
});

test("Open conversation lands on the run's own conversation, not the routine's destination (#545)", async () => {
  /*
   * #327 gives every firing an archived conversation of its own and records it on the run row. The
   * routine's `channel` is only where the run reports, so a link to it showed none of what the run
   * asked or answered — the P3 half of the dogfood report. The server now sends the run's own id;
   * this is the link reading it.
   */
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/routines" && method === "GET")
      return Response.json({
        routines: [routine()],
        sweep: { lastSweptAt: new Date().toISOString(), working: true },
      } satisfies RoutinesPage);
    if (/\/api\/routines\/[^/]+\/runs$/.test(url.pathname))
      return Response.json({
        runs: [
          {
            id: "run-1",
            status: "succeeded",
            startedAt: run("succeeded", 3).startedAt,
            finishedAt: run("succeeded", 3).finishedAt,
            error: null,
            summary: "DOGFOOD: DOGFOOD-ROTINA-OK",
            source: "run_now",
            executionChannelId: "exec-1",
          },
        ],
      });
    if (url.pathname.startsWith("/api/agents"))
      return Response.json({ agents: [], agent: null });
    if (url.pathname === "/api/plugins/for/lead-desk")
      return Response.json({ tools: [], skills: [] });
    return Response.json({ accepted: true });
  }) as typeof fetch;

  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Morning triage" }));
  const link = await view.findByRole("link", { name: "Open conversation" });
  expect(link.getAttribute("href")).toBe("/channel/exec-1");
});

test("a run with no conversation of its own keeps linking to the routine's destination (#545)", async () => {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/routines" && method === "GET")
      return Response.json({
        routines: [routine()],
        sweep: { lastSweptAt: new Date().toISOString(), working: true },
      } satisfies RoutinesPage);
    if (/\/api\/routines\/[^/]+\/runs$/.test(url.pathname))
      return Response.json({
        runs: [
          {
            id: "run-1",
            status: "succeeded",
            startedAt: run("succeeded", 3).startedAt,
            finishedAt: run("succeeded", 3).finishedAt,
            error: null,
            summary: null,
            source: "run_now",
            executionChannelId: null,
          },
        ],
      });
    if (url.pathname.startsWith("/api/agents"))
      return Response.json({ agents: [], agent: null });
    if (url.pathname === "/api/plugins/for/lead-desk")
      return Response.json({ tools: [], skills: [] });
    return Response.json({ accepted: true });
  }) as typeof fetch;

  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Morning triage" }));
  const link = await view.findByRole("link", { name: "Open conversation" });
  expect(link.getAttribute("href")).toBe("/channel/c1");
});
