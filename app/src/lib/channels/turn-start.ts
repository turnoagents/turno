/**
 * When this screen's turn started, kept across leaving and coming back (#454).
 *
 * THE TURN OUTLIVES THE SCREEN. A person who leaves the conversation while the Bot is working and
 * comes back used to lose the clock and the step: the start was a ref in the screen that unmounted,
 * and the step is only read when the start is known. The turn itself did not stop — the server keeps
 * running it — so the screen should come back saying the same thing it said before.
 *
 * A REF IS NOT ENOUGH AND THE SERVER DOES NOT HAVE IT. This is the same tab's own knowledge, so it
 * lives in `sessionStorage`: it survives the route change and a reload, and it is gone when the tab
 * is. The stored line carries the P3 turn id (the strongest proof, from the live busy set) and the
 * person's message id as a fallback; a different turn or message means the stored start belongs to
 * an older one and is not used.
 *
 * THE OTHER DEVICE IS UNCHANGED. It has no stored start of its own, so it keeps the agreed
 * "Working…" without a clock; only the device that started the turn remembers how long it has been.
 */
type StoredTurnStart = {
  startedAt: number;
  /** The person's message that opened the turn; the id is what makes the start still this turn's. */
  messageId: string | null;
  /** The P3 turn id, when this screen named one; the live set can prove it is still the same turn. */
  turnId: string | null;
};

const key = (channelId: string) => `openbot.turn-start.${channelId}`;

function storage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    // A browser with storage disabled reads as "no memory", never as a crash.
    return null;
  }
}

/** Remember this tab's turn start, tied to the message that opened it. */
export function rememberTurnStart(
  channelId: string,
  startedAt: number,
  messageId: string | null,
  turnId: string | null,
): void {
  if ((!messageId && !turnId) || !Number.isFinite(startedAt)) return;
  try {
    storage()?.setItem(
      key(channelId),
      JSON.stringify({
        startedAt,
        messageId,
        turnId,
      } satisfies StoredTurnStart),
    );
  } catch {
    // Full or blocked storage loses the clock, not the turn.
  }
}

/**
 * The start this tab remembers for the turn that is still active, or null.
 *
 * THE TURN ID IS THE STRONGEST PROOF: the P3 set holds the turns the server announced, and the
 * channel read keeps it across a route change. The message id is the fallback for a server or a
 * moment without ids. A different message means a different turn: the stored time is from an older
 * one and a clock that started before the message on screen would be a lie. Malformed or future
 * values are refused too.
 */
export function restoredTurnStart(
  channelId: string,
  active: { messageId: string | null; activeTurnIds?: readonly string[] },
): number | null {
  if (!active.messageId && (active.activeTurnIds?.length ?? 0) === 0)
    return null;
  try {
    const raw = storage()?.getItem(key(channelId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredTurnStart>;
    const sameTurn =
      parsed.turnId != null && active.activeTurnIds?.includes(parsed.turnId);
    const sameMessage =
      active.messageId != null && parsed.messageId === active.messageId;
    if (!sameTurn && !sameMessage) return null;
    if (
      typeof parsed.startedAt !== "number" ||
      !Number.isFinite(parsed.startedAt)
    )
      return null;
    if (parsed.startedAt > Date.now()) return null;
    return parsed.startedAt;
  } catch {
    return null;
  }
}

/**
 * Forget the remembered start, when the turn ended or this screen no longer owns it.
 *
 * WITH A TURN ID, ONLY THAT TURN IS FORGOTTEN. The write and the forget are deferred to after the
 * frame that clears the composer; a later turn's start can land between them, and the old turn's
 * forget must not take the new one's clock.
 */
export function forgetTurnStart(
  channelId: string,
  turnId?: string | null,
): void {
  try {
    const store = storage();
    if (!store) return;
    if (turnId != null) {
      const raw = store.getItem(key(channelId));
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredTurnStart>;
        if (parsed.turnId != null && parsed.turnId !== turnId) return;
      }
    }
    store.removeItem(key(channelId));
  } catch {
    // Nothing to do: a stale entry is refused by the message id anyway.
  }
}
