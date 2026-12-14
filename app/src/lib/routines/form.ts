import { z } from "zod";
import i18n from "@/i18n";

/**
 * How often a routine made on the Routines page runs.
 *
 * The common schedules other assistants offer in their own Scheduled screens: every day, every
 * weekday, one day a week, one day a month, every hour. Anything stranger ("every other Tuesday")
 * is a conversation with the Bot, which writes any five-field schedule through the same store.
 */
export const REPEATS = [
  "daily",
  "weekdays",
  "weekly",
  "weeks",
  "monthly",
  "hourly",
] as const;

export type Repeat = (typeof REPEATS)[number];

/** What each choice reads as in the picker. */
export const REPEAT_LABEL: Record<Repeat, string> = {
  daily: "Every day",
  weekdays: "Every weekday",
  weekly: "Every week",
  weeks: "Every N weeks",
  monthly: "Every month",
  hourly: "Every hour",
};

/** Sunday first, as cron counts them: the index is the day-of-week field. */
export const WEEKDAY_LABEL = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/**
 * The days of the month offered. Up to the 28th, so the routine runs in every month: a cron pinned
 * to the 31st skips the seven months that have no 31st, and says nothing about it.
 */
export const MONTH_DAYS = Array.from({ length: 28 }, (_, index) =>
  String(index + 1),
);

/** "A new conversation", in the Posts in picker. Not a channel id, so it cannot collide with one. */
export const NEW_CONVERSATION = "new";

/**
 * The agent's main conversation, in the Posts in picker: the one it already lives in with the
 * person. Also not a channel id. The create route reads an absent `channelId` as this one, so the
 * form sends nothing for it rather than making the conversation from the browser.
 */
export const MAIN_CONVERSATION = "main";

/**
 * The two halves of the time picker, in 24-hour words. The page draws these instead of the browser's
 * own `<input type="time">`, which follows the computer's clock and shows "09:00 AM" on a Mac set to
 * the United States even when the interface is Portuguese (BETA-UX-2 #16).
 *
 * Any minute of the hour is a valid schedule; the server's 15-minute floor is the interval between
 * two runs, not the minute a daily or hourly routine starts (#291). Five-minute steps are the
 * picker's compromise for a select; a routine saved on another minute (07, say) keeps that value.
 */
export const HOURS = Array.from({ length: 24 }, (_, hour) =>
  String(hour).padStart(2, "0"),
);
export const MINUTES = Array.from({ length: 12 }, (_, index) =>
  String(index * 5).padStart(2, "0"),
);

/**
 * The minutes the select offers: every five, plus the saved value when it is outside them.
 *
 * A routine can be saved on any minute (the API keeps the cron), and opening it with 07 must show
 * 07 — not quietly fall back to 00 and change the schedule when the form is submitted.
 */
export function minuteOptions(current?: string | null): string[] {
  const values = [...MINUTES];
  const saved = current?.trim();
  if (saved && /^\d{2}$/.test(saved) && !values.includes(saved)) {
    values.push(saved);
    values.sort();
  }
  return values;
}

/** "09" and "30" as "09:30", the one shape the form holds and the server reads. */
export function timeOfHourAndMinute(hour: string, minute: string): string {
  return `${hour}:${minute}`;
}

/**
 * A name for a routine nobody named, taken from what it does: the first sentence, cut at a word and
 * capitalised. The Routines page heads each card with a name (BETA-UX-2 #14), and a card whose title
 * was the schedule and whose line below repeated the request read as an unfinished row.
 */
export function suggestedRoutineName(instruction: string, max = 40): string {
  const line = instruction
    .trim()
    .split(/[\n.!?]/)[0]
    ?.replace(/\s+/g, " ")
    .trim();
  if (!line) return "";
  const cut =
    line.length <= max
      ? line
      : `${line.slice(0, max + 1).replace(/\s+\S*$/, "")}…`;
  return cut.charAt(0).toUpperCase() + cut.slice(1);
}

export const routineFormSchema = z
  .object({
    agentId: z.string().min(1, i18n.t("Choose an agent.")),
    instruction: z
      .string()
      .trim()
      .min(1, i18n.t("Say what the agent should do.")),
    title: z
      .string()
      .trim()
      .max(100, i18n.t("Keep the name under 100 characters.")),
    repeat: z.enum(REPEATS),
    /** `HH:MM`, 24-hour, as `<input type="time">` writes it. */
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, i18n.t("Choose a time.")),
    weekday: z.string().regex(/^[0-6]$/),
    monthDay: z.string().regex(/^([1-9]|1\d|2[0-8])$/),
    /** "Every N weeks": N, from 1 to 52. A string, as the number field holds it. Read only for `weeks`. */
    everyNWeeks: z.string(),
    /** "Every N weeks": the first day, `YYYY-MM-DD` in the person's own calendar. Read only for `weeks`. */
    startDate: z.string(),
    /** A channel id, or {@link NEW_CONVERSATION}. */
    channelId: z.string().min(1, i18n.t("Choose where it posts.")),
  })
  .superRefine((value, context) => {
    if (value.repeat !== "weeks") return;
    if (!validWeeks(value.everyNWeeks))
      context.addIssue({
        code: "custom",
        path: ["everyNWeeks"],
        message: i18n.t("Choose from 1 to 52 weeks."),
      });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value.startDate))
      context.addIssue({
        code: "custom",
        path: ["startDate"],
        message: i18n.t("Choose a start date."),
      });
  });

