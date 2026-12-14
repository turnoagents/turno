import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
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
import { SETTINGS_PAGE_BY_ID } from "@/components/settings/settings-pages";
import { Route as IdentityProvidersRoute } from "@/routes/_authed/admin/identity-providers";
import { Route as PeopleRoute } from "@/routes/_authed/admin/people";
import { Route as PermissionsRoute } from "@/routes/_authed/admin/permissions";
import { Route as WaitlistRoute } from "@/routes/_authed/admin/waitlist";

/**
 * #358 -> #845: People, Invitations, Permissions and Single sign-on are now individual flat items
 * under the Company group, and their old `/admin/*` routes redirect to each item directly.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  cleanup();
  await GlobalRegistrator.unregister();
});

const OLD_ROUTES = [
  {
    from: "/admin/people",
    to: "/settings/people",
    id: "people",
    route: PeopleRoute,
  },
  {
    from: "/admin/waitlist",
    to: "/settings/invitations",
    id: "invitations",
    route: WaitlistRoute,
  },
  {
    from: "/admin/permissions",
    to: "/settings/permissions",
    id: "permissions",
    route: PermissionsRoute,
  },
  {
    from: "/admin/identity-providers",
    to: "/settings/sso",
    id: "sso",
    route: IdentityProvidersRoute,
  },
] as const;

test("the four access items sit under the Company group and are adminOnly", () => {
  for (const item of OLD_ROUTES) {
    const page = SETTINGS_PAGE_BY_ID.get(item.id);
    expect(page, item.id).toBeDefined();
    expect(page?.path).toBe(item.to);
    expect(page?.group).toBe("company");
    expect(page?.adminOnly).toBe(true);
  }
});

for (const old of OLD_ROUTES) {
  test(`${old.from} redirects to ${old.to}`, async () => {
    const root = createRootRoute({ component: () => <Outlet /> });
    const target = createRoute({
      getParentRoute: () => root,
      path: old.to,
      component: () => <p>Target {old.id}</p>,
    });
    const page = old.route.update({
      path: old.from,
      getParentRoute: () => root,
    } as never);
    const router = createRouter({
      history: createMemoryHistory({ initialEntries: [old.from] }),
      routeTree: root.addChildren([target, page as never]),
    });
    const view = render(<RouterProvider router={router as never} />);
    await waitFor(() => expect(router.state.location.pathname).toBe(old.to));
    expect(await view.findByText(`Target ${old.id}`)).toBeTruthy();
  });
}
