import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { parentLink, useRememberPlace } from "@/components/layout/parent-place";
import { settleReactWork } from "./settle-react-work";

/*
 * #374, item 4. "Voltar" took the person to the parent page with none of its state: the trail's
 * first level was a hand-written `{ to: "/connections" }`, so a search somebody typed, the shelf
 * they had opened and the filter they had turned on were all gone. The address is that state, so the
 * shell remembers the address of every page and the trail reads it back.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** A page that records its own address, as `PageShell` does. */
function Recorder() {
  useRememberPlace();
  const q = useRouterState({
    select: (state) => (state.location.search as { q?: string }).q ?? "",
  });
  return <p data-testid="q">{q}</p>;
}

function draw(initial: string) {
  const root = createRootRoute({ component: Outlet });
  const parent = createRoute({
    getParentRoute: () => root,
    path: "/connections",
    component: Recorder,
  });
  const child = createRoute({
    getParentRoute: () => root,
    path: "/connections/gmail",
    component: () => <p>app page</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([parent, child]),
    history: createMemoryHistory({ initialEntries: [initial] }),
  });
  return render(<RouterProvider router={router as never} />);
}

test("the parent's address is remembered with the search somebody typed", async () => {
  const view = draw("/connections?q=sentry");
  await view.findByTestId("q");
  // The key is the path; the value is what the address bar showed.
  const saved = window.sessionStorage.getItem(
    "openbot:parent-place:/connections",
  );
  expect(saved).not.toBeNull();
  expect(JSON.parse(saved as string).search).toEqual({ q: "sentry" });
});

test("the trail's link to the parent carries that search back", async () => {
  const view = draw("/connections?q=sentry&shelf=Marketing%20and%20SEO");
  await view.findByTestId("q");
  const link = parentLink("/connections");
  expect(link.to).toBe("/connections");
  expect(link.search).toEqual({ q: "sentry", shelf: "Marketing and SEO" });
});

test("a parent never visited in this tab is the plain link it always was", () => {
  // A sub-page opened from an outside link, or reloaded in a new tab: nothing to go back to but the
  // page itself, and that is the honest answer.
  expect(parentLink("/connections")).toEqual({ to: "/connections" });
});

test("the same parent visited again keeps only its latest address", async () => {
  const first = draw("/connections?q=sentry");
  await first.findByTestId("q");
  first.unmount();
  const second = draw("/connections?q=notion");
  await second.findByTestId("q");
  const saved = JSON.parse(
    window.sessionStorage.getItem(
      "openbot:parent-place:/connections",
    ) as string,
  );
  expect(saved.search).toEqual({ q: "notion" });
});

test("an address with no search still counts as a visit, without inventing a query", async () => {
  const view = draw("/connections");
  await view.findByTestId("q");
  const link = parentLink("/connections");
  expect(link.search).toEqual({});
});

test("a parent whose address takes a parameter is looked up with it filled in (#378)", async () => {
  /*
   * `/bots/$agentId` and `/connections/$key` are parents too, and their state is remembered under the
   * real path the person was on. The template is filled in before the lookup, so a Bot's tab returns to
   * that Bot with the tab it was on.
   */
  const view = draw("/connections?q=sentry");
  await view.findByTestId("q");
  const link = parentLink("/bots/$agentId", { agentId: "abc" });
  // Nothing was remembered for /bots/abc here: the plain link with its parameter, not a broken one.
  expect(link).toEqual({ to: "/bots/$agentId", params: { agentId: "abc" } });
});

test("a remembered parameterised parent keeps its own search", async () => {
  window.sessionStorage.setItem(
    "openbot:parent-place:/bots/abc",
    JSON.stringify({ search: { tab: "activity" }, hash: "" }),
  );
  const link = parentLink("/bots/$agentId", { agentId: "abc" });
  expect(link.search).toEqual({ tab: "activity" });
  expect(link.params).toEqual({ agentId: "abc" });
});
