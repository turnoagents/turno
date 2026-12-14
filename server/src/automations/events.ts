/**
 * Lightweight internal event bus for event-driven automations (#684).
 *
 * Modules that produce Turno's 7 internal events (`task.status_changed`, `task.created`,
 * `project.file_added`, `page.commented`, `routine.failed`, `model_account.limit_reached`,
 * `approval.requested`) emit here without introducing circular dependencies on the engine.
 */

import type { AutomationEvent } from "./engine";

export type InternalAutomationEventListener = (
  event: AutomationEvent,
) => void | Promise<void>;

const listeners = new Set<InternalAutomationEventListener>();

/** Subscribe to internal automation events. Returns an unsubscribe function. */
export function subscribeInternalAutomationEvents(
  listener: InternalAutomationEventListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Emit an internal automation event to all registered listeners.
 * Listener failures are caught so emitting an event never breaks the primary domain write.
 */
export function emitInternalAutomationEvent(event: AutomationEvent): void {
  for (const listener of listeners) {
    try {
      const result = listener(event);
      if (result && typeof (result as Promise<unknown>).catch === "function") {
        void (result as Promise<unknown>).catch((error) => {
          console.error(
            JSON.stringify({
              type: "automation-event-dispatch-failed",
              eventId: event.id,
              eventType: event.type,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        });
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "automation-event-dispatch-failed",
          eventId: event.id,
          eventType: event.type,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }
}
