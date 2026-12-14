import { useEffect, useState } from "react";

/** How long a sign-in may stay silent before the screen says it is still going (#573). */
export const SLOW_CONNECT_MS = 20_000;

/**
 * Whether a pending request has taken long enough to need a second sentence.
 *
 * The first click already shows "Connecting…"; twenty seconds later the same button is no longer
 * evidence that anything is happening, and the person needs to be told the request is still open
 * rather than that the screen froze.
 */
export function usePendingSlow(active: boolean, delay = SLOW_CONNECT_MS) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) {
      setSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setSlow(true), delay);
    return () => window.clearTimeout(timer);
  }, [active, delay]);
  return slow;
}
