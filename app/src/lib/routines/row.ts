import type { ProviderMark } from "@/components/brand/provider-icons";
import i18n from "@/i18n";
import { connectorMarkId } from "@/lib/connectors/marks";
import { markFor } from "@/lib/marks";
import type { RecentRun, RoutineCadence } from "./queries";

/** How many bars the strip draws; the server sends this many firings at most. */
export const STRIP_LENGTH = 12;

export type StripBar = {
  kind: "ok" | "failed" | "skipped" | "running" | "empty";
  startedAt: string | null;
};

/**
 * The strip, oldest on the left and the newest on the right, as the reference reads. A routine with
 * fewer firings than bars leaves the older places empty (grey), so a new routine and a quiet one
 * look different from one that failed. `waiting` (a run that stopped for the person) is not a
 * failure and not a success: it draws as the open one does.
 */
export function stripBars(recent: readonly RecentRun[]): StripBar[] {
  const newestFirst = recent.slice(0, STRIP_LENGTH);
  const bars: StripBar[] = newestFirst
    .map((run): StripBar => {
      const kind =
        run.status === "succeeded"
          ? "ok"
          : run.status === "failed"
            ? "failed"
            : run.status === "skipped"
              ? "skipped"
              : "running";
      return { kind, startedAt: run.startedAt };
    })
    .reverse();
  const empty: StripBar[] = Array.from(
    { length: STRIP_LENGTH - bars.length },
    () => ({ kind: "empty", startedAt: null }),
  );
  return [...empty, ...bars];
}

/**
 * "2 h 10 min", "3 d 9 h", "10 min 36 s": the time left to a moment, in the two largest units.
 * The units are the same words in Portuguese and English, so there is nothing to translate; the
 * sentence around it ("Next run in …") is the screen's.
 */
export function untilText(
  iso: string,
  now: number = Date.now(),
): string | null {
  const target = new Date(iso).getTime();
  if (!Number.isFinite(target)) return null;
  const seconds = Math.max(0, Math.round((target - now) / 1000));
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  if (hours > 0)
    return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  if (minutes > 0) {
    const rest = seconds % 60;
    return minutes < 10 && rest > 0
      ? `${minutes} min ${rest} s`
      : `${minutes} min`;
  }
  return `${seconds} s`;
}

/** "41 s", "2 min 5 s", "1 h 3 min": how long a run took. Null for one still open. */
export function durationText(
  startedAt: string,
  finishedAt: string | null,
): string | null {
  if (!finishedAt) return null;
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const rest = seconds % 60;
    return rest > 0 ? `${minutes} min ${rest} s` : `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min`;
}

/**
 * "ontem 09:00", "hoje 06:00", "sex., 16 de out., 16:00": a past moment as a person says it. Today
 * and yesterday by name; within the week, the weekday; otherwise the date. In the screen's language.
 */
export function whenText(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return iso;
  const locale = i18n.language || undefined;
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
  const midnight = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  if (days === 0 || days === 1) {
    const word = new Intl.RelativeTimeFormat(locale, {
      numeric: "auto",
    }).format(-days, "day");
    return `${word}, ${clock}`;
  }
  const date = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(at);
  return `${date}, ${clock}`;
}

/**
 * The panel's "today, 8:00" (#708 r7): the design writes a comma after the day and a clock with no
 * leading zero. Kept apart from `whenText`, whose other screens want "hoje 08:00".
 */
export function whenTextPanel(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return iso;
  const locale = i18n.language || undefined;
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
  const midnight = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  if (days === 0 || days === 1) {
    const word = new Intl.RelativeTimeFormat(locale, {
      numeric: "auto",
    }).format(-days, "day");
    return `${word}, ${clock}`;
  }
  const date = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(at);
  return `${date}, ${clock}`;
}

/** The provider mark for a model, or null where the set has none (the name is then the title only). */
export function modelProviderMark(
  provider: string | null | undefined,
): ProviderMark | null {
  const key = (provider ?? "").toLowerCase();
  if (key.startsWith("openai")) return "openai";
  if (key.startsWith("anthropic") || key.startsWith("claude"))
    return "anthropic";
  if (key.startsWith("google") || key.startsWith("gemini")) return "google";
  return null;
}

/**
 * The apps a Bot holds tools from, one id each, in the order the tools come. A tool from a built-in
 * capability (`@research/…`) is not an app and is skipped.
 */
export function appIdsOf(toolRefs: readonly string[]): string[] {
  const ids: string[] = [];
  for (const ref of toolRefs) {
    if (ref.startsWith("@")) continue;
    const id = connectorMarkId(ref.split("/")[0]);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * The marks the row draws: only apps with an official mark in the set (an app without one is left
 * out rather than drawn as a monogram), at most `max`.
 */
export function appMarksOf(
  toolRefs: readonly string[],
  max = 4,
): { id: string; name: string }[] {
  return appIdsOf(toolRefs)
    .filter((id) => markFor(id) !== null)
    .slice(0, max)
    .map((id) => ({ id, name: id }));
}

/** `HH:MM` split to the two selects' values. */
export function timeParts(time: string): { hour: string; minute: string } {
  const [hour = "09", minute = "00"] = time.split(":");
  return { hour, minute };
}

/** The five cron fields for what the control holds; the server checks the floor. */
export function cronOfCadence(cadence: RoutineCadence): string {
  const { hour, minute } = timeParts(cadence.time);
  const h = Number(hour);
  const m = Number(minute);
  switch (cadence.repeat) {
    case "hourly":
      return `${m} * * * *`;
    case "weekdays":
      return `${m} ${h} * * 1-5`;
    case "weekly":
      return `${m} ${h} * * ${cadence.weekday}`;
    default:
      return `${m} ${h} * * *`;
  }
}

/**
 * A model id as a person reads it: "claude-sonnet-5-5" is "Claude Sonnet 5.5", "gpt-6-astra" is
 * "GPT-6 Astra". Only the id's own words are touched; an id it does not recognise is shown as is.
 */
export function modelName(id: string): string {
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(id)) return id;
  const joined = id.replace(/(\d)-(\d)(?!\d*-\d)/g, "$1.$2");
  const gpt = /^gpt-(\d+(?:\.\d+)?)(?:-(.+))?$/i.exec(joined);
  if (gpt) {
    const rest = gpt[2]
      ? ` ${gpt[2]
          .split("-")
          .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
          .join(" ")}`
      : "";
    return `GPT-${gpt[1]}${rest}`;
  }
  return joined
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}
