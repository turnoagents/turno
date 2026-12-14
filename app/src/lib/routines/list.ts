import i18n from "@/i18n";
import { scheduleText, suggestedRoutineName } from "./form";
import type { RoutineRecord } from "./queries";
import { untilText, whenText } from "./row";

/**
 * The routines list, as values rather than layout: which rows the bar shows, what each row's
 * situation says, and how many there are of each (the counts in the segment).
 *
 * All of it lives here so the list, the empty state and the panel read a routine the same way. The
 * server's `schedule` stays opaque display text: `scheduleText` translates the shapes it knows and
 * leaves anything else exactly as it came.
 */

/** How many firings the row's strip draws. The drawing in the design shows eight. */
export const ROUTINE_LIST_STRIP = 8;

export type RoutineStatusFilter = "all" | "active" | "paused" | "failed";

export const STATUS_FILTERS: RoutineStatusFilter[] = [
  "all",
  "active",
  "paused",
  "failed",
];

/** A routine's name: what the person called it, else the first sentence of what it does. */
export function routineName(routine: RoutineRecord): string {
  const named = routine.title?.trim();
  if (named) return named;
  const suggested = suggestedRoutineName(routine.instruction);
  return suggested || i18n.t("Routine");
}

/** True when a one-time follow-up has already fired and completed. */
export function isOneShotDone(routine: RoutineRecord): boolean {
  return Boolean(routine.firesOnce && !routine.enabled && !routine.nextRunAt);
}

function formatOnceDate(iso: string, timeZone: string): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return iso;
  const locale = i18n.resolvedLanguage ?? "en";
  const isPt = locale.toLowerCase().startsWith("pt");
  try {
    if (isPt) {
      const parts = new Intl.DateTimeFormat("pt-BR", {
        timeZone,
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(at);
      const get = (type: Intl.DateTimeFormatPartTypes) =>
        (parts.find((p) => p.type === type)?.value ?? "").replace(/\.$/, "");
      return `${get("weekday")}, ${get("day")} ${get("month")}, ${get("hour")}:${get("minute")}`;
    }
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).formatToParts(at);
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((p) => p.type === type)?.value ?? "";
    return `${get("weekday")}, ${get("month")} ${get("day")}, ${get("hour")}:${get("minute")} ${get("dayPeriod")}`;
  } catch {
    return nextRunText(iso);
  }
}

/** The line under the name: when it runs, which agent carries it out. */
export function routineScheduleLine(routine: RoutineRecord): string {
  if (routine.firesOnce) {
    const stamp = routine.nextRunAt ?? routine.lastRun?.at;
    if (stamp) {
      return i18n.t("Once · {{when}}", {
        when: formatOnceDate(stamp, routine.timezone),
      });
    }
    return i18n.t("Once");
  }
  return scheduleText(routine.schedule);
}

export function agentNameOf(
  bot: { name: string } | undefined,
  fallback = i18n.t("An agent"),
): string {
  return bot?.name ?? fallback;
}

export function isRoutineFailed(routine: RoutineRecord): boolean {
  return routine.lastRun?.status === "failed";
}

export type RoutineStatus = {
  /** What the situation says, already in the interface's language. */
  text: string;
  /** Which icon and tone the row draws. */
  kind: "done" | "paused" | "running" | "failed" | "skipped" | "next" | "due";
  /** A class for the text, from the app's own tokens. */
  tone: string;
};

/**
 * The situation on the row. A completed one-time follow-up says Done; a paused routine says so;
 * one in flight says it is running; a failure says when. Everything else is the next firing.
 */
