import { CronExpressionParser } from "cron-parser";

/** Routines may run at most this often. A model can be talked into anything; the floor cannot. */
export const MINIMUM_INTERVAL_MS = 15 * 60 * 1000;

export class ScheduleRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleRefusedError";
  }
}

const UNREADABLE_MESSAGE = "That schedule could not be read.";
const UNKNOWN_TIMEZONE_MESSAGE = "That is not a timezone I know.";
const TOO_FREQUENT_MESSAGE = "Routines may run at most every 15 minutes.";

/**
 * cron-parser is lenient about field count on purpose (it also accepts a leading
 * seconds field or a trailing year field), so it will happily "parse" a four-field
 * or six-field string by filling in defaults. We want a hard five-field contract,
 * so that check happens here, before the string ever reaches the parser.
 */
function hasFiveFields(cron: string): boolean {
  return cron.trim().split(/\s+/).length === 5;
}

/**
 * Both memo caches below are keyed by caller-supplied strings, so an unbounded map is a slow leak a
 * hostile caller can drive on purpose: one invalid timezone per request grows it forever. Cleared
 * wholesale at the cap rather than evicted piecemeal — the population that matters (the handful of
 * zones and expressions real routines use) is re-learned in one pass and the code stays one line.
 */
const MAX_MEMOIZED_VERDICTS = 1000;

const timeZoneVerdicts = new Map<string, boolean>();

/**
 * The only reliable way to validate an IANA zone name in plain JS/TS: ask Intl to
 * build a formatter for it and see whether it throws. cron-parser (via luxon)
 * accepts an invalid zone silently at parse() time and only blows up later, with
 * a message ("unhandled timestamp: Invalid Date") that says nothing about
 * timezones — so we check this ourselves, up front, to give a sentence that means
 * something.
 *
 * Memoized because this sits on the sweep's hot path: `advanceNextRun` calls in here for every due
 * routine on every pass, and building an Intl.DateTimeFormat per call is the expensive way to keep
 * re-learning that "UTC" is a timezone.
 */
function isKnownTimeZone(timezone: string): boolean {
  const cached = timeZoneVerdicts.get(timezone);
  if (cached !== undefined) return cached;
  let known: boolean;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: timezone });
    known = true;
  } catch {
    known = false;
  }
  if (timeZoneVerdicts.size >= MAX_MEMOIZED_VERDICTS) timeZoneVerdicts.clear();
  timeZoneVerdicts.set(timezone, known);
  return known;
}

/**
 * Where the floor scan starts, fixed so acceptance is a property of the expression rather than of
 * the clock at the moment somebody asked. The failure this prevents: `45,55 8 * * *` asked about at
 * 08:50 sees 08:55 and then tomorrow's 08:45 as its next two occurrences — a 23h50m gap — so a check
 * that samples from "now" accepts at some times of day what it refuses at others, and the accepted
 * routine then wedges the moment the sweep tries to advance it past the ten-minute pair. A leap-year
 * start, so expressions pinned to 29 February are scanned on days they actually fire.
 */
const FLOOR_SCAN_START = new Date("2024-01-01T00:00:00Z");

/**
 * How many successive occurrences the floor scan walks.
 *
 * The intra-day pattern of a five-field cron is the same on every day it fires (minutes × hours),
 * so the first firing day already shows every within-day gap, and the densest day the floor allows
 * is 96 firings — 200 covers a full day of those plus the wrap into the next firing day, and for
 * sparse expressions the iterator simply walks forward until it has seen 200 real firings, however
 * far apart they are. Not exhaustive: a sub-floor gap that only exists under a DST compression more
 * than 200 occurrences from the scan start can still slip through, which is why the per-call pair
 * check below stays as the runtime backstop.
 */
const FLOOR_SCAN_OCCURRENCES = 200;

/** null means the expression cleared the floor; a string is the refusal to throw. */
const floorVerdicts = new Map<string, string | null>();

/**
 * Refuse any expression whose own cycle contains an adjacent pair under the floor, deterministically.
 *
 * Scanned from a fixed start rather than from `after`, because the caller's `after` moves with the
 * clock and a floor sampled near it is a floor that depends on when the question was asked. Parse
 * and iteration errors are swallowed here on purpose: an unreadable expression is the caller's
 * refusal to make (with the unreadable-schedule sentence), and an expression that runs out of
 * occurrences mid-scan has shown every gap it has. Memoized because this runs inside
 * `nextOccurrence`, which the sweep calls for every due routine on every pass.
 */
