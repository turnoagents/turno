/**
 * A routine's schedule in words: "Weekdays at 09:00", "Every day at 18:30", or the raw expression.
 *
 * Shared so the server (activity, routine store) and the app (an approval card that would create a
 * routine) say the same thing about the same cron. Pure string work, no cron library.
 */

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}

function ordinal(day: number): string {
  const remainder100 = day % 100;
  if (remainder100 >= 11 && remainder100 <= 13) {
    return `${day}th`;
  }
  switch (day % 10) {
    case 1:
      return `${day}st`;
    case 2:
      return `${day}nd`;
    case 3:
      return `${day}rd`;
    default:
      return `${day}th`;
  }
}

/** Joins names the way a person would say them: "A", "A and B", "A, B and C". */
function joinWords(words: string[]): string {
  if (words.length === 1) return words[0];
  const last = words[words.length - 1];
  const rest = words.slice(0, -1);
  return `${rest.join(", ")} and ${last}`;
}

/**
 * The days a plain day-of-week field names, or null when it is not one.
 *
 * SUNDAY IS 0 AND IT IS ALSO 7. Both are ordinary crontab, `cron-parser` fires on Sunday for either,
 * and `nextOccurrence` above accepts both — so a routine written `0 9 * * 7` is scheduled, fires on
 * Sunday, and was then described to its owner and back to the model as `0 9 * * 7`, because only the
 * 0 spelling was recognised here. That is not the raw-expression fallback doing its job on a shape
 * this cannot render; it is one of this function's own shapes arriving under the other of the two
 * names its own scheduler takes.
 *
 * De-duplicated, because 7 and 0 are one day and `0,7` would otherwise render as "Sundays and
 * Sundays", which is worse than the raw expression it replaced. Order is left as written, like the
 * weekday list always has been.
 */
function weekdays(field: string): number[] | null {
  if (!/^[0-7](,[0-7])*$/.test(field)) return null;
  return [
    ...new Set(field.split(",").map((digit) => Number.parseInt(digit, 10) % 7)),
  ];
}

function parsePlainInt(field: string, min: number, max: number): number | null {
  if (!/^\d{1,2}$/.test(field)) return null;
  const value = Number.parseInt(field, 10);
  if (value < min || value > max) return null;
  return value;
}

/**
 * "Weekdays at 09:00", "Every day at 18:30", or the raw expression when it is stranger than
 * words.
 *
 * This string gets read by a model mid-conversation and rendered on a page. A formatter that
 * throws on a weird expression would take a page down over a schedule nobody could read anyway,
 * so unrecognized shapes fall back to the raw expression rather than raising anything, and the
 * whole body is wrapped in a belt-and-suspenders try/catch to guarantee it.
 */
