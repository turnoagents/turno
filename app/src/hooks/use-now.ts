import { useCallback, useRef, useSyncExternalStore } from "react";

export function isPageVisible(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden" && !document.hidden;
}

type SharedClock = {
  now: number;
  listeners: Set<() => void>;
  timer: number | null;
  visibilityHandler: (() => void) | null;
};

/**
 * One shared clock per cadence (`intervalMs`), paused while the tab is hidden.
 *
 * Multiple running timers (work blocks, running commands, work lines, cooldown countdowns) share a
 * single `setInterval` and `visibilitychange` listener instead of spawning one timer per mounted
 * component. When the last subscriber unmounts, both the interval and listener are torn down.
 */
const sharedClocks = new Map<number, SharedClock>();

function notify(clock: SharedClock): void {
  clock.now = Date.now();
  for (const listener of clock.listeners) listener();
}

function startTimer(intervalMs: number, clock: SharedClock): void {
  if (clock.timer !== null || typeof window === "undefined") return;
  if (!isPageVisible()) return;
  clock.timer = window.setInterval(() => {
    if (!isPageVisible()) {
      stopTimer(clock);
      return;
    }
    notify(clock);
  }, intervalMs);
}

function stopTimer(clock: SharedClock): void {
  if (clock.timer === null || typeof window === "undefined") return;
  window.clearInterval(clock.timer);
  clock.timer = null;
}

function getOrCreateClock(intervalMs: number): SharedClock {
  let clock = sharedClocks.get(intervalMs);
  if (!clock) {
    clock = {
      now: Date.now(),
      listeners: new Set(),
      timer: null,
      visibilityHandler: null,
    };
    sharedClocks.set(intervalMs, clock);
  }
  return clock;
}

function subscribeSharedClock(
  intervalMs: number,
  listener: () => void,
): () => void {
  const clock = getOrCreateClock(intervalMs);
  const first = clock.listeners.size === 0;
  clock.listeners.add(listener);
  if (first) {
    clock.now = Date.now();
    if (typeof document !== "undefined") {
      const onVisibility = () => {
        if (isPageVisible()) {
          notify(clock);
          startTimer(intervalMs, clock);
        } else {
          stopTimer(clock);
        }
      };
      clock.visibilityHandler = onVisibility;
      document.addEventListener("visibilitychange", onVisibility);
    }
    startTimer(intervalMs, clock);
  }
  return () => {
    clock.listeners.delete(listener);
    if (clock.listeners.size === 0) {
      stopTimer(clock);
      if (clock.visibilityHandler && typeof document !== "undefined") {
        document.removeEventListener(
          "visibilitychange",
          clock.visibilityHandler,
        );
        clock.visibilityHandler = null;
      }
      sharedClocks.delete(intervalMs);
    }
  };
}

function snapshotSharedClock(intervalMs: number, fallback: number): number {
  return sharedClocks.get(intervalMs)?.now ?? fallback;
}

const NOOP_UNSUBSCRIBE = () => {};

/**
 * The current time, ticking while `enabled` is true and the tab is visible.
 *
 * Used where a screen says how long until something the server timed (account pause #690) or how
 * long active chat work has been running. One shared interval per cadence across the whole app,
 * and none at all when nothing is subscribed or while the tab is hidden in the background (#766).
 */
export function useNow(enabled = true, intervalMs = 1000): number {
  const cadence = Math.max(100, Math.floor(intervalMs));
  const fallbackRef = useRef<number | null>(null);
  if (fallbackRef.current === null) {
    fallbackRef.current = Date.now();
  }

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      enabled ? subscribeSharedClock(cadence, onStoreChange) : NOOP_UNSUBSCRIBE,
    [enabled, cadence],
  );

  const getSnapshot = useCallback(
    () =>
      enabled
        ? snapshotSharedClock(cadence, fallbackRef.current as number)
        : (fallbackRef.current as number),
    [enabled, cadence],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
