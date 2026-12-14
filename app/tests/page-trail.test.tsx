import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { PageShell } from "@/components/layout/page-shell";
import {
  type PhonePrimaryAction,
  PhonePrimaryActionContext,
} from "@/components/layout/phone-primary-action";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(() => GlobalRegistrator.unregister());
afterEach(cleanup);

async function draw(page: () => React.ReactNode) {
  const root = createRootRoute({ component: Outlet });
  const connections = createRoute({
    getParentRoute: () => root,
    path: "/connections",
    component: () => null,
  });
  const one = createRoute({
    getParentRoute: () => root,
    path: "/connections/gmail",
    component: page,
  });
  const router = createRouter({
    routeTree: root.addChildren([connections, one]),
    history: createMemoryHistory({ initialEntries: ["/connections/gmail"] }),
  });
  await router.load();
  return render(<RouterProvider router={router as never} />);
}

test("a sub-page shows its trail, the parent as a link, and draws no Back button", async () => {
  const view = await draw(() => (
    <PageShell
      backButton={{ label: "Connections", linkProps: { to: "/connections" } }}
      title="Gmail"
    >
      <p>body</p>
    </PageShell>
  ));
  const trail = await view.findByRole("navigation", { name: "Breadcrumb" });
  const link = trail.querySelector("a");
  expect(link?.textContent).toBe("Connections");
  expect(link?.getAttribute("href")).toBe("/connections");
  expect(trail.textContent).toContain("Gmail");
  expect(document.querySelector("[data-slot=page-back]")).toBeNull();
});

test("a first-level page has no trail", async () => {
  const view = await draw(() => (
    <PageShell title="Connections">
      <p>body</p>
    </PageShell>
  ));
  await view.findByRole("heading", { name: "Connections" });
  expect(document.querySelector("[data-slot=page-trail]")).toBeNull();
});

test("no page draws its own Back button: the shell is the only place a sub-page names its parent", () => {
  // Anchored to this file, not to the directory the suite happens to run from: from the repo root
  // the old relative path resolved to app/src/... and the read threw ENOENT (#139).
  const shell = readFileSync(
    join(import.meta.dir, "..", "src/components/layout/page-shell.tsx"),
    "utf8",
  );
  expect(shell).not.toContain("IconArrowLeft");
  expect(shell).not.toContain('data-slot="page-back"');
});

test("the trail sits in the page bar, before the controls", async () => {
  const view = await draw(() => (
    <PageShell
      backButton={{ label: "Connections", linkProps: { to: "/connections" } }}
      title="Gmail"
    >
      <p>body</p>
    </PageShell>
  ));
  const trail = await view.findByRole("navigation", { name: "Breadcrumb" });
  /*
   * Design System v1.1: on an internal page the trail takes the bar's left slot, where the first
   * level has its set switch, search and filters. It is never absolute.
   */
  expect(trail.closest("[data-slot=page-bar]")).not.toBeNull();
  expect(trail.className).not.toContain("absolute");
  expect(trail.nextElementSibling).toBe(
    document.querySelector("[data-slot=page-tools]"),
  );
});

test("a phone action is registered with the frame and hides the page bar's own action at 390", async () => {
  let registered: PhonePrimaryAction | null = null;
  const setAction = (action: PhonePrimaryAction | null) => {
    registered = action;
  };
  const view = await draw(() => (
    <PhonePrimaryActionContext.Provider value={{ action: null, setAction }}>
      <PageShell
        action={<button type="button">New routine</button>}
        phoneAction={{ label: "New routine", onClick: () => undefined }}
        title="Routines"
      >
        <p>body</p>
      </PageShell>
    </PhonePrimaryActionContext.Provider>
  ));
  const pageAction = await view.findByRole("button", { name: "New routine" });
  const seen = registered as PhonePrimaryAction | null;
  expect(seen?.label).toBe("New routine");
  // Only the action hides below 900 px; the bar (and a view switch in it) stays visible.
  expect(pageAction.parentElement?.className).toContain("max-[899px]:hidden");
  expect(
    pageAction.closest("[data-slot=page-actions]")?.className,
  ).not.toContain("max-[899px]:hidden");
});
