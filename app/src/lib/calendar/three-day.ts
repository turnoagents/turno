import { addDays, startOfDay } from "./date";

/**
 * The three days a panel shows (#708): the day the person clicked, with the day before and the day
 * after. The clicked day is always the middle one, and the window crosses the week naturally — a
 * click on Sunday shows Saturday, Sunday and the next Monday, which is a different week.
 *
 * Pure and zone-local, so the rule can be tested without a calendar or a server.
 */
export function threeDayWindow(clicked: Date): Date[] {
  const middle = startOfDay(clicked);
  return [addDays(middle, -1), middle, addDays(middle, 1)];
}

/** Whether `date` is the middle of `days`, the day the panel was opened for. */
export function isMiddleDay(days: readonly Date[], date: Date): boolean {
  const middle = days[1];
  return (
    middle !== undefined &&
    middle.getFullYear() === date.getFullYear() &&
    middle.getMonth() === date.getMonth() &&
    middle.getDate() === date.getDate()
  );
}

/**
 * The first time a weekly routine can run (#708 r2): the next `weekday` at `time` after `from`.
 *
 * A weekly routine has no start date on the server: the occurrence is the next one in the calendar,
 * so a slot clicked two weeks ahead must show and create the coming week's run, not the clicked day.
 */
export function nextWeeklyDate(
  weekday: number,
  time: string,
  from: Date = new Date(),
): Date {
  const [hour, minute] = time.split(":").map((part) => Number(part));
  for (let offset = 0; offset < 8; offset += 1) {
    const candidate = new Date(
      from.getFullYear(),
      from.getMonth(),
      from.getDate() + offset,
      hour ?? 9,
      minute ?? 0,
      0,
      0,
    );
    if (candidate.getTime() <= from.getTime()) continue;
    if (candidate.getDay() === weekday) return candidate;
  }
  // Unreachable: eight days always contain every weekday. Kept for the type.
  return new Date(from);
}
