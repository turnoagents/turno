import { useRouter } from "@tanstack/react-router";
import * as React from "react";

/**
 * WHERE A SUB-PAGE'S PARENT WAS when the person left it (#374, CEO 21/11).
 *
 * The trail's first level used to be written by hand — `linkProps: { to: "/connections" }` and
 * nothing else — so somebody who searched "sentry", opened an app and pressed the trail landed on
 * the whole Connections page again: the search, the open shelf and the filter were gone. Every
 * sub-page of the app writes its parent the same way, and the parent's state is usually in the
 * address, so this is one mechanism for the whole app rather than a fix in Connections.
 *
 * THE ADDRESS IS THE STATE, so this file remembers the ADDRESS. Every page the router visits keeps
 * its own last address (path, search and hash), and a trail built with `parentLink("/connections")`
 * reads it back when the person returns. A page whose state is not in the address has nothing to
 * remember, so this is paired with moving that state into the address where the page can.
 *
 * WHY NOT `history.back()`. It answers a different question: it returns to the previous ENTRY, which
 * may be a conversation, another app, or nothing at all when the sub-page was opened from a link or
 * a reload. Somebody who reached the app's page from an outside link and presses Back must get the
 * app list, not whatever they were reading first. This returns to the parent page, in the state that
 * person left it in, once.
 *
 * SESSION STORAGE, NOT MEMORY: reloading the sub-page must not lose the parent's search. One key per
 * path, so two parents cannot overwrite each other, and it is gone when the tab closes. It holds no
 * more than the search terms the person typed into this app.
 */

/** A remembered address: the search the router parsed, and the hash. */
type Remembered = { search: Record<string, unknown>; hash: string };

const PREFIX = "openbot:parent-place:";

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    // A browser that refuses storage (private mode, a sandbox) simply forgets, and the trail falls
    // back to the parent with no state, which is what it always did.
    return null;
  }
}

function read(path: string): Remembered | null {
  try {
    const text = storage()?.getItem(`${PREFIX}${path}`);
    if (!text) return null;
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Partial<Remembered>;
    return {
      search:
        record.search && typeof record.search === "object" ? record.search : {},
      hash: typeof record.hash === "string" ? record.hash : "",
    };
  } catch {
    return null;
  }
}

function write(path: string, place: Remembered) {
  try {
    storage()?.setItem(`${PREFIX}${path}`, JSON.stringify(place));
  } catch {
    // Same as above: not being able to remember is not an error the page should report.
  }
}

/**
 * Keeps the address of the page on screen, so the sub-pages that name it as their parent can return
 * to it. Mounted once by `PageShell`, so every page is covered without each screen remembering to
 * call it.
 *
 * ONLY A PAGE THAT IS ITSELF A PLACE IS SAVED: a sub-page keeps its own address too, which costs
 * nothing and means a trail whose parent has a detail level (a Bot's tab) works the same way.
 */
export function useRememberPlace() {
  /*
   * `useRouter` AND NOT `useRouterState`: a page drawn on its own, with no `RouterProvider` above it
   * (several screens are rendered straight in tests and in error previews), has no location to keep,
   * and `useRouter({ warn: false })` answers null there where `useRouterState` throws.
   */
  const router = useRouter({ warn: false });
  const place = React.useSyncExternalStore(
    React.useCallback(
      (notify: () => void) =>
        router ? router.subscribe("onResolved", notify) : () => {},
      [router],
    ),
    () => {
      if (!router) return "";
      const { pathname, search, hash } = router.state.location;
      return JSON.stringify({ pathname, search, hash });
    },
    () => "",
  );
  React.useEffect(() => {
    if (!place) return;
    const parsed = JSON.parse(place) as {
      pathname: string;
      search: Record<string, unknown>;
      hash: string;
    };
    write(parsed.pathname, { search: parsed.search, hash: parsed.hash });
  }, [place]);
}

/**
 * The link for a trail's parent: the page's own address, with the state the person left it in.
 *
 * Takes the same `to` a trail already passes, so a page changes one line: `parentLink("/connections")`
 * in place of `{ to: "/connections" }`. A parent this tab has no memory of is the plain link, which
 * is both the old behaviour and the right answer for a first visit.
 *
 * The return type names `to` as the literal it was given: every caller passes it straight to
 * `PageShell`'s `linkProps`, and a wider `LinkProps` would make `to` optional in a place that has
 * always required it.
 */
/**
 * {@link parentLink} for a parent whose address takes parameters, such as a Bot's page
 * (`/bots/$agentId`) or one app's page (`/connections/$key`).
 *
 * The path a page remembers is the one in the address bar, so a template has to be filled in before
 * it can be looked up: `/bots/$agentId` with `{ agentId: "abc" }` reads what `/bots/abc` was left in.
 * A parent never visited is the plain link the page already had.
 */
export function parentLink<TTo extends string>(
  to: TTo,
  params?: Record<string, string>,
): {
  to: TTo;
  params?: Record<string, string>;
  search?: Record<string, unknown>;
  hash?: string;
} {
  const path = params
    ? Object.entries(params).reduce<string>(
        (built, [name, value]) =>
          built.replace(`$${name}`, encodeURIComponent(value)),
        to,
      )
    : to;
  const remembered = typeof window === "undefined" ? null : read(path);
  const base = params ? { to, params } : { to };
  if (!remembered) return base;
  return {
    ...base,
    search: remembered.search,
    ...(remembered.hash ? { hash: remembered.hash } : {}),
  };
}
