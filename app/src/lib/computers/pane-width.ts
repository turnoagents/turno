import { useEffect, useState } from "react";

/** The computer column's width limits, in CSS pixels. */
export const COMPUTER_PANE_MIN = 320;
export const COMPUTER_PANE_MAX = 720;
export const COMPUTER_PANE_DEFAULT = 400;

/** A page is read, not watched: it opens wider (Figma Páginas 03) and remembers its own width. */
export const CANVAS_PANE_MAX = 960;
export const CANVAS_PANE_DEFAULT = 612;

/** Keep a width inside the range the pane can actually use. */
export function clampComputerPaneWidth(width: number): number {
  return Math.min(COMPUTER_PANE_MAX, Math.max(COMPUTER_PANE_MIN, width));
}

function clampCanvasPaneWidth(width: number): number {
  return Math.min(CANVAS_PANE_MAX, Math.max(COMPUTER_PANE_MIN, width));
}

type Pane = "computer" | "canvas";
function storageKey(userId: string | undefined, pane: Pane): string | null {
  return userId ? `openbot.${pane}-pane-width:${userId}` : null;
}

/**
 * The computer column's width for this person in this browser.
 *
 * Kept beside the skin's pre-paint cache rather than on the account: the server has no preference
 * field for it, and inventing one would be a contract change. The key includes the person, so two
 * people sharing a browser do not inherit each other's column.
 */
export function useComputerPaneWidth(
  userId: string | undefined,
  pane: Pane = "computer",
) {
  const canvas = pane === "canvas";
  const [width, setWidth] = useState(
    canvas ? CANVAS_PANE_DEFAULT : COMPUTER_PANE_DEFAULT,
  );
  const key = storageKey(userId, pane);
  const clamp = canvas ? clampCanvasPaneWidth : clampComputerPaneWidth;

  useEffect(() => {
    if (!key) return;
    try {
      const stored = Number(window.localStorage.getItem(key));
      if (Number.isFinite(stored) && stored > 0) setWidth(clamp(stored));
    } catch {
      // A browser that refuses storage still lets the column be dragged for this visit.
    }
  }, [key, clamp]);

  useEffect(() => {
    if (!key) return;
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem(key, String(Math.round(width)));
      } catch {
        // Same as above: the width works for this visit without a cache.
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [key, width]);

  return {
    width,
    setWidth: (next: number) => setWidth(clamp(next)),
  };
}
