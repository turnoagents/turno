import { animate, useMotionValue, useReducedMotion } from "motion/react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useEffect, useRef } from "react";
import { EASE_OUT } from "@/lib/motion";

/**
 * Pull a message to the right, and hold it, to act on it (#487, gesture v2).
 *
 * THE FINGER DECIDES, NOT THE POINTER. The iPhone review said the old gesture was stuck, hard to
 * pull and abrupt: a 64px release-only threshold, a 25° cone, pointer capture and a refusal for any
 * `pre`/`table` ancestor. This hook reads native touch events, accumulates before deciding, follows
 * the finger 1:1 to 48px and elastically to 84, and accepts a flick. A vertical start says goodbye
 * for that touch; a horizontal one calls `preventDefault` on every cancelable move.
 *
 * NO REACT RE-RENDER DURING THE DRAG. The bubble's position and press scale are motion values; the
 * "crossed" state is a data attribute on the row. The hint reads it in CSS, so a 300-message
 * transcript never renders once for a finger.
 *
 * MOUSE AND PEN KEEP THEIR OLD PATH (mouse does not start; a pen does), through the same state
 * machine so the thresholds cannot drift.
 */

/** The iPhone's back gesture starts at the screen's left edge; only 16px are its. */
export const SWIPE_EDGE_PX = 16;
/** How far the finger moves before the direction is judged. */
export const SWIPE_START_PX = 8;
/** From here a clearly horizontal move is already the page's, before the 8px decision. */
export const SWIPE_EARLY_PX = 3;
/** The bubble follows 1:1 up to here. */
export const SWIPE_FOLLOW_PX = 48;
/** The elastic asymptote, never reached. */
export const SWIPE_ELASTIC_MAX_PX = 84;
/** Passed here, the pull responds; it only undoes below the undo line. */
export const SWIPE_RESPOND_PX = 32;
export const SWIPE_UNDO_PX = 18;
/** A flick: at least this far, at least this fast (px/ms), averaged over the last 80ms. */
export const SWIPE_FLICK_PX = 18;
export const SWIPE_FLICK_VELOCITY = 0.35;
export const SWIPE_VELOCITY_WINDOW_MS = 80;
/**
 * Hold this long without moving and the menu opens.
 *
 * UNDER THE BROWSER'S OWN 500ms (#487). Chromium and iOS start the native long press — the text
 * callout, a link preview, the image menu — at 500ms and send `touchcancel`; at exactly 500 the
 * two raced and the table and the link opened the page's menu instead of ours. 430ms wins the
 * race and stays inside the 420ms the design asked for, plus the event's delivery.
 */
export const LONG_PRESS_MS = 430;
/** Moving more than this is no longer a hold. */
export const LONG_PRESS_MOVE_PX = 10;
/** The bubble starts shrinking here, before the menu opens. */
export const PRESS_SHRINK_START_MS = 120;
export const PRESS_SHRINK = 0.97;
const SPRING = { stiffness: 520, damping: 40, mass: 1 } as const;

/**
 * The bubble's distance for a finger at `dx`.
 *
 * 1:1 to 48, then an exponential approach to 84: every extra pixel earns less, and no derivative
 * ever steps. Negative and non-finite values are 0.
 */
export function followedSwipe(dx: number): number {
  if (!Number.isFinite(dx) || dx <= 0) return 0;
  if (dx <= SWIPE_FOLLOW_PX) return dx;
  const over = dx - SWIPE_FOLLOW_PX;
  const range = SWIPE_ELASTIC_MAX_PX - SWIPE_FOLLOW_PX;
  return SWIPE_FOLLOW_PX + range * (1 - Math.exp(-over / range));
}

/** The finger's average speed over the last `windowMs`, in px/ms. */
export function fingerVelocity(
  samples: readonly { x: number; t: number }[],
  windowMs = SWIPE_VELOCITY_WINDOW_MS,
): number {
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1];
  if (!last) return 0;
  let first = samples[0];
  for (const sample of samples) {
    if (last.t - sample.t <= windowMs) {
      first = sample;
      break;
    }
  }
  if (!first) return 0;
  const dt = last.t - first.t;
  if (dt <= 0) return 0;
  return (last.x - first.x) / dt;
}

/**
 * The direction the first 8px decide, before anything moves.
 *
 * Horizontal needs 8px and to be at least as wide as tall (45°). Vertical needs 8px and to be
 * taller than wide; a leftwards movement is a vertical "no" (the browser's, or a back gesture).
 * Anything shorter is still undecided.
 */
