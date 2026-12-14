import { deviceHere } from "./device";
import { isOpenConversation } from "./phone-route";

/**
 * The glass bar's "scroll edge", for the iPhone's installed web app.
 *
 * iOS 26 does not draw a header's hairline or its small title until the content has actually moved
 * under the glass: at the top of a page the bar is only floating buttons, and the large title does
 * the naming. This is the one number that says how far along that is.
 *
 *  - `--phone-collapse` on `<html>`: 0 at the top, 1 once the large title has gone under the bar. The
 *    stylesheet fades the bar's small title and its edge in with it (`styles/iphone.css`).
 *  - `data-edge="scrolled"` on `<html>`: the content is under the glass at all.
 *
 * WHY ONE LISTENER ON THE DOCUMENT AND NOT A HOOK PER SCREEN. Scroll events do not bubble, but they
 * can be caught on the way down (`capture`), so one passive listener sees every scroller the app
 * has — the page's, the transcript's — without each screen knowing about the bar. Only the two
 * scrollers that sit under the bar count; a scrolling list inside a card must not collapse a title.
 *
 * It is CSS custom properties rather than React state because a scroll fires on every frame and a
 * state update per frame re-renders the shell for nothing; a property write is a style invalidation.
 */
const UNDER_THE_BAR =
  '[data-slot="page-scroller"], [data-slot="message-scroller-viewport"]';
/** How far the content moves while the large title goes under the bar: about one title's height. */
const COLLAPSE_OVER = 44;

function write(top: number) {
  const root = document.documentElement;
  const collapse = Math.min(1, Math.max(0, (top - 4) / COLLAPSE_OVER));
  root.style.setProperty("--phone-collapse", collapse.toFixed(3));
  if (top > 2) root.setAttribute("data-edge", "scrolled");
  else root.removeAttribute("data-edge");
}

/** Back to the top: a new page opens with its large title showing. */
export function resetScrollEdge() {
  if (typeof document === "undefined") return;
  write(0);
}

/** Starts the listener, on the installed iPhone app only. Returns a function that stops it. */
export function watchScrollEdge(): () => void {
  const device = deviceHere();
  if (device.family !== "ios" || device.install !== "installed") {
    return () => {};
  }
  const onScroll = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches(UNDER_THE_BAR)) {
      return;
    }
    write(target.scrollTop);
  };
  document.addEventListener("scroll", onScroll, {
    capture: true,
    passive: true,
  });
  return () =>
    document.removeEventListener("scroll", onScroll, { capture: true });
}

/** How much the visible height has to fall before it counts as a keyboard, not a toolbar. */
const KEYBOARD_MIN_PX = 120;

/** The transcript that must stay at its end when the visible viewport changes. */
const MESSAGE_SCROLLER = '[data-slot="message-scroller-viewport"]';
/** How close to the end counts as "reading the last message". */
const AT_BOTTOM_PX = 64;

function messageScroller(): HTMLElement | null {
  const element = document.querySelector(MESSAGE_SCROLLER);
  return element instanceof HTMLElement ? element : null;
}

function atBottom(element: HTMLElement): boolean {
  return (
    element.scrollHeight - element.scrollTop - element.clientHeight <=
    AT_BOTTOM_PX
  );
}

/** After the shell has taken its new height, put the transcript back on its last row. */
function followBottom(element: HTMLElement): void {
  window.requestAnimationFrame(() => {
    if (element.isConnected) element.scrollTop = element.scrollHeight;
  });
}

/**
 * Whether the focused element is a field of the conversation's composer.
 *
 * A field anywhere else — the drawer's search, a settings form, a dialog — must not fix the shell:
 * those screens keep their own layout, and the conversation's fixed shell is tuned for its composer.
 * `prompt-area` draws a contenteditable inside `[data-slot="composer-input"]`; plain fields can be
 * an `input`, a `textarea` or a `select`.
 */
function isComposerField(element: Element | null): boolean {
  if (!element) return false;
  const field = element.closest(
    "input, textarea, select, [contenteditable='true'], [contenteditable=''], [role='textbox']",
  );
  return Boolean(field?.closest('[data-slot="composer"]'));
}

