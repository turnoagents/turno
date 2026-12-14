/*
 * A day in the field's own words. The browser's date picker draws itself in the browser's language,
 * not the app's (a pt-BR page showed 11/15/2026), so the card's date is a text field that says
 * 15/11/2026 in Portuguese and 2026-11-15 elsewhere, and reads back what it wrote.
 */
const pt = (language: string) => language.toLowerCase().startsWith("pt");

export function formatDay(day: string | null, language: string): string {
  if (!day) return "";
  const [year, month, date] = day.split("-");
  if (!year || !month || !date) return "";
  return pt(language) ? `${date}/${month}/${year}` : `${year}-${month}-${date}`;
}

/** `YYYY-MM-DD` from what was typed, or `undefined` when it is not a real day. Empty is `null`. */
export function parseDay(
  text: string,
  language: string,
): string | null | undefined {
  const clean = text.trim();
  if (clean === "") return null;
  const match = pt(language)
    ? /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(clean)
    : /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(clean);
  if (!match) return undefined;
  const [year, month, date] = pt(language)
    ? [match[3], match[2], match[1]]
    : [match[1], match[2], match[3]];
  const y = Number(year);
  const m = Number(month);
  const d = Number(date);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (
    probe.getUTCFullYear() !== y ||
    probe.getUTCMonth() !== m - 1 ||
    probe.getUTCDate() !== d
  )
    return undefined;
  return `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
