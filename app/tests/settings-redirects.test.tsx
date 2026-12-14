import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import {
  OLD_SETTINGS_ROUTES,
  SETTINGS_PAGES,
} from "@/components/settings/settings-pages";
import { SettingsRedirect } from "@/components/settings/settings-redirect";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(async () => {
  cleanup();
  await GlobalRegistrator.unregister();
});

test("every old Settings address lands on a flat Settings item and valid section hash", () => {
  expect(OLD_SETTINGS_ROUTES.length).toBeGreaterThan(0);
  for (const route of OLD_SETTINGS_ROUTES) {
    const page = SETTINGS_PAGES.find(
      (candidate) => candidate.path === route.to,
    );
    expect(page, route.from).toBeDefined();
    if (!page || !route.hash) continue;
    expect(
      page.sections?.includes(route.hash),
      `${route.from} → ${route.to}#${route.hash}`,
    ).toBe(true);
  }
});

test("an old address redirects to the new item with its section hash in the URL", async () => {
  const root = createRootRoute({ component: () => <Outlet /> });
  const target = createRoute({
    getParentRoute: () => root,
    path: "/settings/computer",
    component: () => <p>Computer page</p>,
  });
  const old = createRoute({
    getParentRoute: () => root,
    path: "/settings/browsers",
    component: () => (
      <SettingsRedirect hash="navegadores" to="/settings/computer" />
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: ["/settings/browsers"],
    }),
    routeTree: root.addChildren([target, old]),
  });
  const view = render(<RouterProvider router={router as never} />);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/settings/computer"),
  );
  expect(router.state.location.hash).toBe("navegadores");
  expect(await view.findByText("Computer page")).toBeTruthy();
});
