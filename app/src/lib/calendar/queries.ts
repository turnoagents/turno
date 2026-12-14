import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";
import type { CalendarPage } from "./types";

/**
 * The calendar window, one read per visible range.
 *
 * `from`/`to` are ISO instants and the server treats the interval as inclusive, so `to` is the last
 * millisecond of the last visible day. `timezone` is the browser's own: task deadlines are dates in
 * the person's calendar, and the server needs to know which midnight is meant.
 */
export const calendarKeys = {
  all: ["calendar"] as const,
  range: (from: string, to: string, timezone: string) =>
    ["calendar", "range", from, to, timezone] as const,
};

export function calendarQueryOptions(
  from: string,
  to: string,
  timezone: string,
) {
  return queryOptions({
    queryKey: calendarKeys.range(from, to, timezone),
    queryFn: async (): Promise<CalendarPage> => {
      const params = new URLSearchParams({ from, to, timezone });
      const response = await client(`/api/calendar?${params.toString()}`, {
        fallback: "Couldn't load your calendar.",
      });
      const body = (await response.json()) as Partial<CalendarPage>;
      return {
        items: body.items ?? [],
        truncated: body.truncated ?? false,
        window: body.window ?? { from, to, timezone },
      };
    },
    // The range is a screen, not a live feed: a firing that starts while it is open arrives with
    // the next visit or the next range change, and Pause/Resume refreshes it themselves.
    staleTime: 30_000,
  });
}

/** The browser's own zone, once. A calendar without it cannot place a task's date on the right day. */
export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
