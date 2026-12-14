import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { ComputersPage } from "@/components/manage/computers-page";
import { PasswordsPage } from "@/components/passwords/passwords-page";
import { agentKeys } from "@/lib/agents/queries";
import { hostAccessKeys } from "@/lib/computers/host-access";

/**
 * A route a deployment does not serve is a feature that is absent, not a page that failed. The
 * computers fleet and the saved-password vault both 404 on the preview; neither screen may say
 * "couldn't load" or leave an empty heading with no explanation.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function serving(onPath: (path: string) => Response | null) {
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.endsWith("/api/capabilities"))
        return Response.json({ edition: "team" });
      return onPath(path) ?? new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

test("a missing fleet route says computers are unavailable, not that loading failed", async () => {
  serving((path) =>
    path.endsWith("/api/computers/fleet")
      ? new Response(null, { status: 404 })
      : null,
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(hostAccessKeys.status(), {
    connected: false,
    desktop: true,
    grants: [],
    pending: [],
  });
  client.setQueryData(agentKeys.list(false), []);
  client.setQueryData(agentKeys.list(true), []);

  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <ComputersPage /> }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );

  await view.findByText("Computers are unavailable");
  expect(
    view.queryByText("Couldn't load the computers. Reload the page."),
  ).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
});

test("a missing passwords route says unavailable instead of an alert", async () => {
  serving(() => null);

  const view = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <PasswordsPage />
    </QueryClientProvider>,
  );

  await view.findByText("Passwords are unavailable");
  expect(
    view.queryByText("Couldn't load your passwords. Reload the page."),
  ).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
});
