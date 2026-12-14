/** Money and counts the way the person reads them. Whole micro-units in, text out. */

const money = (currency: "BRL" | "USD", locale: string) =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "symbol",
  });

/** `R$ 12,47` in pt-BR; the narrow symbol is the same in English, which only changes the separators. */
export function formatBrl(micro: number, locale: string): string {
  return money("BRL", locale)
    .format(micro / 1_000_000)
    .replace(/ /g, " ");
}

/** `US$ 2,30`: the "US" keeps it from being read as reais. */
export function formatUsd(micro: number, locale: string): string {
  // A cap under a cent is real; “US$ 0,00” would read as no cap at all.
  if (micro > 0 && micro < 10_000)
    return locale.startsWith("pt") ? "menos de US$ 0,01" : "less than US$ 0.01";
  const text = money("USD", locale).format(micro / 1_000_000);
  // pt-BR already says "US$"; English says "$", which would read as any dollar.
  const named = /US\$/.test(text) ? text : text.replace("$", "US$ ");
  return named
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatTokens(count: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(count);
}

export function formatCount(count: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(count);
}

/**
 * The singular or the plural wording for a count, for the English side of a sentence.
 *
 * WHY THIS EXISTS. A sentence like "1 agents" is not a missing translation: Portuguese gets its
 * plural from the catalogue (`_one`/`_other`), and English has no catalogue at all — the key IS the
 * English text, so i18next has no `_one` form to pick and interpolates the number into the plural
 * wording. `defaultValue` closes that: it supplies the English sentence for the branch `count`
 * chose, and the Portuguese catalogue, when it has the pair, still wins over it.
 *
 * It is deliberately not a general plural engine: a countable noun in these screens is one word
 * plus an "s", and anything irregular reads better spelled out at the call site.
 */
export function oneOrMany(count: number, one: string, other: string): string {
  return count === 1 ? one : other;
}

/** `2026-11-11` as `11/11`: a day in the month on screen needs no year. */ export function formatDay(
  day: string,
  locale: string,
): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, date ?? 1)));
}

/** The rate as reais per dollar: `5,42`. */
export function formatRate(brlPerUsdE4: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(brlPerUsdE4 / 10_000);
}