/** A whole number of weeks from 1 to 52, the range the server accepts. */
export function validWeeks(text: string): boolean {
  const count = Number(text);
  return /^\d+$/.test(text.trim()) && count >= 1 && count <= 52;
}

/** Today in the person's calendar, as the date field writes it. */
export function todayAsDate(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * The instant a start date means: midnight at the start of that day, in the person's own zone. The
 * server counts the cycle's weeks from the week this falls in, and an occurrence only counts when it
 * comes after it, so a routine started today still fires today at its time.
 */
export function anchorFrom(startDate: string): string {
  const [year, month, day] = startDate.split("-").map((part) => Number(part));
  return new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1).toISOString();
}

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

/** "17 de novembro" / "November 17", in the interface's language. */
function dayAndMonth(startDate: string): string {
  const [year, month, day] = startDate.split("-").map((part) => Number(part));
  const date = new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  return new Intl.DateTimeFormat(i18n.resolvedLanguage ?? "en", {
    day: "numeric",
    month: "long",
  }).format(date);
}

/** A day and month the server named in English ("November 6") in the interface's language. */
function namedDayAndMonth(month: string, day: string): string {
  const index = MONTH_NAMES.indexOf(month);
  if (index < 0) return `${day} ${month}`;
  return dayAndMonth(
    `2024-${String(index + 1).padStart(2, "0")}-${day.padStart(2, "0")}`,
  );
}

export type RoutineFormValues = z.infer<typeof routineFormSchema>;

/**
 * What opens the form already filled: an example in the empty state, or Duplicar on an existing
 * routine. Every field is optional; the form fills the rest with its own defaults.
 */
export type RoutineDraft = Partial<
  Pick<
    RoutineFormValues,
    | "agentId"
    | "instruction"
    | "title"
    | "repeat"
    | "time"
    | "weekday"
    | "startDate"
    | "channelId"
  >
>;

type Schedule = Pick<
  RoutineFormValues,
  "repeat" | "time" | "weekday" | "monthDay"
> &
  Partial<Pick<RoutineFormValues, "everyNWeeks" | "startDate">>;

function hourAndMinute(time: string): [number, number] {
  const [hour, minute] = time.split(":").map((part) => Number(part));
  return [hour ?? 9, minute ?? 0];
}

/**
 * The five cron fields for a schedule picked on the page.
 *
 * Built from the picker's own choices and never parsed back: the list reads the schedule in words
 * from the server, which describes every routine the same way whoever made it.
 */
export function cronFrom(schedule: Schedule): string {
  const [hour, minute] = hourAndMinute(schedule.time);
  switch (schedule.repeat) {
    case "hourly":
      return "0 * * * *";
    case "weekdays":
      return `${minute} ${hour} * * 1-5`;
    case "weekly":
    case "weeks":
      return `${minute} ${hour} * * ${schedule.weekday}`;
    case "monthly":
      return `${minute} ${hour} ${schedule.monthDay} * *`;
    default:
      return `${minute} ${hour} * * *`;
  }
}