export function describeCron(cron: string): string {
  try {
    const fields = cron.trim().split(/\s+/);
    if (fields.length !== 5) return cron;

    const [
      minuteField,
      hourField,
      dayOfMonthField,
      monthField,
      dayOfWeekField,
    ] = fields;

    const wideOpen =
      dayOfMonthField === "*" && monthField === "*" && dayOfWeekField === "*";

    // "*/5 9-15 6 11 *": a minute step through a range of hours on one fixed date, as a demo
    // reminder does. "Every 5 minutes on November 6, 09:00–15:00" is the shape the app translates.
    if (dayOfWeekField === "*") {
      const stepMatch = /^\*\/(\d{1,2})$/.exec(minuteField);
      const hours = /^(\d{1,2})-(\d{1,2})$/.exec(hourField);
      const day = parsePlainInt(dayOfMonthField, 1, 31);
      const month = parsePlainInt(monthField, 1, 12);
      if (stepMatch && hours && day !== null && month !== null) {
        const step = Number.parseInt(stepMatch[1] as string, 10);
        const from = Number.parseInt(hours[1] as string, 10);
        const to = Number.parseInt(hours[2] as string, 10);
        // A date that does not exist (31 February) is stranger than words: leave it raw rather
        // than name a day the scheduler can never fire on.
        const date = new Date(Date.UTC(2024, month - 1, day));
        const realDate =
          date.getUTCDate() === day && date.getUTCMonth() === month - 1;
        if (
          realDate &&
          Number.isInteger(step) &&
          step > 1 &&
          60 % step === 0 &&
          from >= 0 &&
          to <= 23 &&
          from <= to
        ) {
          return `Every ${step} minutes on ${MONTH_NAMES[month - 1]} ${day}, ${pad2(from)}:00–${pad2(to)}:00`;
        }
      }
    }

    // "*/20 * * * *": a step under the floor's shape but at or above the floor itself, e.g. */15
    // and up. Only when hour/day/month/weekday are all "*" — a step on any other field is stranger
    // than this narrow rendering is meant to cover.
    if (wideOpen && hourField === "*") {
      const stepMatch = /^\*\/(\d{1,2})$/.exec(minuteField);
      if (stepMatch) {
        const step = Number.parseInt(stepMatch[1] as string, 10);
        // A minute step restarts every hour rather than counting continuously from the first
        // firing, so it only actually recurs every N minutes when N divides the hour evenly
        // (e.g. */20 fires at :00, :20, :40 — a steady 20-minute gap). A step like */40 fires at
        // :00 and :40 and then wraps, a 20-minute gap the second time round, so "Every 40 minutes"
        // would be false. `step > 1` also rules out */1, which is reachable here even though the
        // create-time floor refuses it, and would otherwise render the ungrammatical "Every 1
        // minutes". Anything that fails this falls back to the raw expression.
        if (Number.isInteger(step) && step > 1 && 60 % step === 0) {
          return `Every ${step} minutes`;
        }
      }
    }

    // "*/5 9-16 * * 1-5": a minute step through a range of hours on weekdays, as the QA routine
    // F2 does. "Every 5 minutes on weekdays, 09:00–16:00" is the shape the app translates.
    if (
      dayOfMonthField === "*" &&
      monthField === "*" &&
      dayOfWeekField === "1-5"
    ) {
      const stepMatch = /^\*\/(\d{1,2})$/.exec(minuteField);
      const hours = /^(\d{1,2})-(\d{1,2})$/.exec(hourField);
      if (stepMatch && hours) {
        const step = Number.parseInt(stepMatch[1] as string, 10);
        const from = Number.parseInt(hours[1] as string, 10);
        const to = Number.parseInt(hours[2] as string, 10);
        if (
          Number.isInteger(step) &&
          step > 1 &&
          60 % step === 0 &&
          from >= 0 &&
          to <= 23 &&
          from <= to
        ) {
          return `Every ${step} minutes on weekdays, ${pad2(from)}:00–${pad2(to)}:00`;
        }
      }
    }

    const minute = parsePlainInt(minuteField, 0, 59);
    const hour = parsePlainInt(hourField, 0, 23);

    // "0,30 9 * * *": a handful of plain minutes within one hour, every day. Only when the hour is
    // a single plain value and day/month/weekday are all "*" — anything with its own weekday or
    // day-of-month shape stays out of this narrow rendering.
    if (wideOpen && hour !== null && /^\d{1,2}(,\d{1,2})+$/.test(minuteField)) {
      const minutes = minuteField
        .split(",")
        .map((part) => parsePlainInt(part, 0, 59));
      if (minutes.every((value): value is number => value !== null)) {
        // De-duplicated like `weekdays`: cron fires once for `0,0`, so it must not read as
        // "09:00 and 09:00".
        const times = [...new Set(minutes)]
          .sort((a, b) => a - b)
          .map((value) => `${pad2(hour)}:${pad2(value)}`);
        return `Every day at ${joinWords(times)}`;
      }
    }

    // "0 * * * *": once an hour, at one plain minute. The Routines page offers it as Every hour.
    if (wideOpen && hourField === "*" && minute !== null) {
      return minute === 0 ? "Every hour" : `Every hour at ${pad2(minute)} past`;
    }

    if (minute === null || hour === null) return cron;

    const time = `${pad2(hour)}:${pad2(minute)}`;

    if (dayOfMonthField === "*" && monthField === "*") {
      if (dayOfWeekField === "*") {
        return `Every day at ${time}`;
      }
      if (dayOfWeekField === "1-5") {
        return `Weekdays at ${time}`;
      }
      const days = weekdays(dayOfWeekField);
      if (days?.length === 1) {
        return `${WEEKDAY_NAMES[days[0] as number]}s at ${time}`;
      }
      if (days && days.length > 1) {
        const names = days.map((day) => `${WEEKDAY_NAMES[day]}s`);
        return `${joinWords(names)} at ${time}`;
      }
    }

    if (monthField === "*" && dayOfWeekField === "*") {
      const day = parsePlainInt(dayOfMonthField, 1, 31);
      if (day !== null) {
        return `On the ${ordinal(day)} of the month at ${time}`;
      }
    }

    return cron;
  } catch {
    return cron;
  }
}