function refuseSubFloorCycle(cron: string, timezone: string): void {
  const key = `${timezone}\u0000${cron}`;
  const cached = floorVerdicts.get(key);
  if (cached !== undefined) {
    if (cached !== null) throw new ScheduleRefusedError(cached);
    return;
  }

  let verdict: string | null = null;
  try {
    const expression = CronExpressionParser.parse(cron, {
      tz: timezone,
      currentDate: FLOOR_SCAN_START,
    });
    let previous = expression.next().toDate().getTime();
    for (let index = 1; index < FLOOR_SCAN_OCCURRENCES; index += 1) {
      const current = expression.next().toDate().getTime();
      if (current - previous < MINIMUM_INTERVAL_MS) {
        verdict = TOO_FREQUENT_MESSAGE;
        break;
      }
      previous = current;
    }
  } catch {
    // Unreadable, or fewer occurrences than the scan wanted. Either way the gaps seen were fine,
    // and unreadability is refused by the parse in `nextOccurrence` with the sentence for it.
  }

  if (floorVerdicts.size >= MAX_MEMOIZED_VERDICTS) floorVerdicts.clear();
  floorVerdicts.set(key, verdict);
  if (verdict !== null) throw new ScheduleRefusedError(verdict);
}

/**
 * Parse, validate against the floor, and return the next occurrence after `after`.
 *
 * One function owns both acceptance and scheduling, so what was accepted is always schedulable. The
 * floor is enforced twice, on purpose: `refuseSubFloorCycle` scans the expression's own cycle from a
 * fixed start, so acceptance cannot depend on the time of the asking, and the pair check at the
 * bottom re-measures the gap actually ahead of `after`, catching the rare shapes the bounded scan
 * cannot see (a DST compression far from the scan window). A pair-check throw at sweep time is what
 * the sweep's unschedulable-routine switch-off exists for.
 */
const MAX_WEEK_SCAN = 20_000;
const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** The local calendar day of an instant in a zone, as a day number (no hours, so DST cannot shift it). */
function localDay(date: Date, timezone: string): number {
  let format = dayFormats.get(timezone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dayFormats.set(timezone, format);
  }
  const parts = format.formatToParts(date);
  const value = (type: string) =>
    Number(parts.find((item) => item.type === type)?.value);
  return Math.floor(
    Date.UTC(value("year"), value("month") - 1, value("day")) / 86_400_000,
  );
}

/** The Monday of the local week a day number belongs to. */
function weekStart(day: number): number {
  const weekday = new Date(day * 86_400_000).getUTCDay();
  return day - ((weekday + 6) % 7);
}

/** Whether a local occurrence belongs to an active week of the anchor's N-week cycle. */
function activeWeek(
  occurrence: Date,
  anchor: Date,
  everyNWeeks: number,
  timezone: string,
): boolean {
  const weeks = Math.round(
    (weekStart(localDay(occurrence, timezone)) -
      weekStart(localDay(anchor, timezone))) /
      7,
  );
  return ((weeks % everyNWeeks) + everyNWeeks) % everyNWeeks === 0;
}

export function nextOccurrence(
  cron: string,
  timezone: string,
  after: Date,
  everyNWeeks?: number | null,
  anchorAt?: Date | null,
): Date {
  if (!hasFiveFields(cron)) {
    throw new ScheduleRefusedError(UNREADABLE_MESSAGE);
  }
  if (!isKnownTimeZone(timezone)) {
    throw new ScheduleRefusedError(UNKNOWN_TIMEZONE_MESSAGE);
  }
  if ((everyNWeeks == null) !== (anchorAt == null)) {
    throw new ScheduleRefusedError(
      "A rotina a cada N semanas precisa da âncora.",
    );
  }
  if (
    everyNWeeks != null &&
    (!Number.isInteger(everyNWeeks) || everyNWeeks < 1 || everyNWeeks > 52)
  ) {
    throw new ScheduleRefusedError(
      "O intervalo em semanas deve ser de 1 a 52.",
    );
  }
  if (anchorAt != null && Number.isNaN(anchorAt.getTime())) {
    throw new ScheduleRefusedError("A âncora da rotina não é uma data válida.");
  }
  refuseSubFloorCycle(cron, timezone);

  let expression: ReturnType<typeof CronExpressionParser.parse>;
  let first: Date;
  let second: Date;
  try {
    expression = CronExpressionParser.parse(cron, {
      tz: timezone,
      currentDate: after,
    });
    // next() is strictly after currentDate, including when currentDate itself
    // lands exactly on an occurrence.
    first = expression.next().toDate();
    second = expression.next().toDate();
  } catch {
    throw new ScheduleRefusedError(UNREADABLE_MESSAGE);
  }

  if (second.getTime() - first.getTime() < MINIMUM_INTERVAL_MS) {
    throw new ScheduleRefusedError(TOO_FREQUENT_MESSAGE);
  }

  if (everyNWeeks == null || anchorAt == null) return first;
  /*
   * A fresh iterator: the one above already consumed `first` and `second` for the floor check, so
   * asking it for the next occurrence would skip the second candidate.
   */
  let scan: ReturnType<typeof CronExpressionParser.parse>;
  try {
    scan = CronExpressionParser.parse(cron, {
      tz: timezone,
      currentDate: after,
    });
  } catch {
    throw new ScheduleRefusedError(UNREADABLE_MESSAGE);
  }
  for (let index = 0; index < MAX_WEEK_SCAN; index += 1) {
    let candidate: Date;
    try {
      candidate = scan.next().toDate();
    } catch {
      throw new ScheduleRefusedError(UNREADABLE_MESSAGE);
    }
    if (candidate.getTime() < anchorAt.getTime()) continue;
    if (activeWeek(candidate, anchorAt, everyNWeeks, timezone))
      return candidate;
  }
  throw new ScheduleRefusedError(
    "A rotina não tem uma ocorrência dentro do ciclo de semanas.",
  );
}

