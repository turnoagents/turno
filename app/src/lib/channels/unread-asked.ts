import { useSyncExternalStore } from "react";

/**
 * An "unread" a person asked for by hand, and the screen that must leave it alone (#474).
 *
 * A CONVERSATION OPEN ON SCREEN MARKS ITSELF READ, which is right almost always — somebody reading is
 * reading — and exactly wrong for the moment after they ask for the dot back: the effect that makes
 * the row read unseen is the same one that clears it.
 *
 * SO THE REQUEST IS A FACT, NOT A TIMER (#474 review). The first version compared the clock to the
 * instant of the request, which is always in the past by the time the effect runs: the comparison was
 * never true, and only the four-second window in `mark-read.ts` was holding anything back. What the
 * screen actually needs to know is "was this conversation asked to be unread, and has nothing been
 * said since?" — and that is a state, not a duration. The answer stands for as long as the
 * conversation's last message is the one it was asked about; a message said since is unseen on its
 * own terms, and the screen marks it read as it always did.
 *
 * A tiny external store rather than a React context: the screen that makes the request
 * (`channel-chat`) is drawn INSIDE the route that must stand off (`channel/$channelId`), so the value
 * has to travel up, not down.
 */
const asked = new Map<string, { lastMessageAt: string | null }>();
const listeners = new Set<() => void>();

/** Note that this conversation was just asked to be unread, and wake whatever reads it. */
export function noteUnreadAsked(
  conversationId: string,
  lastMessageAt: string | null = null,
): void {
  asked.set(conversationId, { lastMessageAt });
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Whether this conversation is standing aside from its own marking, because a person asked for it to
 * be unread and nothing has been said since.
 *
 * TRUE IS NOT A DELAY: it answers exactly the question the marking effect asks, and it goes false the
 * moment the conversation's last message moves. `snapshot` is a string so `useSyncExternalStore` can
 * compare it; the effect only needs the truth of it.
 */
export function useUnreadAsked(
  conversationId: string,
  lastMessageAt: string | null,
): boolean {
  return useSyncExternalStore(
    subscribe,
    () => {
      const entry = asked.get(conversationId);
      if (!entry) return false;
      // A message said since the request is unseen for the ordinary reason; the stand-off is over.
      return entry.lastMessageAt === lastMessageAt;
    },
    () => false,
  );
}
