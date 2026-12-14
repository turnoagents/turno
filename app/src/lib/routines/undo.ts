import { useEffect } from "react";

/**
 * What ⌘Z (or Ctrl+Z) undoes on this screen.
 *
 * A destructive action that waits a few seconds before it is sent keeps its way out here, so the
 * shortcut the design promises and the toast's own "Undo" button run the same function and cannot
 * drift apart. Entries are keyed: registering the same action twice replaces the first, and an
 * entry is expected to unregister itself when its offer ends.
 *
 * It is deliberately NOT a general undo history. A routine deleted, or every routine paused, is the
 * only kind of action this screen holds for a moment; anything older is not reachable with ⌘Z.
 */
type UndoEntry = { id: string; run: () => void };

const entries: UndoEntry[] = [];

export function registerUndo(id: string, run: () => void): void {
  unregisterUndo(id);
  entries.push({ id, run });
}

export function unregisterUndo(id: string): void {
  const index = entries.findIndex((entry) => entry.id === id);
  if (index >= 0) entries.splice(index, 1);
}

/** Runs the most recently offered way out, if there is one. */
export function runLatestUndo(): boolean {
  const last = entries.at(-1);
  if (!last) return false;
  unregisterUndo(last.id);
  last.run();
  return true;
}

/** Nothing to undo across a fresh page: an offer belongs to the screen that made it. */
export function forgetUndoForTests(): void {
  entries.length = 0;
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

/**
 * The screen's ⌘Z. Installed once by the Routines screen. It leaves the shortcut alone inside a
 * field, where the browser's own undo belongs to what the person is typing.
 */
export function useUndoShortcut(enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() !== "z" || event.shiftKey || event.altKey)
        return;
      if (isTyping(event.target)) return;
      if (runLatestUndo()) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
