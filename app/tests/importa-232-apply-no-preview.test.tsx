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
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ImportScreen } from "@/components/settings/import/import-screen";
import i18n from "@/i18n";
import type { ImportPreview, ImportReport } from "@/lib/imports/types";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * #232 — the import screen stops asking for a preview once the apply has read the package.
 *
 * The real bug: after a successful apply the screen invalidated every query, the preview refetched,
 * and the server answered 409 because the staged package is deleted when the apply consumes it. The
 * finished screen stayed right, but the request was wrong and could surface as an error in another
 * state. This draws the screen against a fake `fetch` that counts the calls and answers the second
 * preview with the same 409 the server gives.
 */

const PREVIEW: ImportPreview = {
  counts: {
    agents: 4,
    skills: 3,
    routines: 2,
    memories: 5,
    conversations: 2,
    messages: 12,
  },
  secretsRemoved: 3,
  window: { days: 90, since: "2026-08-19T12:17:55.434Z" },
  excludedConversations: [
    {
      id: "thread-1",
      title: "Planejamento antigo",
      agentName: "Ana",
      messages: 12,
      reason: "outside_window",
    },
  ],
  excludedTotal: 1,
  nextAfter: null,
  warnings: [],
};

const REPORT: ImportReport = {
  applied: true,
  counts: PREVIEW.counts,
  created: 231,
  updated: 0,
  unchanged: 0,
  secretsRemoved: PREVIEW.secretsRemoved,
  window: PREVIEW.window,
};

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  await i18n.changeLanguage("en");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
let previewPosts = 0;
let applyPosts = 0;

beforeEach(() => {
  previewPosts = 0;
  applyPosts = 0;
  queryClient.clear();
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      const path = url.split("?")[0] ?? url;
      const method = init?.method ?? "GET";
      if (path === "/api/me") {
        return Response.json({
          user: {
            id: "person-1",
            email: "admin@example.test",
            role: "admin",
            onboarding: { step: 3, completedAt: "2026-11-01T10:00:00.000Z" },
          },
          version: "test",
        });
      }
      if (path === "/api/imports/preview" && method === "POST") {
        previewPosts += 1;
        // The package is gone after the apply, exactly as the route says.
        if (previewPosts > 1) {
          return Response.json(
            {
              code: "import.source_unavailable",
              error: "The staged bundle is no longer available.",
            },
            { status: 409 },
          );
        }
        return Response.json(PREVIEW);
      }
      if (path === "/api/imports/apply" && method === "POST") {
        applyPosts += 1;
        return Response.json(REPORT);
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  global.fetch = originalFetch;
});

function draw() {
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/settings/import",
    component: ImportScreen,
  });
  const stub = (path: string) =>
    createRoute({ getParentRoute: () => root, path, component: () => null });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/settings/import"] }),
    routeTree: root.addChildren([
      page,
      stub("/settings/ai"),
      stub("/settings/connected-accounts"),
      stub("/bots"),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("after the apply there is no second preview request", async () => {
  const user = userEvent.setup({ document });
  const view = draw();

  await user.click(
    await view.findByRole("button", { name: /^OpenBot/ }, { timeout: 10_000 }),
  );
  const sheet = await view.findByRole("dialog", {}, { timeout: 10_000 });
  await user.type(within(sheet).getByLabelText("Bundle code"), "demo-232");
  await user.click(within(sheet).getByRole("button", { name: "Simulate" }));

  await within(sheet).findByText("What will arrive", {}, { timeout: 10_000 });
  expect(previewPosts).toBe(1);

  await user.click(within(sheet).getByRole("button", { name: "Import" }));
  const dialogs = await view.findAllByRole("dialog");
  const confirmation = dialogs[dialogs.length - 1] as HTMLElement;
  await user.click(
    within(confirmation).getByRole("button", { name: "Import" }),
  );

  await view.findByText(
    "Import finished: 231 items created, none updated.",
    {},
    { timeout: 10_000 },
  );
  // Give React Query time to run whatever invalidation the old code scheduled.
  await new Promise((resolve) => setTimeout(resolve, 150));

  expect(applyPosts).toBe(1);
  expect(previewPosts).toBe(1);
});
