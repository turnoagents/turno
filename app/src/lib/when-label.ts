import i18n from "@/i18n";
import { relativeTime } from "@/lib/relative-time";

/** "há 2 min", "hoje 10:14", "ontem 18:40", "seg 08:00", "4 de dez.": how a page says when. */
export function whenLabel(iso: string, language: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const now = new Date();
  if (Math.abs(now.getTime() - at.getTime()) < 60_000)
    return i18n.t("just now");
  if (Math.abs(now.getTime() - at.getTime()) < 3_600_000)
    return relativeTime(iso);
  const clock = at.toLocaleTimeString(language, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const midnight = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  if (days === 0) return `${i18n.t("today")} ${clock}`;
  if (days === 1) return `${i18n.t("yesterday")} ${clock}`;
  if (days > 1 && days < 7)
    return `${at.toLocaleDateString(language, { weekday: "short" }).replace(".", "")} ${clock}`;
  return at.toLocaleDateString(language, {
    day: "numeric",
    month: "short",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** The right end of a list's row: "agora", "há 2 min", "hoje 08:00", "ontem", "seg", "4 de dez.". */
export function shortWhen(
  iso: string | null | undefined,
  language: string,
): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const label = whenLabel(iso, language);
  const clock = label.match(/^(.*) \d{1,2}:\d{2}.*$/);
  return clock && clock[1] !== i18n.t("today") ? clock[1] : label;
}
