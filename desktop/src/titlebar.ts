/**
 * The window's buttons' row, on macOS (D2 #6).
 *
 * The buttons are the system's, and the app window has run under them for a while: `src-tauri`
 * marks `<html data-desktop-titlebar="overlay">` when it gives a page the overlay title bar, and
 * `app/src/styles.css` leaves the sidebar's header the buttons' row. The setup window never got
 * that style — `match_title_bar` gives it `TitleBarStyle::Transparent` — so it kept the system's
 * own 32 pt band painted in the window's ground, with the centered "Turno" and the buttons sitting
 * on its lower edge. That band is what the CEO photographed.
 *
 * This side of the fix follows the marker, it does not guess: the page is marked by the desktop
 * (`match_title_bar` and the page script in `main.rs`), never by the user agent. Marking it here on
 * a Mac would put the setup screens 32 pt down while the native band is still there — two rows of
 * nothing instead of one band. So the half below is inert until `src-tauri` gives setup the overlay
 * style; the delivery report carries that change.
 *
 * `main.tsx` renders the strip and these styles give every setup screen its room.
 */

const OVERLAY = "overlay";
const ATTRIBUTE = "data-desktop-titlebar";

/** Whether the desktop has given this page the overlay title bar. */
export function hasOverlayTitleBar(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.dataset.desktopTitlebar === OVERLAY;
}

/**
 * Calls `onChange` now and whenever the desktop marks or unmarks the page, so the strip appears and
 * disappears with the window's own style. Returns the unsubscribe.
 */
export function watchOverlayTitleBar(
  onChange: (overlay: boolean) => void,
): () => void {
  if (typeof document === "undefined") return () => {};
  const read = () => onChange(hasOverlayTitleBar());
  read();
  const observer = new MutationObserver(read);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [ATTRIBUTE],
  });
  return () => observer.disconnect();
}
