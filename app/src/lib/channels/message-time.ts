import i18n from "@/i18n";

/**
 * The clock on a message and the label of a day (#490), in the person's language.
 *
 * The wire carries an ISO instant the server first saw the message. A message from before the
 * sidecar has no time and gets none: nothing is inferred from the run or the page's clock.
 */
const DAY_MS = 86_400_000;

function locale(): string {
  return i18n.language?.startsWith("en") ? "en" : "pt-BR";
}

/** "17:42" in pt, "5:42 PM" in en; null for a missing or unreadable instant. */
export function formatMessageTime(at: string | undefined): string | null {
  if (!at) return null;
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return null;
  return new Intl.DateTimeFormat(locale(), {
    hour: "2-digit",
    minute: "2-digit",
    hour12: locale() === "en",
  }).format(when);
}

/** Local calendar day, for grouping the transcript. */
export function dayKey(at: string): string | null {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return null;
  return `${when.getFullYear()}-${when.getMonth()}-${when.getDate()}`;
}

/** "Hoje", "Ontem", or the short date ("qua., 25 de nov." / "Wed, Nov 25"). */
export function formatDayLabel(at: string): string | null {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return null;
  const today = new Date();
  const start = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  ).getTime();
  const day = new Date(
    when.getFullYear(),
    when.getMonth(),
    when.getDate(),
  ).getTime();
  if (day === start) return i18n.t("Today");
  if (day === start - DAY_MS) return i18n.t("Yesterday");
  return new Intl.DateTimeFormat(locale(), {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(when);
}
