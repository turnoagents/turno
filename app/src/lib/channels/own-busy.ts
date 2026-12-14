/**
 * The turns this tab is running, per conversation.
 *
 * A turn runs in the browser that sent it, and this tab knows exactly when it starts and ends. The
 * server now says a run's end to every client (#584); a tab that is between two runs of its own turn
 * must not take that word for its row, or a chart or an approval made the conversation look idle
 * while it was still working. Kept apart from the cache and from what the socket said, like
 * `busy-turns.ts` keeps the named turns apart from the bare flag.
 */
const own = new Set<string>();

/** This tab began or ended a turn in a conversation. */
export function noteOwnBusy(channelId: string, busy: boolean): void {
  if (busy) own.add(channelId);
  else own.delete(channelId);
}

/** Whether this tab has a turn running in the conversation. */
export function hasOwnBusy(channelId: string): boolean {
  return own.has(channelId);
}

/**
 * Conversations where the server's last bare word, said while this tab's own turn was running, was
 * "the run ended". It is not taken then, and it is taken when the turn itself ends: dropped for
 * good, the bare start the server had said before it stayed alone and the conversation read
 * "Working…" until a reload, on every turn the provider refused (#491).
 */
const heldEnds = new Set<string>();

/** Keep, or forget, the server's bare end for when this tab's own turn is over. */
export function holdBareEnd(channelId: string, held: boolean): void {
  if (held) heldEnds.add(channelId);
  else heldEnds.delete(channelId);
}

/** Whether a bare end waits for this conversation; asking takes it. */
export function takeHeldEnd(channelId: string): boolean {
  return heldEnds.delete(channelId);
}

/** For tests: forget everything, as a fresh tab would. */
export function resetOwnBusy(): void {
  own.clear();
  heldEnds.clear();
}
