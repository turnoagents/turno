import { describe, expect, test } from "bun:test";
import {
  currentTimeGuidance,
  currentTimeTurnNote,
  promptSection,
  todayGuidance,
} from "../../shared/bot-prompt";
import { CLOCK_LINE, CURRENT_TIME_TOOL } from "../../shared/clock";

describe("time out of system prompt (#799)", () => {
  test("system prompt date section is byte-for-byte identical at 10:00 and 11:00 on the same day (UTC)", () => {
    const atTen = new Date("2026-12-09T10:15:00Z");
    const atEleven = new Date("2026-12-09T11:45:00Z");

    const promptTen = promptSection(
      "model_and_date",
      todayGuidance(atTen),
    ).join("\n\n");
    const promptEleven = promptSection(
      "model_and_date",
      todayGuidance(atEleven),
    ).join("\n\n");

    expect(promptTen).toBe(promptEleven);
    expect(promptTen).toContain("Today is Wednesday, 2026-12-09 (UTC).");
    expect(promptTen).not.toContain("10:00");
    expect(promptTen).not.toContain("11:00");
    expect(promptTen).toContain(
      "do not run a command or start a subagent to find it out",
    );
    expect(promptTen).toContain("time zone");
  });

  test("system prompt date section is byte-for-byte identical at 10:00 and 11:00 on the same day (IANA timeZone)", () => {
    const atTen = new Date("2026-12-09T13:10:00Z"); // 10:10 in America/Sao_Paulo (UTC-03:00)
    const atEleven = new Date("2026-12-09T14:25:00Z"); // 11:25 in America/Sao_Paulo (UTC-03:00)

    const guidanceTen = todayGuidance(atTen, "America/Sao_Paulo");
    const guidanceEleven = todayGuidance(atEleven, "America/Sao_Paulo");

    expect(guidanceTen).toBe(guidanceEleven);
    expect(guidanceTen).toContain(
      "Today is Wednesday, 2026-12-09 in the person's time zone, America/Sao_Paulo (UTC-03:00).",
    );
    expect(guidanceTen).not.toContain("10:00");
    expect(guidanceTen).not.toContain("11:00");
    expect(guidanceTen).toContain(
      "Do not run a command or start a subagent to find it out.",
    );
  });

  test("system prompt date section still updates across midnight", () => {
    const beforeMidnight = new Date("2026-11-05T23:59:00Z");
    const afterMidnight = new Date("2026-11-06T00:00:00Z");

    expect(todayGuidance(beforeMidnight)).toStartWith(
      "Today is Thursday, 2026-11-05 (UTC).",
    );
    expect(todayGuidance(afterMidnight)).toStartWith(
      "Today is Friday, 2026-11-06 (UTC).",
    );
    expect(todayGuidance(beforeMidnight)).not.toBe(
      todayGuidance(afterMidnight),
    );
  });

  test("current time is carried separately outside the system prompt with timezone, no-command rule and current_time tool hint", () => {
    const atTen = new Date("2026-12-09T13:10:00Z"); // 10:10 in America/Sao_Paulo
    const atEleven = new Date("2026-12-09T14:25:00Z"); // 11:25 in America/Sao_Paulo

    const timeTen = currentTimeGuidance(atTen, "America/Sao_Paulo");
    const timeEleven = currentTimeGuidance(atEleven, "America/Sao_Paulo");

    expect(timeTen).toContain("America/Sao_Paulo (UTC-03:00)");
    expect(timeTen).toContain("between 10:00 and 11:00");
    expect(timeTen).toContain(
      "Do not run a command or start a subagent to find it out.",
    );
    expect(timeTen).toContain(CLOCK_LINE);
    expect(timeTen).toContain(CURRENT_TIME_TOOL);

    expect(timeEleven).toContain("between 11:00 and 12:00");
    expect(timeEleven).not.toBe(timeTen);

    const turnNote = currentTimeTurnNote(atTen, "America/Sao_Paulo");
    expect(turnNote).toContain(
      "[Context for this turn, not written by the person]",
    );
    expect(turnNote).toContain("<current_time>");
    expect(turnNote).toContain(timeTen);
    expect(turnNote).toContain("</current_time>");
  });

  test("current time falls back to UTC with timezone caveat when timeZone is absent or invalid", () => {
    const instant = new Date("2026-11-07T00:20:00Z");
    const utcNote = currentTimeGuidance(instant);
    const invalidNote = currentTimeGuidance(instant, "Mars/Olympus_Mons");

    expect(utcNote).toBe(invalidNote);
    expect(utcNote).toContain(
      "The current time is between 00:00 and 01:00 UTC.",
    );
    expect(utcNote).toContain(
      "do not run a command or start a subagent to find it out",
    );
    expect(utcNote).toContain("The person's own time zone is not known");
    expect(utcNote).toContain(CLOCK_LINE);
  });
});
