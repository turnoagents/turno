import type { CalendarItem, CalendarMode } from "./types";

/**
 * The calendar's own date arithmetic, in the person's local zone.
 *
 * No date library: the page needs a Monday-first week, a month grid and the minutes of a day, and
 * those are four small functions. Instants from the server are parsed once and read in the zone the
 * browser is in; a task's `date` is date-only and is never turned into an instant.
 */

export const DAY_MS = 86_400_000;

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Monday is day one; Sunday is the seventh, as the reference draws it. */
export function startOfWeek(date: Date): Date {
  const day = startOfDay(date);
  const weekday = (day.getDay() + 6) % 7;
  return addDays(day, -weekday);
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function endOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0);
}

export function endOfDay(date: Date): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    23,
    59,
    59,
    999,
  );
}

/** `YYYY-MM-DD` in the browser's own zone, the key both the grid and the server's `date` use. */
export function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function keyOfItem(item: CalendarItem): string | null {
  // A task's deadline is date-only: parsing it as an instant would move it a day west of UTC.
  if (item.kind === "task" && item.date) return item.date.slice(0, 10);
  if (item.task?.dueOn) return item.task.dueOn.slice(0, 10);
  if (item.start) return dayKey(new Date(item.start));
  return null;
}

export function minutesOfDay(iso: string): number {
  const at = new Date(iso);
  return at.getHours() * 60 + at.getMinutes();
}

/** A timed block's length: the server's own duration first, then the estimate, then a default. */
export function durationOf(item: CalendarItem): number {
  const given = item.durationMinutes ?? item.estimatedMinutes;
  if (typeof given === "number" && given > 0) return Math.max(15, given);
  if (item.kind === "task") return 30;
  return 45;
}

/** A block shorter than this is a label, not a rectangle (#569). */
export const MIN_BLOCK_MINUTES = 15;

/**
 * The minutes [start, end) of a timed item, clamped to one day, and whether it is a compact label.
 *
 * A run with no known end, or one that took less than the minimum, has no useful rectangle: drawing
 * the default/24h block promised a duration the run never had. Those are `compact` and the grid
 * draws a label at the start. A block that crosses midnight is cut at the end of the day; a run
 * spanning a whole day is compact too, because a full-day rectangle is never a run.
 */
export function spanOf(
  item: CalendarItem,
): { start: number; end: number; compact: boolean } | null {
  if (item.allDay) return null;
  if (!item.start) return null;
  const start = minutesOfDay(item.start);
  const label = () => ({
    start,
    end: Math.min(24 * 60, start + MIN_BLOCK_MINUTES),
    compact: true,
  });
  if (!item.end) {
    // A run without a finish has no length; a task or a scheduled routine may have an estimate.
    if (item.kind === "run") return label();
    return {
      start,
      end: Math.min(24 * 60, start + durationOf(item)),
      compact: false,
    };
  }
  const from = new Date(item.start).getTime();
  const to = new Date(item.end).getTime();
  if (!Number.isFinite(from) || !Number.isFinite(to)) return label();
  const minutes = (to - from) / 60_000;
  if (minutes < MIN_BLOCK_MINUTES || minutes >= 24 * 60) return label();
  const end = minutesOfDay(item.end);
  return {
    start,
    end: Math.min(24 * 60, end <= start ? 24 * 60 : end),
    compact: false,
  };
}

export type Range = {
  from: string;
  to: string;
  days: Date[];
};

/** The visible days and the exact window the server should answer for. */
export function rangeFor(mode: CalendarMode, anchor: Date): Range {
  let days: Date[];
  if (mode === "day") {
    days = [startOfDay(anchor)];
  } else if (mode === "week") {
    const first = startOfWeek(anchor);
    days = Array.from({ length: 7 }, (_, i) => addDays(first, i));
  } else if (mode === "workweek") {
    const first = startOfWeek(anchor);
    days = Array.from({ length: 5 }, (_, i) => addDays(first, i));
  } else {
    /*
     * The month grid is Monday-first and always six rows, so a month that starts on Sunday still
     * has a stable height. The window covers the days the grid shows, including the neighbours.
     */
    const firstOfMonth = startOfMonth(anchor);
    const gridStart = startOfWeek(firstOfMonth);
    days = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  }
  return {
    from: startOfDay(days[0]).toISOString(),
    to: endOfDay(days[days.length - 1]).toISOString(),
    days,
  };
}

/** The same weekday one period forward or back. A month keeps its first day as the anchor. */
export function shiftAnchor(
  mode: CalendarMode,
  anchor: Date,
  direction: -1 | 1,
): Date {
  if (mode === "month") {
    return new Date(anchor.getFullYear(), anchor.getMonth() + direction, 1);
  }
  return addDays(anchor, (mode === "day" ? 1 : 7) * direction);
}

export function isSameDay(a: Date, b: Date): boolean {
  return dayKey(a) === dayKey(b);
}

export function isToday(date: Date): boolean {
  return isSameDay(date, new Date());
}

export function weekdayShort(date: Date, locale: string): string {
  const formatted = new Intl.DateTimeFormat(locale, {
    weekday: "short",
  }).format(date);
  return formatted.replace(/\.$/, "");
}

export function monthShort(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: "short" }).format(date);
}

export function dayNumber(date: Date): number {
  return date.getDate();
}

/**
 * "8:00", "18:00": the calendar's clock, 24 hours in every language as the Routines screens and the
 * drawing have it. `h23` writes "08" in English, so the leading zero goes.
 */
export function clockText(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    hourCycle: "h23",
    minute: "2-digit",
  })
    .format(date)
    .replace(/^0(?=\d)/, "");
}

export function formatTime(iso: string, locale: string): string {
  return clockText(new Date(iso), locale);
}

export function formatTimeRange(
  start: string,
  end: string | null | undefined,
  locale: string,
): string {
  return end
    ? `${formatTime(start, locale)}–${formatTime(end, locale)}`
    : formatTime(start, locale);
}

/** "9 – 15 de nov." for a week, "novembro de 2026" for a month, the full day for a day. */
export function rangeLabel(
  mode: CalendarMode,
  days: Date[],
  locale: string,
): string {
  const first = days[0];
  const last = days[days.length - 1];
  if (mode === "month") {
    // The grid starts in the previous month when the 1st is mid-week; name the month it shows.
    const inMonth = days[Math.floor(days.length / 2)] ?? first;
    return new Intl.DateTimeFormat(locale, {
      month: "long",
      year: "numeric",
    }).format(inMonth);
  }
  if (mode === "day") {
    return new Intl.DateTimeFormat(locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
    }).format(first);
  }
  const dayAndMonth = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
  });
  if (first.getMonth() === last.getMonth()) {
    const month = new Intl.DateTimeFormat(locale, { month: "short" }).format(
      first,
    );
    return locale.startsWith("pt")
      ? `${first.getDate()} – ${last.getDate()} de ${month}`
      : `${month} ${first.getDate()} – ${last.getDate()}`;
  }
  return `${dayAndMonth.format(first)} – ${dayAndMonth.format(last)}`;
}