/**
 * Keeps the installed iPhone's shell on the VISIBLE viewport while the keyboard is open (#486).
 *
 * iOS does not shrink the layout viewport when the keyboard opens: it slides the whole page up, so
 * a shell as tall as `100svh` keeps its bottom under the keyboard and the person sees the composer
 * floating far above it — and loses the header above the screen. `visualViewport` is the browser's
 * own report of what is actually visible, so the shell is pinned to it for as long as the keyboard
 * is there:
 *
 *  - `data-phone-keyboard="open"` on `<html>`, only for a composer field in an open conversation;
 *  - `--phone-vh` and `--phone-vv-top` carry that viewport's height and offset (`styles/iphone.css`
 *    fixes `[data-app-frame]` to them).
 *
 * The event handler only schedules a frame: `visualViewport` fires resize on every keyboard frame,
 * and reading its geometry once per frame is enough. On close the properties go, and the document
 * is put back at the top: iOS 26 can leave `visualViewport.offsetTop` stuck after the keyboard is
 * gone, which would otherwise keep the page shifted.
 */
export function watchPhoneKeyboard(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }
  const viewport = window.visualViewport;
  const device = deviceHere();
  if (!viewport || device.family !== "ios" || device.install !== "installed") {
    return () => {};
  }

  const root = document.documentElement;
  let frame = 0;

  const clear = () => {
    root.removeAttribute("data-phone-keyboard");
    root.style.removeProperty("--phone-vh");
    root.style.removeProperty("--phone-vv-top");
  };

  const update = () => {
    frame = 0;
    const open = root.getAttribute("data-phone-keyboard") === "open";
    /*
     * AGAINST THE LAYOUT VIEWPORT, WHICHEVER NUMBER STILL SAYS IT. Some WebKit versions shrink
     * `innerHeight` with the keyboard once the page has slid; the root's own height does not.
     */
    const layout = Math.max(
      window.innerHeight,
      document.documentElement.clientHeight,
    );
    const shrunk = layout - viewport.height > KEYBOARD_MIN_PX;
    const path = window.location.pathname.replace(/\/+$/, "") || "/";
    /*
     * THE HOME'S BOX IS A COMPOSER TOO (#492). The home list has to shrink while the person types,
     * not slide the whole page up; the conversation keeps its own rule (#486), and the
     * new-conversation pages stay out of it until they need the same.
     */
    const keyboardScreen = path === "/" || isOpenConversation(path);
    if (
      shrunk &&
      keyboardScreen &&
      (isComposerField(document.activeElement) || open)
    ) {
      /*
       * A person who was reading the last message stays there: iOS does not resize the transcript,
       * so the new, shorter shell would otherwise hide it under the composer. Measured before the
       * shell changes, applied after the browser has laid the new height out.
       */
      const scroller = messageScroller();
      const follow = !open && scroller !== null && atBottom(scroller);
      root.setAttribute("data-phone-keyboard", "open");
      root.style.setProperty(
        "--phone-vh",
        `${Math.max(0, Math.round(viewport.height))}px`,
      );
      root.style.setProperty(
        "--phone-vv-top",
        `${Math.max(0, Math.round(viewport.offsetTop))}px`,
      );
      if (follow && scroller) followBottom(scroller);
      return;
    }
    if (!open) return;
    const scroller = messageScroller();
    const follow = scroller !== null && atBottom(scroller);
    clear();
    // The visible viewport may still report a scroll offset after the keyboard is gone.
    window.scrollTo(0, 0);
    if (follow && scroller) followBottom(scroller);
  };

  const schedule = () => {
    if (frame !== 0) return;
    frame = window.requestAnimationFrame(update);
  };

  viewport.addEventListener("resize", schedule);
  viewport.addEventListener("scroll", schedule);
  document.addEventListener("focusin", schedule);
  document.addEventListener("focusout", schedule);
  schedule();

  return () => {
    if (frame !== 0) window.cancelAnimationFrame(frame);
    viewport.removeEventListener("resize", schedule);
    viewport.removeEventListener("scroll", schedule);
    document.removeEventListener("focusin", schedule);
    document.removeEventListener("focusout", schedule);
    clear();
  };
}
