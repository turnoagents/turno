import "./lib/zod-jitless";
import { createRouter } from "@tanstack/react-router";
import { RouteError } from "./components/layout/route-error";
import { parseSearchText } from "./lib/search-text";
import { isSettingsPath, rememberSettingsReturn } from "./lib/settings-return";
import type { RouterContext } from "./router-context";
import { routeTree } from "./routeTree.gen";

export const router = createRouter({
  routeTree,
  context: {} as RouterContext,
  defaultErrorComponent: RouteError,
  /*
   * A link starts loading its screen when the pointer rests on it or it takes the focus (#401), so
   * the click finds the route's code, and its loader's reads, already on the way. The reads live in
   * TanStack Query, which decides what is fresh, so the router keeps no cache of its own on top:
   * `defaultPreloadStaleTime: 0` always runs the loader and Query answers it from memory when it can.
   */
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
  /*
   * The router's own search parsing, minus the numbers it cannot render back: see
   * `parseSearchText`. Every route that reads a parameter as text reads it through `searchText`,
   * which needs what arrives to be something that text can be recovered from.
   */
  parseSearch: parseSearchText,
});

/*
 * The page the Settings window opens over (#595). Recorded before the address changes, so the
 * close button and Escape can put the person back where they were; a direct visit to
 * `/settings/...` has no such page and closes to Início.
 */
router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
  if (isSettingsPath(toLocation.pathname)) {
    if (fromLocation && !isSettingsPath(fromLocation.pathname))
      rememberSettingsReturn(fromLocation.href);
    return;
  }
  rememberSettingsReturn(null);
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
