/**
 * The server side of the desktop's long poll (#2663).
 *
 * The native app asks `?wait=<seconds>` for two rare things: the next host-access operation and a
 * connection the server found refused. The server holds the read here instead of answering at once,
 * so an idle desktop asks about twice a minute rather than every second or two. A server that does
 * not know the query answers at once, and the client backs off instead of spinning.
 */

/** The longest a read is held: the desktop asks for 25 s, and RFC 6202 (5.5) allows 30 s. */
export const LONG_POLL_MOST_MS = 25_000;

/** The header that tells a desktop its ask was held, not answered at once by an older server. */
export const LONG_POLL_HEADER = "OpenBot-Long-Poll";

/**
 * `wait` as milliseconds, or null when the desktop did not ask to hold (`?wait=` absent). An
 * invalid value answers at once, as an older desktop always did; the wait is capped at 25 s.
 */
export function longPollWaitMs(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.min(Math.round(seconds * 1000), LONG_POLL_MOST_MS);
}
