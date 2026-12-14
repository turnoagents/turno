/**
 * Meta's 24-hour reply window, as a countdown the banner can read.
 *
 * The window is closed at the instant it ends; nothing here rounds up a closed one into "1 min".
 * A missing or unreadable date is no banner at all, never a wrong one.
 */
export type DeliveryWindow =
  | { open: true; hours: number; minutes: number }
  | { open: false };

export function deliveryWindow(
  endsAt: string | null | undefined,
  now: number,
): DeliveryWindow | null {
  if (!endsAt) return null;
  const end = Date.parse(endsAt);
  if (Number.isNaN(end)) return null;
  const left = end - now;
  if (left <= 0) return { open: false };
  const totalMinutes = Math.ceil(left / 60_000);
  return {
    open: true,
    hours: Math.floor(totalMinutes / 60),
    minutes: totalMinutes % 60,
  };
}
