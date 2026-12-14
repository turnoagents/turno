import i18n from "@/i18n";

const RELATIVE_UNITS = [
  { limit: 60_000, divisor: 1_000, unit: "second" },
  { limit: 3_600_000, divisor: 60_000, unit: "minute" },
  { limit: 86_400_000, divisor: 3_600_000, unit: "hour" },
  { limit: 604_800_000, divisor: 86_400_000, unit: "day" },
  { limit: Number.POSITIVE_INFINITY, divisor: 604_800_000, unit: "week" },
] as const;

/** In the language of the screen, not the browser's: the sentence beside it is the screen's. */
const relativeFormat = (): Intl.RelativeTimeFormat =>
  new Intl.RelativeTimeFormat(i18n.language || undefined, { numeric: "auto" });

/** Locale-aware relative timestamp, e.g. "2 minutes ago". */
export function relativeTime(iso: string): string {
  const time = new Date(iso).getTime();
  // An invalid date used to flow into `Math.abs(NaN)` comparisons and `format(-NaN)`, which
  // answers "NaN weeks ago" or throws depending on ICU. Return the input unchanged instead.
  if (!Number.isFinite(time)) return iso;
  const elapsed = Date.now() - time;
  const scale =
    RELATIVE_UNITS.find(({ limit }) => Math.abs(elapsed) < limit) ??
    RELATIVE_UNITS[RELATIVE_UNITS.length - 1];
  return relativeFormat().format(
    -Math.round(elapsed / scale.divisor),
    scale.unit,
  );
}

const SHORT_UNITS = [
  { limit: 3_600_000, divisor: 60_000, suffix: "m" },
  { limit: 86_400_000, divisor: 3_600_000, suffix: "h" },
  { limit: 604_800_000, divisor: 86_400_000, suffix: "d" },
  { limit: Number.POSITIVE_INFINITY, divisor: 604_800_000, suffix: "w" },
] as const;

/**
 * The sidebar's compact timestamp: "now", "5m", "3h", "2d", "6w".
 *
 * Rounded down, so a unit never shows its own upper bound ("60m"). A time slightly ahead of this
 * clock, from a server whose clock runs fast, reads as "now" rather than a negative number.
 */
export function relativeTimeShort(iso: string, now: Date = new Date()): string {
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return iso;
  const elapsed = now.getTime() - time;
  if (elapsed < 60_000) return "now";
  const scale =
    SHORT_UNITS.find(({ limit }) => elapsed < limit) ??
    SHORT_UNITS[SHORT_UNITS.length - 1];
  return `${Math.floor(elapsed / scale.divisor)}${scale.suffix}`;
}

/**
 * The compact time of the UI-V2 sidebar (#300): "Now", "5m", "3h", "2d", "6w" in English and
 * "Agora", "5 min", "3 h", "2 d", "6 sem" in Portuguese. The same count as {@link relativeTimeShort},
 * the unit in the language of the screen.
 */
export function agoLabel(iso: string, now: Date = new Date()): string {
  const short = relativeTimeShort(iso, now);
  if (short === "now") return i18n.t("Now");
  const n = short.slice(0, -1);
  switch (short.slice(-1)) {
    case "m":
      return i18n.t("{{n}}m", { n });
    case "h":
      return i18n.t("{{n}}h", { n });
    case "d":
      return i18n.t("{{n}}d", { n });
    case "w":
      return i18n.t("{{n}}w", { n });
    default:
      return short;
  }
}
