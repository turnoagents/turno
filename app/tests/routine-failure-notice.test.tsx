import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { RoutineFailureNotice } from "@/components/routines/routine-failure-notice";
import i18n from "@/i18n";
import type {
  RoutineRecord,
  RoutineRunRecord,
  RoutinesPage,
} from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * #603: a routine that failed says so in the conversation it was meant to post in.
 *
 * The firing runs in an isolated archived conversation, so the failed run row lived only on the
 * routines page and the calendar. The origin conversation was empty and its card said "Posted to"
 * even when nothing had been posted. This notice reads the same run row and says what happened and
 * what to do, in the person's language.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = global.fetch;

function routine(): RoutineRecord {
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
    nextRunAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
    lastRun: { status: "failed", at: new Date().toISOString() },
    recentRuns: [
      {
        status: "failed",
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
      },
    ],
  };
}

function serving(runs: RoutineRunRecord[]) {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://x");
    if (url.pathname === "/api/routines")
      return Response.json({
        routines: [routine()],
        sweep: { lastSweptAt: new Date().toISOString(), working: false },
      } satisfies RoutinesPage);
    if (url.pathname === "/api/routines/routine-1/runs")
      return Response.json({ runs });
    return Response.json({});
  }) as typeof fetch;
}

function draw() {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <RoutineFailureNotice channelId="c1" />,
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const failed: RoutineRunRecord = {
  id: "run-unreachable",
  status: "failed",
  startedAt: new Date().toISOString(),
  finishedAt: new Date().toISOString(),
  error: "agent_unreachable",
  summary: "agent_unreachable",
  source: "schedule",
};

test("a failed routine is explained in the origin conversation, with what to do", async () => {
  serving([failed]);
  const view = draw();
  const notice = await view.findByTestId("routine-failure-notice");
  expect(notice.textContent).toContain("The routine failed");
  expect(notice.textContent).toContain("Morning triage");
  expect(notice.textContent).toContain(
    "I couldn't reach this routine's agent.",
  );
  expect(notice.textContent).toContain("If it keeps failing");
  expect(notice.textContent).toContain("Open routines");
});

test("the same notice speaks Portuguese when the interface does", async () => {
  const language = i18n.language;
  await i18n.changeLanguage("pt-BR");
  try {
    serving([failed]);
    const view = draw();
    const notice = await view.findByTestId("routine-failure-notice");
    expect(notice.textContent).toContain("A rotina falhou");
    expect(notice.textContent).toContain(
      "Não consegui falar com o agente desta rotina.",
    );
    expect(notice.textContent).toContain("Se continuar falhando");
    expect(notice.textContent).toContain("Abrir rotinas");
  } finally {
    await i18n.changeLanguage(language);
  }
});

test("a routine that did not fail leaves the conversation without the notice", async () => {
  serving([{ ...failed, status: "succeeded", error: null, summary: "Done." }]);
  const view = draw();
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(view.queryByTestId("routine-failure-notice")).toBeNull();
});