export function decideDirection(
  dx: number,
  dy: number,
): "horizontal" | "vertical" | "none" {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return "none";
  /*
   * A LEFT TREMOR IS NOT A DECISION (#487). Safari delivers touchmove from the first pixel; a
   * -0.6px wobble must not abandon the pull. Only a clearly leftwards move (8px and at least as
   * wide as tall) gives the touch back to the browser.
   */
  if (dx <= -SWIPE_START_PX && Math.abs(dx) >= Math.abs(dy)) return "vertical";
  if (dx < 0) return "none";
  if (dx >= SWIPE_START_PX && dx >= Math.abs(dy)) return "horizontal";
  if (Math.abs(dy) >= SWIPE_START_PX && Math.abs(dy) > dx) return "vertical";
  return "none";
}

/** Whether a press has moved too far to still be a hold. */
export function longPressMoved(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) > LONG_PRESS_MOVE_PX;
}

/** Whether this point may start a gesture: the first 16px belong to iOS. */
export function canStartAt(clientX: number): boolean {
  return clientX > SWIPE_EDGE_PX;
}

/** Whether a release turns into a quote: crossed, or a flick. */
export function shouldReply(
  fingerDx: number,
  velocity: number,
  crossed: boolean,
): boolean {
  if (crossed) return true;
  return fingerDx >= SWIPE_FLICK_PX && velocity >= SWIPE_FLICK_VELOCITY;
}

/**
 * Whether something between the finger and the row scrolls sideways AND is already scrolled.
 *
 * `scrollLeft > 0` is the whole difference from the old rule. A `pre` or `table` with 2px of
 * overflow and no scroll is not a sideways scroller yet: at scrollLeft 0 a rightwards pull is the
 * message's, and the user can still drag the code back by starting a leftwards drag.
 */
export function horizontalScrollBetween(
  target: Element | null,
  row: Element | null,
): boolean {
  for (
    let node: Element | null = target;
    node && node !== row;
    node = node.parentElement
  ) {
    if (!(node instanceof HTMLElement)) continue;
    const style = window.getComputedStyle(node);
    if (
      /(auto|scroll)/.test(style.overflowX) &&
      node.scrollWidth > node.clientWidth + 1 &&
      node.scrollLeft > 0
    )
      return true;
  }
  return false;
}

/** Whether a text selection is active, so a hold has to take the finger from the browser. */
export function hasActiveSelection(selection: Selection | null): boolean {
  return Boolean(
    selection && !selection.isCollapsed && selection.toString().trim(),
  );
}

/** The targets that own their own gesture: a press there is the control's, not the row's. */
const OWN_GESTURE =
  "button, input, textarea, select, [contenteditable='true'], [role='button'], [role='slider'], [role='switch']";

type Press = {
  id: number;
  source: "touch" | "pen";
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  baseX: number;
  originX: number;
  originY: number;
  decided: "none" | "horizontal" | "vertical" | "menu";
  samples: { x: number; t: number }[];
  /** The element the finger started on, for the sideways-scroller check at the decision. */
  target: Element | null;
};

export type SwipeReplyOptions = {
  /** The pull is offered where a quote is possible; the hold opens the menu when there is one. */
  enabled: boolean;
  onReply: () => void;
  onLongPress: (rect: DOMRect) => (() => void) | undefined;
};

