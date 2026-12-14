import type { Message } from "@ag-ui/client";

/**
 * The messages a turn is run with: what the screen sent, with the stored messages that come before
 * the screen's first message put back in front.
 *
 * The screen loads a long conversation a page at a time, so it can send a turn that starts in the
 * middle of the thread. The stored snapshot is the whole conversation. Only the part before the
 * screen's first message is added, and nothing the screen sent is moved or replaced. When the
 * screen's first message is not in the snapshot (a new thread, or a history the screen built on its
 * own), the turn is left as sent. Returns `sent` itself when there is nothing to add.
 */
export function withEarlierHistory(
  stored: readonly Message[],
  sent: Message[],
): Message[] {
  const first = sent[0];
  if (!first || stored.length === 0) return sent;
  const at = stored.findIndex((message) => message.id === first.id);
  if (at <= 0) return sent;
  const present = new Set(sent.map((message) => message.id));
  const earlier = stored
    .slice(0, at)
    .filter((message) => !present.has(message.id));
  if (earlier.length === 0) return sent;
  return [...earlier, ...sent];
}
