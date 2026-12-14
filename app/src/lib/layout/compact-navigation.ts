/*
 * THE COMPACT NAVIGATION ("Só ícones", #692 etapa 2). The sidebar's places can be drawn as one
 * horizontal row of 24×28 icon tiles instead of the labelled list, which leaves the conversation
 * list a screenful more room. The choice is the person's, remembered across reloads in
 * `localStorage`, and changed from three places that must agree at once: the "Só ícones" button in
 * the sidebar, the "Mostrar nomes" button in the compact row, Settings › Appearance, and ⌘⇧B on a
 * Mac. They all read the same external store, so a change in one redraws the others in the same
 * frame.
 */
import { useSyncExternalStore } from "react";

export const COMPACT_NAV_KEY = "turno.sidebar.compact";
const COMPACT_NAV_EVENT = "turno:compact-navigation";

function read(): boolean {
  try {
    return window.localStorage.getItem(COMPACT_NAV_KEY) === "1";
  } catch {
    // Private mode: the row stays expanded, which is the safe default.
    return false;
  }
}

function subscribe(notify: () => void): () => void {
  const onLocal = () => notify();
  // `storage` fires in the other tabs, so two windows of the app follow each other.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === COMPACT_NAV_KEY) notify();
  };
  window.addEventListener(COMPACT_NAV_EVENT, onLocal);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(COMPACT_NAV_EVENT, onLocal);
    window.removeEventListener("storage", onStorage);
  };
}

/** The saved choice, read without a component (the first paint of the sidebar). */
export function compactNavigation(): boolean {
  return read();
}

/** Saves the choice and tells every reader in this window. */
export function setCompactNavigation(next: boolean): void {
  try {
    window.localStorage.setItem(COMPACT_NAV_KEY, next ? "1" : "0");
  } catch {
    // Storage unavailable: the event below still redraws this visit.
  }
  window.dispatchEvent(new Event(COMPACT_NAV_EVENT));
}

/** The choice as state: `[compact, setCompact]`, synced with every other reader. */
export function useCompactNavigation(): [boolean, (next: boolean) => void] {
  const compact = useSyncExternalStore(subscribe, read, () => false);
  return [compact, setCompactNavigation];
}
