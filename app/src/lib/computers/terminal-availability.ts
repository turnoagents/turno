import { useSyncExternalStore } from "react";
import { activityFor, subscribeToActivity } from "./activity";

/**
 * Whether a Bot's computer has a terminal worth showing a tab for.
 *
 * THE SERVER DOES NOT SAY. Whether commands run is the computer's own setting, and only its terminal
 * socket answers it (by refusing). Until the status route carries a `commands` flag, a terminal is
 * offered when the Bot has run a command in this conversation, and withdrawn for the rest of the
 * visit once the computer refuses one. A computer that runs no commands never shows a tab whose only
 * content is an error.
 */
const refused = new Set<string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const stopActivity = subscribeToActivity(listener);
  return () => {
    listeners.delete(listener);
    stopActivity();
  };
}

/** The computer refused a terminal: it runs no commands. */
export function markTerminalRefused(computerId: string): void {
  if (refused.has(computerId)) return;
  refused.add(computerId);
  for (const listener of listeners) listener();
}

/** The refusal the computer sends, in the words it uses. */
export function isTerminalRefusal(message: string): boolean {
  return /doesn't run commands|no terminal to show/i.test(message);
}

function offered(computerId: string): boolean {
  if (refused.has(computerId)) return false;
  return activityFor(computerId).some((entry) => entry.kind === "command");
}

export function useTerminalOffered(computerId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => offered(computerId),
    () => false,
  );
}

/** For tests. */
export function resetTerminalRefusals(): void {
  refused.clear();
}
