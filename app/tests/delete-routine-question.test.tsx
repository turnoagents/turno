import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { RoutinesList } from "@/components/routines/routines-list";
import { settleReactWork } from "./settle-react-work";

/**
 * A routine's delete question names the routine, the way its row does.
 *
 * It asked "Delete "Weekdays at 09:00"?" — the schedule — while the row above said "Corujices".
 * Ported from CopilotKit/OpenBot, #1563 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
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

const ROUTINE = {
  id: "routine-1",
  agentId: "lead-desk",
  schedule: "Weekdays at 09:00",
  timezone: "Europe/Madrid",
  instruction: "Send me a summary of yesterday's new leads",
  title: "Owl facts",
  channel: {
    id: "conversation-1",
    name: "Lead Desk",
    title: "Leads",
    gone: false,
  },
  enabled: true,
  nextRunAt: "2099-01-01T08:00:00.000Z",
  lastRun: null,
};

function serving(routine: typeof ROUTINE) {
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://x").pathname;
    if (path === "/api/routines")
      return Response.json({
        routines: [routine],
        sweep: { lastSweptAt: null, working: true },
      });
    if (path.endsWith("/runs")) return Response.json({ runs: [] });
    if (path.startsWith("/api/agents")) return Response.json({ agents: [] });
    return Response.json({});
  }) as typeof fetch;
}

function draw() {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <RoutinesList /> }),
  });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the delete question quotes the routine's name, not its schedule", async () => {
  serving(ROUTINE);
  const view = draw();

  // Delete is on the open row (#294).
  fireEvent.click(await view.findByRole("button", { name: "Owl facts" }));
  fireEvent.click(
    await view.findByRole("button", { name: "Delete “Owl facts”?" }),
  );

  expect(
    await view.findByRole("dialog", { name: "Delete “Owl facts”?" }),
  ).toBeTruthy();
  expect(view.queryByText('Delete "Weekdays at 09:00"?')).toBeNull();
});

test("a routine with no name still asks, naming the kind of thing", async () => {
  serving({ ...ROUTINE, title: "" });
  const view = draw();

  // Unnamed, the row is headed by what it does.
  fireEvent.click(
    await view.findByRole("button", { name: /^Send me a summary of/ }),
  );
  fireEvent.click(
    await view.findByRole("button", { name: "Delete this routine?" }),
  );

  expect(
    await view.findByRole("dialog", { name: "Delete this routine?" }),
  ).toBeTruthy();
});
