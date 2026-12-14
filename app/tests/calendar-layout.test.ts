import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import i18n from "@/i18n";
import {
  addDays,
  dayKey,
  rangeFor,
  shiftAnchor,
  spanOf,
  startOfDay,
  startOfWeek,
} from "@/lib/calendar/date";
import { packDay } from "@/lib/calendar/layout";
import type { CalendarItem } from "@/lib/calendar/types";
import { routineFailureSummary } from "@/lib/routines/failure-text";
import { settleReactWork } from "./settle-react-work";

/*
 * The calendar's arithmetic and the lane packing, without a screen: a Monday-first week, a month
 * grid that always has six rows, and overlapping blocks that share their column without covering
 * each other.
 */

beforeAll(() => GlobalRegistrator.register());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute).toISOString();

function item(overrides: Partial<CalendarItem>): CalendarItem {
  return {
    id: "item-1",
    kind: "routine",
    title: "Morning routine",
    start: at(16, 9),
    end: at(16, 9, 30),
    allDay: false,
    date: null,
    agent: {
      id: "agent-1",
      name: "Rumo",
      avatarSeed: "turno2:circle:calm:none:teal",
      avatarImageUrl: null,
    },
    status: "scheduled",
    paused: false,
    estimatedMinutes: 30,
    durationMinutes: null,
    href: null,
    routine: null,
    run: null,
    task: null,
    lastRun: null,
    summary: false,
    occurrenceCount: 1,
    recurrence: null,
    ...overrides,
  };
}

test("a week runs Monday to Sunday around the anchor", () => {
  const anchor = new Date(2026, 10, 18, 15, 30);
  const week = rangeFor("week", anchor);
  expect(week.days.map(dayKey)).toEqual([
    "2026-11-16",
    "2026-11-17",
    "2026-11-18",
    "2026-11-19",
    "2026-11-20",
    "2026-11-21",
    "2026-11-22",
  ]);
  expect(new Date(week.from).getHours()).toBe(0);
  expect(new Date(week.to).getHours()).toBe(23);
  expect(new Date(week.to).getMinutes()).toBe(59);
  // Sunday belongs to the week that started six days before it.
  expect(dayKey(startOfWeek(new Date(2026, 10, 22)))).toBe("2026-11-16");
});

test("the work week is five days and the month grid is six rows", () => {
  const workweek = rangeFor("workweek", new Date(2026, 10, 18));
  expect(workweek.days.map(dayKey)).toEqual([
    "2026-11-16",
    "2026-11-17",
    "2026-11-18",
    "2026-11-19",
    "2026-11-20",
  ]);
  const month = rangeFor("month", new Date(2026, 10, 18));
  expect(month.days).toHaveLength(42);
  expect(dayKey(month.days[0])).toBe("2026-10-26");
  expect(dayKey(month.days[41])).toBe("2026-12-06");
  expect(dayKey(startOfDay(new Date(2026, 10, 18, 23, 59)))).toBe("2026-11-18");
  expect(dayKey(addDays(new Date(2026, 10, 30), 2))).toBe("2026-12-02");
});

test("the arrows move one day, one week or one month with the mode", () => {
  const anchor = new Date(2026, 10, 18);
  expect(dayKey(shiftAnchor("day", anchor, 1))).toBe("2026-11-19");
  expect(dayKey(shiftAnchor("week", anchor, -1))).toBe("2026-11-11");
  expect(dayKey(shiftAnchor("month", new Date(2026, 10, 30), 1))).toBe(
    "2026-12-01",
  );
});

test("overlapping blocks share their column; separate ones take the whole width", () => {
  const overlapping = packDay([
    item({ id: "a", start: at(17, 11), end: at(17, 12) }),
    item({ id: "b", start: at(17, 11, 30), end: at(17, 12, 15) }),
  ]);
  expect(overlapping.map((entry) => entry.lanes)).toEqual([2, 2]);
  // The first keeps the first lane; the later one takes the free one.
  expect(overlapping.map((entry) => entry.lane)).toEqual([0, 1]);

  const separate = packDay([
    item({ id: "c", start: at(17, 9), end: at(17, 10) }),
    item({ id: "d", start: at(17, 14), end: at(17, 15) }),
  ]);
  expect(separate.map((entry) => entry.lanes)).toEqual([1, 1]);
  expect(separate.map((entry) => entry.lane)).toEqual([0, 0]);
});

test("a lane freed by a short block is reused without covering the long one", () => {
  const placed = packDay([
    item({ id: "long", start: at(17, 9), end: at(17, 12) }),
    item({ id: "short", start: at(17, 9), end: at(17, 10) }),
    item({ id: "next", start: at(17, 10, 30), end: at(17, 11) }),
  ]);
  expect(placed.map((entry) => entry.lane)).toEqual([0, 1, 1]);
  expect(placed.map((entry) => entry.lanes)).toEqual([2, 2, 2]);
});

test("an all-day task is not on the hour ruler", () => {
  const placed = packDay([
    item({
      id: "task",
      kind: "task",
      allDay: true,
      start: null,
      end: null,
      date: "2026-11-18",
    }),
  ]);
  expect(placed).toHaveLength(0);
});

test("a run with no end, or that crosses midnight, is a label and not a 24 h block", () => {
  const noEnd = item({ kind: "run", start: at(18, 0), end: null });
  expect(spanOf(noEnd)).toMatchObject({ start: 0, compact: true });
  expect(packDay([noEnd])[0]).toMatchObject({ start: 0, compact: true });

  const zero = item({ kind: "run", start: at(18, 0), end: at(18, 0) });
  expect(spanOf(zero)?.compact).toBe(true);

  const nextMidnight = item({
    kind: "run",
    start: at(18, 0),
    end: at(19, 0),
  });
  expect(spanOf(nextMidnight)?.compact).toBe(true);

  const crosses = item({
    kind: "run",
    start: at(18, 23, 30),
    end: at(19, 1),
  });
  expect(spanOf(crosses)).toEqual({ start: 1410, end: 1440, compact: false });
});

test("a plan refusal is said in the person's language", async () => {
  const providerLine = "That fallback is no longer available.";
  await i18n.changeLanguage("pt-BR");
  expect(routineFailureSummary(providerLine)).toContain(
    "Esta rotina não rodou",
  );
  await i18n.changeLanguage("en");
  expect(routineFailureSummary("provider_model_not_in_plan")).toContain(
    "This routine did not run",
  );
});
