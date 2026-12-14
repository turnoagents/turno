import { describe, expect, test } from "bun:test";
import { CURRENT_TIME_TOOL } from "@openbot/shared/clock";
import { clockTools } from "../src/plugins/clock-tool";

/**
 * The clock every Bot holds (#736).
 *
 * The shared reading is checked against real zones in `shared/clock.test.ts`; here what matters is
 * that the server offers it, that it takes no arguments, and that the answer is the person's time
 * (the zone comes from the run, not from the model).
 */
describe("the current_time tool", () => {
  test("is offered under the name the app and the prompt know", () => {
    const [tool] = clockTools();
    expect(tool?.name).toBe(CURRENT_TIME_TOOL);
    expect(tool?.ref).toBe(`clock/${CURRENT_TIME_TOOL}`);
    expect(tool?.description).toContain("no clock of your own");
  });

  test("takes no arguments", async () => {
    const [tool] = clockTools();
    expect(tool?.parameters.safeParse({}).success).toBe(true);
    expect(tool?.parameters.safeParse({ zone: "UTC" }).success).toBe(false);
  });

  test("answers in the run's zone, with the offset and the weekday", async () => {
    const [tool] = clockTools({ timeZone: () => "America/Los_Angeles" });
    const answer = await tool?.execute({});
    expect(answer).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-0[78]:00 \((Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), America\/Los_Angeles\)$/,
    );
  });

  test("falls back to UTC, said to be, when the run carries no zone", async () => {
    const [tool] = clockTools();
    const answer = await tool?.execute({});
    expect(answer).toContain(", UTC; the person's time zone is not known)");
    expect(answer).toMatch(/\+00:00 \(/);
  });
});
