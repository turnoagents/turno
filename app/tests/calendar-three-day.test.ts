import { expect, test } from "bun:test";
import { addDays, startOfDay } from "@/lib/calendar/date";
import { nextWeeklyDate, threeDayWindow } from "@/lib/calendar/three-day";
import { type RoutineDraft, routineFormSchema } from "@/lib/routines/form";

/** #708: the clicked day is always the middle of the three, and the window crosses the week. */
test("a Wednesday shows Tuesday, Wednesday and Thursday", () => {
  const wednesday = new Date(2026, 11, 2); // 2 Dec 2026, a Wednesday.
  const days = threeDayWindow(wednesday);
  expect(days.map((day) => day.getDate())).toEqual([1, 2, 3]);
  expect(days[1]?.getDay()).toBe(3);
});

test("a Sunday shows Saturday, Sunday and the next Monday", () => {
  const sunday = new Date(2026, 11, 6);
  const days = threeDayWindow(sunday);
  expect(days.map((day) => day.getDate())).toEqual([5, 6, 7]);
  expect(days[2]?.getDay()).toBe(1);
  expect(days[2]?.getMonth()).toBe(11);
});

test("a Monday shows Sunday, Monday and Tuesday", () => {
  const monday = new Date(2026, 11, 7);
  const days = threeDayWindow(monday);
  expect(days.map((day) => day.getDate())).toEqual([6, 7, 8]);
  expect(days[0]?.getDay()).toBe(0);
});

test("the window starts at midnight and keeps the clicked day in the middle", () => {
  const clicked = new Date(2026, 11, 2, 15, 45);
  const days = threeDayWindow(clicked);
  expect(days[1]?.getHours()).toBe(0);
  expect(days[1]?.getTime()).toBe(startOfDay(clicked).getTime());
  expect(days[0]?.getTime()).toBe(addDays(startOfDay(clicked), -1).getTime());
});

test("a draft made from a clicked slot carries its start date", () => {
  const draft: RoutineDraft = {
    repeat: "weekly",
    weekday: "6",
    time: "10:00",
    startDate: "2026-12-05",
  };
  expect(draft.startDate).toBe("2026-12-05");
  const parsed = routineFormSchema.safeParse({
    agentId: "agent-1",
    instruction: "Check the inbox.",
    title: "",
    repeat: "weekly",
    time: "10:00",
    weekday: "6",
    monthDay: "1",
    everyNWeeks: "2",
    startDate: "2026-12-05",
    channelId: "main",
  });
  expect(parsed.success).toBe(true);
});

test("a slot clicked two weeks ahead starts on the coming weekday (#708 r2)", () => {
  // Friday 4 Dec 2026, 10:00. The coming Saturday is the 5th, not the 19th.
  const from = new Date(2026, 11, 4, 10, 0);
  const first = nextWeeklyDate(6, "16:30", from);
  expect(first.getDate()).toBe(5);
  expect(first.getHours()).toBe(16);
  expect(first.getMinutes()).toBe(30);
});

test("a weekday already past this week starts next week (#708 r2)", () => {
  const friday = new Date(2026, 11, 4, 18, 0);
  const monday = nextWeeklyDate(1, "09:00", friday);
  expect(monday.getDate()).toBe(7);
});
