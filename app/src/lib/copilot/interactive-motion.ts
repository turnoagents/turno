/**
 * Centralized motion tokens for native interactive chat components (#798 Phase 1).
 *
 * Keeping all durations, easing curves, and reduced-motion helpers in one file makes it easy
 * for design (Figma) to tune motion rhythm globally and guarantees every interactive card, chart,
 * KPI counter, and Explorer readout honors `prefers-reduced-motion`.
 */
import { useEffect, useState } from "react";

export const INTERACTIVE_EASE = [0.22, 1, 0.36, 1] as const;

export const INTERACTIVE_DURATION = {
  /** Soft card / surface entrance (ms). */
  cardEnterMs: 220,
  /** KPI count-up duration (ms). */
  kpiCountMs: 420,
  /** Recharts draw-in animation duration (ms). */
  chartDrawMs: 480,
  /** Explorer readout transition (ms). */
  explorerValueMs: 140,
} as const;

export const INTERACTIVE_MOTION = {
  card: {
    initial: { opacity: 0, y: 6 },
    animate: { opacity: 1, y: 0 },
    transition: {
      duration: INTERACTIVE_DURATION.cardEnterMs / 1000,
      ease: INTERACTIVE_EASE,
    },
  },
  readout: {
    initial: { opacity: 0.65, y: 2 },
    animate: { opacity: 1, y: 0 },
    transition: {
      duration: INTERACTIVE_DURATION.explorerValueMs / 1000,
      ease: INTERACTIVE_EASE,
    },
  },
} as const;

/** Observe the user's `prefers-reduced-motion` media query safely in browser or SSR/test environments. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, []);

  return reduced;
}

/** Animate a numeric KPI value smoothly from 0 (or previous value) to `target`, unless reduced motion is on. */
export function useCountUp(
  target: number | null,
  reducedMotion: boolean,
  durationMs = INTERACTIVE_DURATION.kpiCountMs,
): number | null {
  const [display, setDisplay] = useState<number | null>(target);

  useEffect(() => {
    if (target === null || !Number.isFinite(target)) {
      setDisplay(target);
      return;
    }
    if (reducedMotion || typeof requestAnimationFrame === "undefined") {
      setDisplay(target);
      return;
    }
    const startVal = 0;
    const startTime = performance.now();
    let frame = 0;

    const tick = (now: number) => {
      const progress = Math.min(1, (now - startTime) / durationMs);
      // Cubic ease-out matching INTERACTIVE_EASE feel
      const eased = 1 - (1 - progress) ** 3;
      setDisplay(startVal + (target - startVal) * eased);
      if (progress < 1) {
        frame = requestAnimationFrame(tick);
      } else {
        setDisplay(target);
      }
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, reducedMotion, durationMs]);

  return display;
}
