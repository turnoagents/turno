/**
 * WHERE SETTINGS WAS OPENED FROM, so closing the window returns there (#595).
 *
 * Settings is a window over the app on a desktop, not a page of its own. The address stays
 * `/settings/...`, so links, tabs and shortcuts keep working; the page underneath is remembered
 * here for the close button and Escape.
 *
 * MEMORY, NOT STORAGE: a reload of `/settings/...` is somebody arriving by address, and closing
 * that goes to Início, not to a page another session left behind. Only a navigation from inside the
 * app sets it, and leaving Settings clears it.
 */

let returnHref: string | null = null;

/** Whether an address is the Settings window (`/settings` or a page inside it). */
export function isSettingsPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "");
  return path === "/settings" || path.startsWith("/settings/");
}

export function rememberSettingsReturn(href: string | null): void {
  returnHref = href;
}

/** The address Settings was opened from, once: closing consumes it. */
export function settingsReturnHref(): string | null {
  const href = returnHref;
  returnHref = null;
  return href;
}
