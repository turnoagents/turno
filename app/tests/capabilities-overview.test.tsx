import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type AnyRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Route as CapabilitiesIndexRoute } from "@/routes/_authed/_app/capabilities.index";
import { Route as CapabilitiesMemoryRoute } from "@/routes/_authed/_app/capabilities.memory";
import { Route as CapabilitiesSkillsRoute } from "@/routes/_authed/_app/capabilities.skills";

/*
 * There is no Capabilities page any more: Skills and Knowledge are each in the main navigation.
 * The old addresses stay alive, since links in people's history and in old messages point at them.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

async function landed(
  at: string,
  guarded: { options: { beforeLoad?: unknown; validateSearch?: unknown } },
) {
  const root = createRootRoute({ component: Outlet });
  const page = (path: string, real?: typeof guarded) =>
    createRoute({
      getParentRoute: () => root,
      path,
      beforeLoad: real?.options.beforeLoad as never,
      validateSearch: real?.options.validateSearch as never,
      component: () => null,
    });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [at] }),
    routeTree: root.addChildren([
      page("/capabilities", guarded),
      page("/capabilities/skills", guarded),
      page("/capabilities/memory", guarded),
      page("/skills"),
      page("/knowledge/memory"),
    ] as never),
  } as never) as unknown as AnyRouter;
  render(<RouterProvider router={router} />);
  await waitFor(() =>
    expect(router.state.location.pathname).not.toBe(at.split("?")[0]),
  );
  return router.state.location;
}

test("/capabilities opens Skills", async () => {
  const at = await landed("/capabilities", CapabilitiesIndexRoute as never);
  expect(at.pathname).toBe("/skills");
});

test("/capabilities/skills opens Skills and keeps the panel's search", async () => {
  const at = await landed(
    "/capabilities/skills?new=true",
    CapabilitiesSkillsRoute as never,
  );
  expect(at.pathname).toBe("/skills");
  expect(at.search).toEqual({ new: true });
});

test("/capabilities/memory opens Memories under Knowledge", async () => {
  const at = await landed(
    "/capabilities/memory",
    CapabilitiesMemoryRoute as never,
  );
  expect(at.pathname).toBe("/knowledge/memory");
});
