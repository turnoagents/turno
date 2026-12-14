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
import type { RoutinesPage } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * A routine the person named heads its row with their name, and one they didn't keeps its schedule.
 *
 * Found on Windows: the Bot was asked for "a daily routine called Morning briefing" and said its tool
 * couldn't take a title. The tool takes one now, and this is where the person reads it.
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

const PAGE: RoutinesPage = {
  routines: [
    {
      id: "routine-named",
      agentId: "general-assistant",
      schedule: "Every day at 08:00",
      timezone: "Europe/Madrid",
      instruction: "Summarise my unread mail and today's meetings.",
      title: "Morning briefing",
      channel: {
        id: "conversation-briefing",
        name: "General Assistant",
        title: "Briefings",
        gone: false,
      },
      dedicatedChannel: false,
      enabled: true,
      nextRunAt: "2026-11-08T07:00:00.000Z",
      lastRun: null,
    },
    {
      id: "routine-unnamed",
      agentId: "general-assistant",
      schedule: "Weekdays at 18:00",
      timezone: "UTC",
      instruction: "Post the day's open pull requests.",
      title: null,
      channel: {
        id: "conversation-prs",
        name: "General Assistant",
        title: "Pull requests",
        gone: false,
      },
      dedicatedChannel: false,
      enabled: true,
      nextRunAt: "2026-11-09T18:00:00.000Z",
      lastRun: null,
    },
  ],
  sweep: { lastSweptAt: "2026-11-07T07:30:00.000Z", working: true },
};

function draw() {
  global.fetch = (async (input: RequestInfo | URL) =>
    String(input).startsWith("/api/routines")
      ? Response.json(PAGE)
      : Response.json({})) as unknown as typeof fetch;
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

function titleOf(element: HTMLElement) {
  return element.closest('[data-slot="item-title"]')?.textContent;
}

test("a named routine is headed by its name, with its schedule under it", async () => {
  const view = draw();

  const named = await view.findByText("Morning briefing");
  expect(titleOf(named)).toBe("Morning briefing");
  // The schedule is on its own line under the name, with when it runs next.
  expect(view.getByText(/Every day at 08:00/)).toBeTruthy();
  // What it does is read once the row is opened (#294), not on the closed row.
  expect(
    view.queryByText("Summarise my unread mail and today's meetings."),
  ).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Morning briefing" }));
  expect(
    await view.findByText("Summarise my unread mail and today's meetings."),
  ).toBeTruthy();
  expect(view.getByText(/Europe\/Madrid/)).toBeTruthy();
});

/*
 * BETA-UX-2 #14 (CEO walkthrough, issue #70): a card headed by its schedule, with the request
 * repeated below, read as an unfinished row. A routine nobody named is now headed by the first
 * sentence of what it does; the schedule takes the line under it either way.
 */
test("a routine with no name is headed by what it does, and the schedule sits under it", async () => {
  const view = draw();

  const unnamed = await view.findByText("Post the day's open pull requests");
  expect(titleOf(unnamed)).toBe("Post the day's open pull requests");
  // The schedule is still there, on its own line, where it used to be the title.
  expect(view.getByText(/Weekdays at 18:00/)).toBeTruthy();
  // And the whole request is still readable, once the row is opened.
  fireEvent.click(
    view.getByRole("button", { name: "Post the day's open pull requests" }),
  );
  expect(
    await view.findByText("Post the day's open pull requests."),
  ).toBeTruthy();
});
