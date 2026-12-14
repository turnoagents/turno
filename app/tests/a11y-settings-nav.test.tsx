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
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { SettingsMenu } from "@/components/settings/settings-menu";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { settleReactWork } from "./settle-react-work";

/**
 * #120: the Settings menu is a landmark.
 *
 * An axe run on Settings › My approvals at 1440 found 17 menu items outside `nav`, `aside` and
 * `main` — every other shell in the app reaches its menu through one, and Settings did not, so
 * somebody moving by landmarks could not reach the Settings menu at all.
 */

const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  await i18n.changeLanguage("pt-BR");
});

beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
  });
  /*
   * What the column asks for before it can draw: who is signed in, and what this deployment serves.
   * Without them the sidebar renders nothing, which is why the first attempt read a blank document.
   */
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/me")
        return Response.json({
          user: {
            id: "person-1",
            email: "maya@example.com",
            name: "Maya",
            needsName: false,
            role: "admin",
          },
        });
      if (path === "/api/capabilities")
        return Response.json({ localEvaluation: false });
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

afterAll(async () => {
  await settleReactWork();
  // Back to English: the shared i18n outlives this file, and the next one in the process expects it.
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

/** The column inside a router, because its links need one to resolve. */
function draw(menu?: { full?: boolean }) {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: () =>
      menu ? (
        <SettingsMenu full={menu.full} />
      ) : (
        <SidebarProvider>
          <SettingsSidebar />
        </SidebarProvider>
      ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { queryClient },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the Settings menu is inside a nav landmark, named in the person's language", async () => {
  const view = draw();
  const nav = await view.findByRole("navigation", { name: "Configurações" });
  expect(nav).toBeTruthy();
  // The menu's own rows are inside it, not beside it.
  expect(nav.querySelectorAll("a, button").length).toBeGreaterThan(5);
  // And it sits inside the sidebar, never around it: the inset main area finds the sidebar as its
  // `peer` sibling, and a wrapper there flattened every Settings page.
  expect(nav.closest('[data-slot="sidebar"]')).not.toBeNull();
});

test("the menu column inside the frame is a landmark of 256, with the flat menu (#845)", async () => {
  const view = draw({});
  const nav = await view.findByRole("navigation", { name: "Configurações" });
  expect(nav.getAttribute("data-slot")).toBe("settings-menu");
  expect(nav.className).toContain("w-[256px]");
  // The same groups the inset sidebar draws, said as small labels.
  expect(nav.querySelectorAll("h2").length).toBeGreaterThan(1);
  expect(nav.querySelectorAll("a").length).toBeGreaterThan(5);
  // Rows of 26 on the desktop; a long label wraps rather than being cut.
  expect(nav.querySelector("a")?.className).toContain("h-[26px]");
});

test("on a phone the menu is the whole screen: rows of 44, and the profile opens at its own address", async () => {
  const view = draw({ full: true });
  const nav = await view.findByRole("navigation", { name: "Configurações" });
  expect(nav.className).toContain("w-full");
  const first = nav.querySelector("a");
  expect(first?.className).toContain("min-h-11");
  expect(first?.getAttribute("href")).toBe("/settings/profile");
});

test('the company group is "Company" in English and "Empresa" in Portuguese, apart from the page\'s own "Company"', async () => {
  expect(i18n.t("Company", { context: "menu" })).toBe("Empresa");
  expect(i18n.t("Company")).toBe("Da empresa");
  await i18n.changeLanguage("en");
  try {
    expect(i18n.t("Company", { context: "menu" })).toBe("Company");
  } finally {
    await i18n.changeLanguage("pt-BR");
  }
});
