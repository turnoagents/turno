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
import { cleanup, render } from "@testing-library/react";
import { PageShell } from "@/components/layout/page-shell";
import { settleReactWork } from "./settle-react-work";

/**
 * #557, the one page that keeps the whole pane.
 *
 * Menu and column are centred as a 1032 px block; a page that asks for `width="full"` (the audit
 * table) must opt out through this marker, which `settings-frame.tsx` reads with `:has`. Without
 * the marker in the DOM the CSS can never match, and the table would be held to the 768 column.
 */
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  cleanup();
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function draw(width: "full" | "narrow") {
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    path: "/",
    getParentRoute: () => root,
    component: () => (
      <PageShell title="Audit" width={width}>
        <p>Rows</p>
      </PageShell>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([page]),
  });
  return render(<RouterProvider router={router as never} />);
}

test("a full-width page marks itself so the centred Settings block lets it go", async () => {
  const view = draw("full");
  await view.findByText("Rows");
  expect(view.container.querySelector('[data-page-width="full"]')).toBeTruthy();
  expect(view.container.querySelector('[data-page-width="narrow"]')).toBeNull();
});

test("a narrow page marks itself narrow, the block stays centred", async () => {
  const view = draw("narrow");
  await view.findByText("Rows");
  expect(
    view.container.querySelector('[data-page-width="narrow"]'),
  ).toBeTruthy();
  expect(view.container.querySelector('[data-page-width="full"]')).toBeNull();
});
