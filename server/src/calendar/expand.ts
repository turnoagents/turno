import { CronExpressionParser } from "cron-parser";
import { nextOccurrence } from "../routines/schedule";

/**
 * The Calendar's expansion of one routine inside one window (#328).
 *
 * A ROUTINE CAN BE MORE FREQUENT THAN A CALENDAR CAN DRAW. The month view of a five-minute routine
 * is 8,640 blocks; the screen would be unreadable and the response enormous. Past a small number of
 * occurrences in the window, the routine becomes ONE summary item — "every 5 min" — and the client
 * draws a single recurring mark. The exact count is kept when the scan can finish; a schedule dense
 * enough to hit the scan ceiling carries `null` instead of a made-up number.
 */

export const MAX_INDIVIDUAL_OCCURRENCES = 50;
const MAX_SCAN = 2_000;

export type RoutineForCalendar = {
  cron: string;
  timezone: string;
  everyNWeeks: number | null;
  anchorAt: Date | null;
  firesOnce?: boolean;
  nextRunAt?: Date | null;
  enabled?: boolean;
};

export type ExpandedRoutine = {
  occurrences: Date[];
  /** True when the routine was collapsed into one summary item. */
  summary: boolean;
  /** The constant spacing, in minutes, when the occurrences have one; else null. */
  everyMinutes: number | null;
  /** Exact count, or null when the scan ceiling stopped the count. */
  occurrenceCount: number | null;
};

function hasFiveFields(cron: string): boolean {
  return cron.trim().split(/\s+/).length === 5;
}

function knownZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

function spacingMinutes(occurrences: readonly Date[]): number | null {
  const [firstAt, secondAt] = occurrences;
  if (!firstAt || !secondAt) return null;
  const first = secondAt.getTime() - firstAt.getTime();
  if (first <= 0) return null;
  for (let index = 2; index < occurrences.length; index += 1) {
    const current = occurrences[index];
    const previous = occurrences[index - 1];
    if (!current || !previous) return null;
    const gap = current.getTime() - previous.getTime();
    if (gap !== first) return null;
  }
  return Math.max(1, Math.round(first / 60_000));
}

/**
 * Every occurrence after `after` and not after `to`, in the routine's own zone.
 *
 * The direct cron parse is deliberate: this is a READ, not the scheduler. A routine stored before
 * the fifteen-minute floor existed (or by a direct operator) still has to appear in the Calendar as
 * the "every 5 min" summary, so this path does not refuse a sub-floor expression the way
 * `nextOccurrence` does. The N-week cycle keeps using `nextOccurrence`, because that is the one
 * place the phase rule lives.
 */
export function expandRoutine(
  routine: RoutineForCalendar,
  after: Date,
  to: Date,
): ExpandedRoutine {
  if (to.getTime() < after.getTime()) {
    return {
      occurrences: [],
      summary: false,
      everyMinutes: null,
      occurrenceCount: 0,
    };
  }
  if (routine.firesOnce) {
    if (routine.enabled === false || !routine.nextRunAt) {
      return {
        occurrences: [],
        summary: false,
        everyMinutes: null,
        occurrenceCount: 0,
      };
    }
    const at = routine.nextRunAt.getTime();
    if (at >= after.getTime() && at <= to.getTime()) {
      return {
        occurrences: [routine.nextRunAt],
        summary: false,
        everyMinutes: null,
        occurrenceCount: 1,
      };
    }
    return {
      occurrences: [],
      summary: false,
      everyMinutes: null,
      occurrenceCount: 0,
    };
  }
  if (!hasFiveFields(routine.cron) || !knownZone(routine.timezone)) {
    return {
      occurrences: [],
      summary: false,
      everyMinutes: null,
      occurrenceCount: 0,
    };
  }

  const occurrences: Date[] = [];
  let stoppedByCeiling = false;
  if (routine.everyNWeeks == null) {
    let parser: ReturnType<typeof CronExpressionParser.parse>;
    try {
      parser = CronExpressionParser.parse(routine.cron, {
        tz: routine.timezone,
        currentDate: new Date(after.getTime() - 1),
      });
    } catch {
      return {
        occurrences: [],
        summary: false,
        everyMinutes: null,
        occurrenceCount: 0,
      };
    }
    for (let index = 0; index < MAX_SCAN; index += 1) {
      let next: Date;
      try {
        next = parser.next().toDate();
      } catch {
        break;
      }
      if (next.getTime() > to.getTime()) break;
      if (next.getTime() < after.getTime()) continue;
      occurrences.push(next);
    }
    stoppedByCeiling = occurrences.length >= MAX_SCAN;
  } else {
    let cursor = new Date(after.getTime() - 1);
    for (let index = 0; index < MAX_SCAN; index += 1) {
      let next: Date;
      try {
        next = nextOccurrence(
          routine.cron,
          routine.timezone,
          cursor,
          routine.everyNWeeks,
          routine.anchorAt,
        );
      } catch {
        break;
      }
      if (next.getTime() > to.getTime()) break;
      cursor = next;
      if (next.getTime() < after.getTime()) continue;
      occurrences.push(next);
    }
    stoppedByCeiling = occurrences.length >= MAX_SCAN;
  }

  const summary = occurrences.length > MAX_INDIVIDUAL_OCCURRENCES;
  const first = occurrences[0];
  return {
    occurrences: summary && first ? [first] : occurrences,
    summary,
    everyMinutes: summary ? spacingMinutes(occurrences) : null,
    occurrenceCount: summary && !stoppedByCeiling ? occurrences.length : null,
  };
}