export function routineStatus(
  routine: RoutineRecord,
  now = Date.now(),
): RoutineStatus {
  if (isOneShotDone(routine))
    return {
      text: i18n.t("Done", { context: "routine" }),
      kind: "done",
      tone: "text-muted-foreground",
    };
  if (!routine.enabled)
    return {
      text: i18n.t("Paused", { context: "routine" }),
      kind: "paused",
      tone: "text-muted-foreground",
    };
  if (routine.lastRun?.status === null)
    return {
      text: i18n.t("Running…"),
      kind: "running",
      tone: "text-(--text-brand)",
    };
  if (routine.lastRun?.status === "failed")
    return {
      text: i18n.t("Failed {{when}}", {
        when: routine.lastRun.at
          ? whenText(routine.lastRun.at)
          : i18n.t("recently"),
      }),
      kind: "failed",
      tone: "text-destructive",
    };
  if (routine.lastRun?.status === "skipped")
    return {
      text: i18n.t("Skipped {{when}}", {
        when: routine.lastRun.at
          ? whenText(routine.lastRun.at)
          : i18n.t("recently"),
      }),
      kind: "skipped",
      tone: "text-amber-600 dark:text-amber-500",
    };
  if (!routine.nextRunAt)
    return {
      text: i18n.t("Done", { context: "routine" }),
      kind: "done",
      tone: "text-muted-foreground",
    };
  const due = new Date(routine.nextRunAt).getTime() <= now;
  const until = due ? null : untilText(routine.nextRunAt, now);
  if (until === null)
    return {
      text: i18n.t("Due"),
      kind: "due",
      tone: "text-muted-foreground",
    };
  return {
    text: i18n.t("Next run in {{when}}", { when: until }),
    kind: "next",
    tone: "text-muted-foreground",
  };
}

/** "Mon, 7 Dec, 8:00": a future firing as the panel names it, in the interface's language. */
export function nextRunText(iso: string): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return iso;
  const locale = i18n.resolvedLanguage ?? "en";
  const parts = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  return parts
    .map((part) => {
      if (part.type === "weekday") return part.value.replace(/\.$/, "");
      if (part.type === "hour") return part.value.replace(/^0(?=\d)/, "");
      return part.value;
    })
    .join("");
}

/** The four numbers the segment carries. */
export function routineCounts(routines: readonly RoutineRecord[]): {
  all: number;
  active: number;
  paused: number;
  failed: number;
} {
  let active = 0;
  let failed = 0;
  for (const routine of routines) {
    if (routine.enabled) active += 1;
    if (isRoutineFailed(routine)) failed += 1;
  }
  return {
    all: routines.length,
    active,
    paused: routines.length - active,
    failed,
  };
}

export function matchesStatus(
  routine: RoutineRecord,
  status: RoutineStatusFilter,
): boolean {
  switch (status) {
    case "active":
      return routine.enabled;
    case "paused":
      return !routine.enabled;
    case "failed":
      return isRoutineFailed(routine);
    default:
      return true;
  }
}

/**
 * The rows the bar asks for: a text search over the name, the instruction, the agent's name and the
 * conversation, then the situation and the agent. Case and accents are ignored, as a search field is
 * expected to.
 */
export function filterRoutines(
  routines: readonly RoutineRecord[],
  {
    query = "",
    status = "all",
    agentId,
    botName,
  }: {
    query?: string;
    status?: RoutineStatusFilter;
    agentId?: string;
    /** The row's Bot name, which the search also reads. */
    botName?: (routine: RoutineRecord) => string | undefined;
  } = {},
): RoutineRecord[] {
  const needle = fold(query.trim());
  return routines.filter((routine) => {
    if (agentId !== undefined && routine.agentId !== agentId) return false;
    if (!matchesStatus(routine, status)) return false;
    if (!needle) return true;
    const haystack = fold(
      [
        routineName(routine),
        routine.instruction,
        routine.channel.title ?? "",
        botName?.(routine) ?? "",
      ].join(" "),
    );
    return haystack.includes(needle);
  });
}

/** Lowercase without accents, so "reuniao" finds "reunião". */
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export type RoutineGroupKind = "scheduled";

export type RoutineGroup = {
  kind: RoutineGroupKind;
  title: string;
  routines: RoutineRecord[];
};

/**
 * The list's groups. Every routine the server stores today is on a schedule, so there is one group;
 * trigger and manual routines, when the store grows them, join with a header of their own rather
 * than being guessed from the schedule text.
 */
export function groupRoutines(
  routines: readonly RoutineRecord[],
): RoutineGroup[] {
  if (routines.length === 0) return [];
  return [
    {
      kind: "scheduled",
      title: i18n.t("Scheduled"),
      routines: [...routines],
    },
  ];
}