/** "9:00 AM", on the person's own clock. */
export function clockTime(time: string): string {
  const [hour, minute] = hourAndMinute(time);
  if (i18n.resolvedLanguage === "pt-BR")
    return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  const period = hour < 12 ? "AM" : "PM";
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}:${String(minute).padStart(2, "0")} ${period}`;
}

function ordinal(day: number): string {
  const teen = day % 100 >= 11 && day % 100 <= 13;
  const suffix = teen
    ? "th"
    : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[day % 10] ??
      "th");
  return `${day}${suffix}`;
}

/**
 * The picked schedule as a sentence, shown under the picker so the person reads back what they
 * chose: "Every weekday at 9:00 AM".
 */
export function scheduleSentence(schedule: Schedule): string {
  const at = clockTime(schedule.time);
  switch (schedule.repeat) {
    case "hourly":
      return i18n.t("Every hour, on the hour", {
        defaultValue: "Every hour, on the hour",
      });
    case "weekdays":
      return i18n.t("Every weekday at {{time}}", {
        time: at,
        defaultValue: `Every weekday at ${at}`,
      });
    case "weekly": {
      const idx = Number(schedule.weekday);
      const day = WEEKDAY_LABEL[idx] ?? "Monday";
      const masc = idx === 0 || idx === 6;
      return i18n.t("Every {{day}} at {{time}}", {
        context: masc ? "masc" : "fem",
        day: i18n.t(day, { defaultValue: day }),
        time: at,
        defaultValue: `Every ${day} at ${at}`,
      });
    }
    case "weeks": {
      const day = WEEKDAY_LABEL[Number(schedule.weekday)] ?? "Monday";
      const weeks = Number(schedule.everyNWeeks ?? "2");
      const from = schedule.startDate ? dayAndMonth(schedule.startDate) : "";
      const named = i18n.t(day, { defaultValue: day });
      if (weeks === 1)
        return i18n.t("Every week, {{day}} at {{time}}, starting {{date}}", {
          day: named,
          time: at,
          date: from,
          defaultValue: `Every week, ${named} at ${at}, starting ${from}`,
        });
      return i18n.t(
        "Every {{count}} weeks, {{day}} at {{time}}, starting {{date}}",
        {
          count: weeks,
          day: named,
          time: at,
          date: from,
          defaultValue: `Every ${weeks} weeks, ${named} at ${at}, starting ${from}`,
        },
      );
    }
    case "monthly":
      return i18n.t("On the {{day}} of every month at {{time}}", {
        day: ordinal(Number(schedule.monthDay)),
        time: at,
        defaultValue: `On the ${ordinal(Number(schedule.monthDay))} of every month at ${at}`,
      });
    default:
      return i18n.t("Every day at {{time}}", {
        time: at,
        defaultValue: `Every day at ${at}`,
      });
  }
}

/** The person's own time zone, as their browser says it. UTC when it says nothing. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** "Dias úteis às 09:00" as it reads in the middle of a sentence. */
export function lowerFirst(text: string): string {
  // English writes a day's name with a capital wherever it falls.
  if (/^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day/.test(text)) return text;
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/**
 * The server describes a schedule in English ("Weekdays at 09:00"). This says the same thing in the
 * person's language, and leaves anything it does not recognise as the server wrote it.
 */
export function scheduleText(raw: string): string {
  const say = (key: string, values: Record<string, string>) =>
    i18n.t(key, { defaultValue: raw, ...values });
  const fixedDate =
    /^Every (\d+) minutes on ([A-Z][a-z]+) (\d{1,2}), (\d{2}):00–(\d{2}):00$/.exec(
      raw,
    );
  if (fixedDate)
    return say("Every {{count}} minutes on {{date}}, {{from}}h–{{to}}h", {
      count: fixedDate[1] as string,
      date: namedDayAndMonth(fixedDate[2] as string, fixedDate[3] as string),
      from: String(Number(fixedDate[4])),
      to: String(Number(fixedDate[5])),
    });
  let m = /^Every day at (.+)$/.exec(raw);
  if (m) return say("Every day at {{time}}", { time: m[1] as string });
  m = /^Weekdays at (.+)$/.exec(raw);
  if (m) return say("Weekdays at {{time}}", { time: m[1] as string });
  m = /^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)days at (.+)$/.exec(raw);
  if (m) return say(`${m[1]}days at {{time}}`, { time: m[2] as string });
  m = /^On the (\d{1,2})(st|nd|rd|th) of the month at (.+)$/.exec(raw);
  if (m)
    return say("On the {{day}}{{suffix}} of the month at {{time}}", {
      day: m[1] as string,
      suffix: m[2] as string,
      time: m[3] as string,
    });
  m = /^Every (\d+) weeks, (.+)$/.exec(raw);
  if (m)
    return say("Every {{count}} weeks, {{when}}", {
      count: m[1] as string,
      when: lowerFirst(
        scheduleText(
          (m[2] as string).charAt(0).toUpperCase() + (m[2] as string).slice(1),
        ),
      ),
    });
  m = /^Every (\d+) minutes on weekdays, (\d{2}):00–(\d{2}):00$/.exec(raw);
  if (m)
    return say("Every {{count}} minutes on weekdays, {{from}}h–{{to}}h", {
      count: m[1] as string,
      from: String(Number(m[2])),
      to: String(Number(m[3])),
    });
  m = /^Every (\d+) minutes$/.exec(raw);
  if (m) return say("Every {{count}} minutes", { count: m[1] as string });
  if (raw === "Every hour") return say("Every hour", {});
  m = /^Every hour at (\d+) past$/.exec(raw);
  if (m)
    return say("Every hour at {{minute}} past", { minute: m[1] as string });
  /* Fallback for 5-field cron expressions if a caller passes raw cron instead of server words. */
  const cron = /^(\d{1,2}) (\d{1,2}) \* \* ([\d,-]+|\*)$/.exec(raw.trim());
  if (cron) {
    const time = `${String(Number(cron[2])).padStart(2, "0")}:${String(Number(cron[1])).padStart(2, "0")}`;
    const dow = cron[3];
    if (dow === "*") return say("Every day at {{time}}", { time });
    if (dow === "1-5") return say("Weekdays at {{time}}", { time });
    const dowIdx = Number(dow);
    if (!Number.isNaN(dowIdx) && WEEKDAY_LABEL[dowIdx]) {
      const day = WEEKDAY_LABEL[dowIdx];
      return say("Every {{day}} at {{time}}", {
        context: dowIdx === 0 || dowIdx === 6 ? "masc" : "fem",
        day: i18n.t(day, { defaultValue: day }),
        time,
      } as Record<string, string>);
    }
  }
  return raw;
}
