import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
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
import { cleanup, render, within } from "@testing-library/react";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { identityKeys } from "@/lib/identity/queries";
import {
  type CatalogueItem,
  type PluginConnections,
  type PluginsPage,
  pluginKeys,
} from "@/lib/plugins/queries";
import { Route as ConnectionsRoute } from "@/routes/_authed/_app/connections.index";

/**
 * THE PAIR CARD'S TWO PRESSES ARE A LIST, AND A LIST NEEDS KEYS.
 *
 * A14 draws one vendor's free way in and keyed way in as two buttons inside one row. They arrive as
 * an array inside `ItemActions`, so React needs a stable identity for each: without one it warns on
 * every visit to Connections ("Each child in a list should have a unique key prop") and is free to
 * reuse the free press's DOM node for the keyed one when a half comes or goes — the keyed button
 * would then answer with the free row's action.
 *
 * The warning is the observable: React does not throw for a missing key, and on a first render the
 * reconciler's positional path makes an unkeyed list look right in the DOM. So this test renders the
 * screen with the real catalogue pair and fails on the React complaint, which is the only thing that
 * distinguishes the two.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const entry = (
  key: string,
  title: string,
  auth: CatalogueItem["auth"],
): CatalogueItem => ({
  key,
  title,
  vendor: title,
  summary: `${title} for your agents.`,
  docsUrl: "",
  auth,
  perInstance: false,
  oneStep: true,
});

/** The smallest catalogue that draws a pair: a free vendor and its keyed form. */
const CATALOGUE = [
  entry("exa", "Exa Search", "none"),
  entry("exa-authenticated", "Exa Search (API key)", "deployment-bearer"),
  // A vendor with no sibling, which must keep drawing its own single card.
  entry("notion", "Notion", "user-oauth"),
];

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  client.setQueryData(pluginKeys.page(), {
    catalogue: CATALOGUE,
    servers: [],
    skills: [],
    botsMayCallBack: true,
    redirectUri: null,
    composioConfigured: false,
    authorizesPerAction: false,
  } as unknown as PluginsPage);
  client.setQueryData(pluginKeys.connections(), {
    connections: [],
    redirectUri: null,
  } as PluginConnections);
  client.setQueryData(identityKeys.links(), []);
  client.setQueryData(identityKeys.providers(), {
    slack: false,
    github: false,
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "me",
    email: "me@example.com",
    name: "Me",
    role: "admin",
    onboarding: { step: 0, completedAt: null },
  });

  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const app = createRoute({
    id: "/_app",
    getParentRoute: () => authed,
    component: Outlet,
  });
  const index = (
    ConnectionsRoute as unknown as { update: (options: unknown) => unknown }
  ).update({
    id: "/connections/",
    path: "/connections/",
    getParentRoute: () => app,
  });
  const stub = (path: string) =>
    createRoute({ getParentRoute: () => app, path, component: () => null });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/connections"] }),
    routeTree: root.addChildren([
      authed.addChildren([
        app.addChildren([
          index as never,
          stub("/connections/$key"),
          stub("/routines"),
          stub("/admin/plugins"),
          stub("/admin/plugins/$key"),
        ]),
      ]),
    ]),
  });
  return (
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  );
}

test("the pair card's two presses are keyed, so React does not warn about the list", async () => {
  const logged: string[] = [];
  const spy = spyOn(console, "error").mockImplementation(
    (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    },
  );
  const view = render(draw());
  try {
    await view.findByTestId("catalog-exa");
  } finally {
    spy.mockRestore();
  }
  /*
   * Scoped to React's own sentence, so an unrelated warning from another component does not make
   * this test fail for a reason it does not own — and so a build that stops warning quietly cannot
   * pass by logging nothing at all.
   */
  expect(logged.filter((line) => line.includes('unique "key"'))).toEqual([]);
  /*
   * The two presses are still one card's actions and still side by side: the key lives on a
   * `contents` wrapper, which adds no box of its own.
   */
  const card = view.getByTestId("catalog-exa");
  expect(within(card).getByRole("button", { name: "Connect" })).toBeTruthy();
  expect(within(card).getByRole("button", { name: "Use key" })).toBeTruthy();
});
