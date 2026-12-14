import { expect, test } from "bun:test";
import { todaysPlan } from "@/components/home/home-v2";
import type { CalendarItem } from "@/lib/calendar/types";

const item = (id: string, over: Partial<CalendarItem>) =>
  ({
    id,
    kind: "routine",
    title: id,
    status: "scheduled",
    paused: false,
    routine: null,
    ...over,
  }) as CalendarItem;

test("Home never announces a routine that is switched off (13/12)", () => {
  const kept = todaysPlan([
    item("on", {}),
    item("off", { paused: true }),
    item("off-by-routine", {
      routine: { enabled: false } as CalendarItem["routine"],
    }),
    // It did run this morning, and was switched off later: that stays true.
    item("ran", { status: "failed", paused: true }),
    item("task", { kind: "task", paused: null }),
  ]);
  expect(kept.map((entry) => entry.id)).toEqual(["on", "ran", "task"]);
  expect(todaysPlan(undefined)).toEqual([]);
});