export { describeCron } from "@openbot/shared/cron-words";

/**
 * The shape of a schedule the Routines page can edit in place: hourly, daily, weekdays or weekly,
 * with its time of day. Read here, on the server, so the page never parses a cron itself. A cycle
 * of N weeks, a day of the month, a list or a range other than Monday–Friday is `null`: the page
 * shows the expression and leaves it to a conversation with the Bot.
 */
export type Cadence = {
  repeat: "hourly" | "daily" | "weekdays" | "weekly";
  /** `HH:MM`, 24-hour. For hourly only the minute matters. */
  time: string;
  /** Sunday is 0, as cron counts. Meaningful for weekly only. */
  weekday: number;
};

export function cadenceOf(
  cron: string,
  everyNWeeks: number | null,
): Cadence | null {
  if (everyNWeeks !== null) return null;
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, day, month, weekday] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (!/^\d{1,2}$/.test(minute) || Number(minute) > 59) return null;
  if (day !== "*" || month !== "*") return null;
  const two = (value: string) => value.padStart(2, "0");
  if (hour === "*" && weekday === "*")
    return { repeat: "hourly", time: `00:${two(minute)}`, weekday: 1 };
  if (!/^\d{1,2}$/.test(hour) || Number(hour) > 23) return null;
  const time = `${two(hour)}:${two(minute)}`;
  if (weekday === "*") return { repeat: "daily", time, weekday: 1 };
  if (weekday === "1-5") return { repeat: "weekdays", time, weekday: 1 };
  if (/^[0-6]$/.test(weekday))
    return { repeat: "weekly", time, weekday: Number(weekday) };
  return null;
}

const ONE_SHOT_MIN_AHEAD_MS = 60_000;
const ONE_SHOT_MAX_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;
const LOCAL_ISO_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;

const wallClockFormats = new Map<string, Intl.DateTimeFormat>();

function wallClockParts(
  date: Date,
  timezone: string,
): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  let format = wallClockFormats.get(timezone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    if (wallClockFormats.size >= MAX_MEMOIZED_VERDICTS) {
      wallClockFormats.clear();
    }
    wallClockFormats.set(timezone, format);
  }
  const parts = format.formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value ?? "0");
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour") === 24 ? 0 : value("hour"),
    minute: value("minute"),
    second: value("second"),
  };
}

/**
 * Convert a wall-clock local date/time in `timezone` into a UTC `Date` using two-pass Intl offset
 * resolution so DST offsets are resolved accurately without external timezone libraries.
 */
function zonedWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timezone: string,
): Date {
  const targetMs = Date.UTC(year, month - 1, day, hour, minute, second);
  let utcMs = targetMs;
  for (let pass = 0; pass < 2; pass += 1) {
    const shown = wallClockParts(new Date(utcMs), timezone);
    const shownMs = Date.UTC(
      shown.year,
      shown.month - 1,
      shown.day,
      shown.hour,
      shown.minute,
      shown.second,
    );
    const diff = targetMs - shownMs;
    if (diff === 0) break;
    utcMs += diff;
  }
  return new Date(utcMs);
}

/**
 * Parse a one-shot follow-up local ISO datetime (`YYYY-MM-DDTHH:MM`, no offset) in the person's
 * IANA timezone, validating that it is at least 1 minute in the future and at most 365 days ahead.
 * Skips the 15-minute recurring routine floor.
 */
export function parseOneShotAt(
  at: string,
  timezone: string,
  now: Date = new Date(),
): { runAt: Date; cron: string } {
  if (!isKnownTimeZone(timezone)) {
    throw new ScheduleRefusedError(UNKNOWN_TIMEZONE_MESSAGE);
  }
  const trimmed = at.trim();
  const match = LOCAL_ISO_PATTERN.exec(trimmed);
  if (!match) {
    throw new ScheduleRefusedError(
      "Use a local date and time without an offset, like 2026-12-15T09:00.",
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new ScheduleRefusedError(UNREADABLE_MESSAGE);
  }
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    throw new ScheduleRefusedError(UNREADABLE_MESSAGE);
  }

  const runAt = zonedWallClockToUtc(
    year,
    month,
    day,
    hour,
    minute,
    second,
    timezone,
  );
  const deltaMs = runAt.getTime() - now.getTime();
  if (deltaMs < ONE_SHOT_MIN_AHEAD_MS) {
    throw new ScheduleRefusedError(
      "That date and time is in the past; pick a time at least 1 minute from now.",
    );
  }
  if (deltaMs > ONE_SHOT_MAX_AHEAD_MS) {
    throw new ScheduleRefusedError(
      "One-time follow-ups can be scheduled at most 365 days ahead.",
    );
  }
  return {
    runAt,
    cron: `${minute} ${hour} ${day} ${month} *`,
  };
}
