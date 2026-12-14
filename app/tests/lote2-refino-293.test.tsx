import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { RoutinesList } from "@/components/routines/routines-list";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Refino visual, lote 2 (#293): the run history names how a run started in the singular ("Agendada", "Manual").
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(async () => {
  cleanup();
  queryClient.clear();
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function inRouter(node: React.ReactNode) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <>{node}</> }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the run history says how a run started in the singular", async () => {
  await i18n.changeLanguage("pt-BR");
  const started = new Date(Date.now() - 3_600_000).toISOString();
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://x").pathname;
    if (path === "/api/routines")
      return Response.json({
        routines: [
          {
            id: "r1",
            agentId: "a1",
            schedule: "Weekdays at 09:00",
            timezone: "UTC",
            instruction: "Resuma as propostas.",
            title: "Resumo",
            channel: { id: "c1", name: "A", title: "Conversa", gone: false },
            enabled: true,
            nextRunAt: "2099-01-01T09:00:00.000Z",
            lastRun: null,
          },
        ],
        sweep: { lastSweptAt: null, working: true },
      });
    if (path === "/api/routines/r1/runs")
      return Response.json({
        runs: ["schedule", "run_now", "trigger"].map((source, index) => ({
          id: `run-${index}`,
          status: "succeeded",
          startedAt: started,
          finishedAt: started,
          error: null,
          source,
        })),
      });
    return Response.json({ agents: [] });
  }) as typeof fetch;
  const view = inRouter(<RoutinesList />);
  fireEvent.click(await view.findByRole("button", { name: "Resumo" }));
  expect(await view.findByText(/Agendada ·/)).toBeTruthy();
  expect(view.getByText(/Manual ·/)).toBeTruthy();
  expect(view.getByText(/Por gatilho ·/)).toBeTruthy();
  expect(view.queryByText(/Agendadas/)).toBeNull();
});
