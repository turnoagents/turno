/**
 * The calendar's data, as `GET /api/calendar?from&to&timezone` answers it (#328, contract by Nexus).
 *
 * One item is one thing on the grid: the next firing of a routine, a firing that already happened,
 * or the deadline of a task. The server expands a routine's schedule into occurrences inside the
 * window; the browser never repeats the cron logic. `start`/`end` are ISO instants, `date` is the
 * date-only deadline of a task, and `timezone` is the window's, not a per-item wall clock.
 */

export type CalendarMode = "week" | "workweek" | "day" | "month";

export type CalendarItemKind = "routine" | "run" | "task";

/** The agent as the calendar draws it: a name, the seed of its face, and an optional picture. */
export type CalendarAgent = {
  id: string;
  name: string;
  avatarSeed: string;
  avatarImageUrl?: string | null;
};

/** What the popover needs about the routine behind a firing. */
export type CalendarRoutine = {
  id: string;
  title: string;
  /** Ready display text ("Every day at 09:00"); never parsed. */
  schedule: string;
  cron?: string | null;
  timezone?: string | null;
  enabled: boolean;
  everyNWeeks?: number | null;
  anchorAt?: string | null;
  channelId: string;
  channelName?: string | null;
  channelDeleted?: boolean;
  /** The routine's next firing, for the failed-run popover (#708 r7). */
  nextRunAt?: string | null;
};

export type CalendarRun = {
  id: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  scheduledFor?: string | null;
  summary?: string | null;
  /** What started it: the schedule, a person's Run now, or an event trigger. */
  source?: "schedule" | "run_now" | "trigger";
};

/** The routine's latest result, not necessarily the firing being drawn. */
export type CalendarLastRun = {
  status: string;
  finishedAt: string | null;
  summary?: string | null;
};

export type CalendarTask = {
  id: string | null;
  boardItemId: string;
  dueOn: string;
  status: string;
  channelId: string | null;
};

export type CalendarItem = {
  id: string;
  kind: CalendarItemKind;
  title: string;
  /** ISO instant. Null only on a task's all-day deadline. */
  start: string | null;
  end: string | null;
  allDay: boolean;
  /** `YYYY-MM-DD`, for a task's deadline. */
  date: string | null;
  agent: CalendarAgent;
  /** `scheduled` for a future routine; the run's or the task's state otherwise. */
  status: string;
  /** Routine/run: the routine is off. Task: null. */
  paused: boolean | null;
  estimatedMinutes: number | null;
  durationMinutes: number | null;
  /** A page for a run or a task; future routines have none. */
  href: string | null;
  routine: CalendarRoutine | null;
  run: CalendarRun | null;
  task: CalendarTask | null;
  lastRun: CalendarLastRun | null;
  /** One item stands for many occurrences of a very frequent routine. */
  summary: boolean;
  occurrenceCount: number | null;
  recurrence: { everyMinutes: number } | null;
};

export type CalendarPage = {
  items: CalendarItem[];
  /** True when the window passed 1,000 items and the response was cut. */
  truncated?: boolean;
  window: {
    from: string;
    to: string;
    timezone?: string | null;
  };
};
