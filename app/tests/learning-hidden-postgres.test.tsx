import { afterAll, beforeAll, expect, test } from "bun:test";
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
import { render, waitFor } from "@testing-library/react";
import { deploymentKeys } from "@/lib/deployment/queries";
import { LearningSettingsPage } from "@/routes/_authed/settings/learning";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(() => GlobalRegistrator.unregister());

test("the Learning page says it is unavailable when the deployment has no Intelligence", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    intelligence: false,
    edition: "personal",
  });
  const root = createRootRoute({ component: () => <Outlet /> });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/settings/learning"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/settings",
        component: () => <p>Settings</p>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/settings/learning",
        component: LearningSettingsPage,
      }),
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/settings/learning"),
  );
  expect(
    await view.findByText("Automatic learning is not available"),
  ).toBeTruthy();
});