export function useSwipeReply({
  enabled,
  onReply,
  onLongPress,
}: SwipeReplyOptions) {
  const x = useMotionValue(0);
  const scale = useMotionValue(1);
  const reduced = useReducedMotion() ?? false;
  const ref = useRef<HTMLDivElement | null>(null);
  const press = useRef<Press | null>(null);
  const longTimer = useRef<number | null>(null);
  const shrinkTimer = useRef<number | null>(null);
  const menuClose = useRef<(() => void) | null>(null);
  const menuOpenedAt = useRef(0);
  const callbacks = useRef({ enabled, onReply, onLongPress, reduced });
  callbacks.current = { enabled, onReply, onLongPress, reduced };

  const clearLongTimer = () => {
    if (longTimer.current !== null) {
      window.clearTimeout(longTimer.current);
      longTimer.current = null;
    }
  };
  const clearShrinkTimer = () => {
    if (shrinkTimer.current !== null) {
      window.clearTimeout(shrinkTimer.current);
      shrinkTimer.current = null;
    }
  };
  const clearTimers = () => {
    clearLongTimer();
    clearShrinkTimer();
  };
  const scaleTo = (value: number, duration = 0.23) => {
    if (callbacks.current.reduced) return;
    animate(scale, value, { duration, ease: EASE_OUT });
  };
  const release = (velocity = 0) => {
    clearTimers();
    const row = ref.current;
    if (row) {
      delete row.dataset.swiping;
      delete row.dataset.crossed;
      delete row.dataset.decision;
    }
    press.current = null;
    animate(scale, 1, { duration: 0.16, ease: EASE_OUT });
    animate(x, 0, {
      type: "spring",
      ...SPRING,
      velocity,
    });
  };

  const begin = (
    id: number,
    source: "touch" | "pen",
    pointX: number,
    pointY: number,
    target: EventTarget | null,
  ) => {
    if (!callbacks.current.enabled || press.current) return;
    if (!canStartAt(pointX)) return;
    const row = ref.current;
    if (target instanceof Element) {
      /*
       * A control inside a message keeps its own press, except inside a row marked
       * `data-swipe-allow`: the attachment tiles are buttons (they open the file), and a hold on
       * one is still the message's menu (#487 addition).
       */
      const own = target.closest(OWN_GESTURE);
      if (own && !own.closest("[data-swipe-allow]") && !target.closest("img")) {
        if (row) row.dataset.decision = "refused";
        return;
      }
      if (horizontalScrollBetween(target, ref.current)) {
        if (row) row.dataset.decision = "sideways";
        return;
      }
    }
    /*
     * A hold on selected text takes the finger from the browser. The selection is cleared now, not
     * when the menu opens, so the iOS magnifier and its copy menu never get the long press.
     */
    if (hasActiveSelection(window.getSelection())) {
      window.getSelection()?.removeAllRanges();
    }
    x.stop();
    scale.stop();
    menuClose.current = null;
    press.current = {
      id,
      source,
      startX: pointX,
      startY: pointY,
      lastX: pointX,
      lastY: pointY,
      baseX: x.get(),
      originX: pointX,
      originY: pointY,
      decided: "none",
      samples: [{ x: pointX, t: performance.now() }],
      target: target instanceof Element ? target : null,
    };
    if (row) row.dataset.decision = "none";
    clearTimers();
    shrinkTimer.current = window.setTimeout(() => {
      if (press.current?.decided === "none") scaleTo(PRESS_SHRINK);
    }, PRESS_SHRINK_START_MS);
    longTimer.current = window.setTimeout(() => {
      const current = press.current;
      if (!current) return;
      if (current.decided !== "none") return;
      if (
        longPressMoved(
          current.lastX - current.startX,
          current.lastY - current.startY,
        )
      )
        return;
      current.decided = "menu";
      const row = ref.current;
      if (!row) return;
      row.dataset.decision = "menu";
      delete row.dataset.swiping;
      delete row.dataset.crossed;
      /*
       * THE SCALE IS BACK AT 1 BEFORE THE MENU DRAWS (#487). The press shrink is only the hold's
       * signal; the menu's own message takes over from a clean 1, so a close that becomes a pull
       * does not start from 0.97.
       */
      animate(scale, 1, { duration: 0.16, ease: EASE_OUT });
      navigator.vibrate?.(8);
      const close = callbacks.current.onLongPress(row.getBoundingClientRect());
      menuClose.current = typeof close === "function" ? close : null;
      menuOpenedAt.current = performance.now();
    }, LONG_PRESS_MS);
  };

  const move = (
    pointX: number,
    pointY: number,
    event?: {
      preventDefault: () => void;
      cancelable?: boolean;
      timeStamp?: number;
    },
  ) => {
    const current = press.current;
    if (!current) return;
    const dx = pointX - current.startX;
    const dy = pointY - current.startY;
    current.lastX = pointX;
    current.lastY = pointY;
    if (current.decided === "menu") {
      /*
       * THE FIRST HORIZONTAL MOVE AFTER THE HOLD IS STILL THE PULL (#487). Chromium does not
       * deliver `touchmove` before ~15px, so a slow 250ms pull can reach 420ms with the page still
       * seeing dx=0; the menu opens and the same finger is already moving right. Within 150ms of
       * the open, a move that is clearly horizontal closes the menu and becomes the pull, with no
       * flash (the menu enters at opacity 0). A slide to an emoji is vertical, or arrives later,
       * and stays the menu's.
       */
      const sinceOpen = performance.now() - menuOpenedAt.current;
      if (sinceOpen <= 150 && dx >= 10 && dx >= Math.abs(dy) * 1.5) {
        menuClose.current?.();
        menuClose.current = null;
        current.decided = "none";
        const row = ref.current;
        if (row) row.dataset.decision = "none";
      } else {
        if (event?.cancelable !== false) event?.preventDefault();
        return;
      }
    }
    if (current.decided === "vertical") return;
    /*
     * THE PAGE CLAIMS A CLEARLY HORIZONTAL MOVE BEFORE THE 8px DECISION. Chrome's scroll slop is
     * around 10px, and a 42° arc reaches it before 8px on the horizontal axis: without this, the
     * browser starts a pan-y scroll, cancels the touch and the pull never happens. A move that is
     * at least as wide as tall is the page's; a vertical one still belongs to the scroller.
     */
    if (
      current.decided === "none" &&
      dx > 0 &&
      dx >= Math.abs(dy) &&
      dx >= SWIPE_EARLY_PX
    ) {
      /*
       * THE INNER SCROLLER IS ASKED BEFORE THE BROWSER IS STOPPED. Once a `pre` or a table wrapper
       * has been scrolled sideways, it keeps the touch (native scroll); at scrollLeft 0 the pull is
       * the message's and is claimed here, before any preventDefault steals the code's own gesture.
       */
      if (horizontalScrollBetween(current.target, ref.current)) {
        current.decided = "vertical";
        const row = ref.current;
        if (row) row.dataset.decision = "sideways";
        clearTimers();
        scaleTo(1, 0.16);
        return;
      }
      if (event?.cancelable !== false) event?.preventDefault();
    }
    if (current.decided === "none" && longPressMoved(dx, dy)) {
      clearLongTimer();
      scaleTo(1, 0.16);
    }
    if (current.decided === "none") {
      const direction = decideDirection(dx, dy);
      if (direction === "vertical") {
        current.decided = "vertical";
        const row = ref.current;
        if (row) row.dataset.decision = "vertical";
        clearTimers();
        scaleTo(1, 0.16);
        return;
      }
      if (direction !== "horizontal") return;
      /*
       * A CODE BLOCK OR A TABLE THAT ALREADY SCROLLS SIDEWAYS KEEPS THE TOUCH. At scrollLeft 0 the
       * pull is the message's and the browser is stopped here; once the inner scroller has moved,
       * a rightwards drag is its own. This is checked at the decision, not at touchstart, because
       * the scroller is not the touch target.
       */
      current.decided = "horizontal";
      current.originX = pointX;
      current.originY = pointY;
      current.baseX = x.get();
      clearTimers();
      scaleTo(1, 0.16);
      const row = ref.current;
      if (row) {
        row.dataset.swiping = "true";
        row.dataset.decision = "horizontal";
      }
      if (event?.cancelable !== false) event?.preventDefault();
    }
    if (current.decided !== "horizontal") return;
    if (event?.cancelable !== false) event?.preventDefault();
    const fingerDx = Math.max(0, pointX - current.originX);
    const value = Math.min(
      SWIPE_ELASTIC_MAX_PX,
      current.baseX + followedSwipe(fingerDx),
    );
    x.set(value);
    /*
     * THE SAMPLE TIME IS THE FINGER'S, NOT THE PAGE'S (#487). `performance.now()` here made a 45px
     * flick delivered late look slower than 0.35 px/ms; the flick rule then refused pulls whose
     * total distance already passed 18px. Chrome's `event.timeStamp` is the same clock as
     * `performance.now()` (both from the time origin) but carries when the touch happened, and the
     * CDP fingerprint is what the e2e keeps in the timestamp.
     */
    const sampledAt =
      typeof event?.timeStamp === "number" && Number.isFinite(event.timeStamp)
        ? event.timeStamp
        : performance.now();
    current.samples.push({ x: pointX, t: sampledAt });
    if (current.samples.length > 32) current.samples.shift();
    const row = ref.current;
    if (!row) return;
    const crossed = row.dataset.crossed === "true";
    if (value >= SWIPE_RESPOND_PX && !crossed) {
      row.dataset.crossed = "true";
      navigator.vibrate?.(8);
    } else if (value < SWIPE_UNDO_PX && crossed) {
      delete row.dataset.crossed;
    }
  };

  const end = (pointX?: number) => {
    const current = press.current;
    if (!current) return;
    if (current.decided === "menu") {
      clearTimers();
      press.current = null;
      return;
    }
    if (current.decided === "horizontal") {
      const fingerDx = Math.max(0, (pointX ?? current.lastX) - current.startX);
      const velocity = fingerVelocity(current.samples);
      const row = ref.current;
      const crossed = row?.dataset.crossed === "true";
      const reply = shouldReply(fingerDx, velocity, crossed);
      release(velocity * 1000);
      if (reply) {
        callbacks.current.onReply();
        /*
         * THE KEYBOARD OPENS INSIDE THE TOUCH. iOS only allows the keyboard from the event that
         * caused it; a requestAnimationFrame or a later state effect is too late and the box stays
         * closed. The composer is the only contenteditable in the conversation, so this is it.
         */
        document
          .querySelector<HTMLElement>(
            '[contenteditable="true"][role="textbox"]',
          )
          ?.focus();
      }
      return;
    }
    release();
  };

  const cancel = () => release();

  const api = useRef({ begin, move, end, cancel });
  api.current = { begin, move, end, cancel };

  useEffect(() => {
    const row = ref.current;
    if (!row) return;
    /*
     * THE BROWSER'S OWN LONG PRESS LOSES THE RACE (#487). A finger held on a link or a table made
     * Chromium open its context menu (and cancel the touch) at 500ms, while ours opened at 500. The
     * timer is now 430ms, and the context menu is refused for a second after a touch, so the
     * native callout never takes the menu that the hook just opened. A desktop right-click is not
     * a finger and keeps the browser's menu.
     */
    let lastTouchAt = 0;
    const onStart = (event: TouchEvent) => {
      lastTouchAt = performance.now();
      if (event.touches.length !== 1) {
        api.current.cancel();
        return;
      }
      const touch = event.touches[0];
      if (!touch) return;
      api.current.begin(
        touch.identifier,
        "touch",
        touch.clientX,
        touch.clientY,
        event.target,
      );
    };
    const onMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        api.current.cancel();
        return;
      }
      const touch = event.touches[0];
      if (!touch) return;
      api.current.move(touch.clientX, touch.clientY, event);
    };
    const onEnd = (event: TouchEvent) => {
      const current = press.current;
      if (!current) return;
      if (current.source !== "touch") return;
      if (current.decided === "menu" || current.decided === "horizontal") {
        if (event.cancelable) event.preventDefault();
      }
      const touch = event.changedTouches[0];
      api.current.end(touch?.clientX);
    };
    const onCancel = () => api.current.cancel();
    /*
     * A drag would take the touch from the row the same way the context menu did: an image or a
     * link is a drag source by default, and Chromium starts an HTML5 drag on the first rightwards
     * move. The message owns every drag inside it.
     */
    const onContextMenu = (event: Event) => {
      if (performance.now() - lastTouchAt > 1_000) return;
      event.preventDefault();
    };
    const onDragStart = (event: Event) => {
      if (performance.now() - lastTouchAt > 1_000) return;
      event.preventDefault();
    };
    row.addEventListener("touchstart", onStart, { passive: true });
    row.addEventListener("touchmove", onMove, { passive: false });
    row.addEventListener("touchend", onEnd, { passive: false });
    row.addEventListener("touchcancel", onCancel, { passive: true });
    row.addEventListener("contextmenu", onContextMenu, { capture: true });
    row.addEventListener("dragstart", onDragStart);
    return () => {
      row.removeEventListener("touchstart", onStart);
      row.removeEventListener("touchmove", onMove);
      row.removeEventListener("touchend", onEnd);
      row.removeEventListener("touchcancel", onCancel);
      row.removeEventListener("contextmenu", onContextMenu, { capture: true });
      row.removeEventListener("dragstart", onDragStart);
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: clearTimers reads refs only; re-running the cleanup every render would drop a live timer.
  useEffect(
    () => () => {
      clearTimers();
    },
    [],
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType !== "pen") return;
    api.current.begin(
      event.pointerId,
      "pen",
      event.clientX,
      event.clientY,
      event.target,
    );
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType !== "pen" || press.current?.source !== "pen") return;
    api.current.move(event.clientX, event.clientY, event);
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType !== "pen") return;
    api.current.end(event.clientX);
  };

  return {
    x,
    scale,
    ref,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: () => api.current.cancel(),
    },
  };
}
