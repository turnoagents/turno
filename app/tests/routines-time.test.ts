import { describe, expect, test } from "bun:test";
import { MINUTES, minuteOptions } from "../src/lib/routines/form";

/**
 * THE MINUTE PICKER (#291, Sentinel a882/P3).
 *
 * The form offered 00/15/30/45 only, as if a routine could not start at 09:05. The server's floor is
 * the interval between two runs, not the minute a daily or hourly routine starts; any minute is a
 * valid schedule. The picker now goes in fives, and a routine saved on another minute keeps it.
 */
describe("the minute picker", () => {
  test("offers the hour in five-minute steps", () => {
    expect(MINUTES).toEqual([
      "00",
      "05",
      "10",
      "15",
      "20",
      "25",
      "30",
      "35",
      "40",
      "45",
      "50",
      "55",
    ]);
    for (let index = 1; index < MINUTES.length; index++)
      expect(Number(MINUTES[index]) - Number(MINUTES[index - 1])).toBe(5);
  });

  test("keeps a saved minute outside the steps, in order", () => {
    const values = minuteOptions("07");
    expect(values).toContain("07");
    expect(values).toEqual([
      "00",
      "05",
      "07",
      "10",
      "15",
      "20",
      "25",
      "30",
      "35",
      "40",
      "45",
      "50",
      "55",
    ]);
    // No duplicate when the saved minute is already one of the steps.
    expect(new Set(values).size).toBe(values.length);
  });

  test("does not add a step twice, and an absent value is just the steps", () => {
    expect(minuteOptions("05")).toEqual([...MINUTES]);
    expect(minuteOptions("00")).toEqual([...MINUTES]);
    expect(minuteOptions(null)).toEqual([...MINUTES]);
    expect(minuteOptions(undefined)).toEqual([...MINUTES]);
  });
});
