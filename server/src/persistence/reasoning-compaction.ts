import { type BaseEvent, EventType } from "@ag-ui/client";

/**
 * ONE REASONING CONTENT EVENT PER MESSAGE ON REPLAY (04/12, conversation that froze the app).
 *
 * Reopening a thread replays every stored run through the runtime's `connect`, and the runtime's
 * `compactEvents` merges text deltas but leaves reasoning deltas as they streamed. A long Bot thread
 * held 85,063 events, 76,849 of them `REASONING_MESSAGE_CONTENT` deltas of a few characters, and the
 * screen spent minutes applying them one by one: the conversation stayed on its skeleton and the
 * web view held a core at 100%.
 *
 * The deltas of one reasoning message are joined into the first of them, in place; nothing else
 * moves, so the order of starts, ends, tool calls and text is what was streamed. The joined text is
 * the same text the screen would have built by appending each delta.
 */
export function compactReasoningDeltas(events: BaseEvent[]): BaseEvent[] {
  let deltas = 0;
  for (const event of events)
    if (event.type === EventType.REASONING_MESSAGE_CONTENT) deltas += 1;
  if (deltas < 2) return events;

  const firstAt = new Map<string, number>();
  const parts = new Map<string, string[]>();
  const kept: BaseEvent[] = [];
  for (const event of events) {
    if (event.type !== EventType.REASONING_MESSAGE_CONTENT) {
      kept.push(event);
      continue;
    }
    const content = event as BaseEvent & {
      messageId?: unknown;
      delta?: unknown;
    };
    if (
      typeof content.messageId !== "string" ||
      typeof content.delta !== "string"
    ) {
      kept.push(event);
      continue;
    }
    const seen = parts.get(content.messageId);
    if (seen) {
      seen.push(content.delta);
      continue;
    }
    parts.set(content.messageId, [content.delta]);
    firstAt.set(content.messageId, kept.length);
    kept.push(event);
  }
  for (const [messageId, at] of firstAt) {
    const joined = parts.get(messageId) ?? [];
    if (joined.length < 2) continue;
    kept[at] = {
      ...(kept[at] as BaseEvent),
      delta: joined.join(""),
    } as BaseEvent;
  }
  return kept;
}
