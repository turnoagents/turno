import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { SettingsPage } from "@/components/settings/settings-page";
import { SettingsSection } from "@/components/settings/settings-template";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { settleReactWork } from "./settle-react-work";

/**
 * #845: Settings has no tab strip or scope switch; deep links with `#section-id` scroll the target
 * section into view on mount.
 */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  await i18n.changeLanguage("pt-BR");
});
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function draw(initialEntry: string) {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const settingsRoute = createRoute({
    path: "/settings",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const target = createRoute({
    path: "computer",
    getParentRoute: () => settingsRoute,
    component: () => (
      <SettingsPage pageId="computer" title="Computador">
        <SettingsSection id="pastas" title="Pastas">
          <p>Pastas liberadas</p>
        </SettingsSection>
        <SettingsSection id="navegadores" title="Navegadores">
          <p>Navegadores conectados</p>
        </SettingsSection>
      </SettingsPage>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([settingsRoute.addChildren([target])]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
    context: { queryClient },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("SettingsPage draws neither tab strip nor scope switch, and scrolls to #section-id", async () => {
  const scrollIntoView = spyOn(
    HTMLElement.prototype,
    "scrollIntoView",
  ).mockImplementation(() => undefined);
  try {
    const view = draw("/settings/computer#navegadores");
    await view.findByRole("heading", { name: "Navegadores" });
    expect(
      view.container.querySelector('[data-slot="settings-tabs"]'),
    ).toBeNull();
    expect(
      view.container.querySelector('[data-slot="settings-scope"]'),
    ).toBeNull();
    await waitFor(() =>
      expect(scrollIntoView).toHaveBeenCalledWith({
        block: "start",
        behavior: "smooth",
      }),
    );
  } finally {
    scrollIntoView.mockRestore();
  }
});
