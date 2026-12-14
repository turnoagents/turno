import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import i18n from "@/i18n";
import { scheduleText } from "@/lib/routines/form";

/**
 * The server writes a routine's schedule in English ("Weekdays at 09:00"), and the Routines page
 * showed it as stored. `scheduleText` says the same thing in the reader's language, and leaves a
 * schedule it does not recognise exactly as the server wrote it.
 */
const ptBR = JSON.parse(
  readFileSync(join(import.meta.dir, "../src/i18n/locales/pt-BR.json"), "utf8"),
) as Record<string, string>;

beforeAll(async () => {
  i18n.addResourceBundle("pt-BR", "translation", ptBR, true, true);
  await i18n.changeLanguage("pt-BR");
});
afterAll(async () => {
  await i18n.changeLanguage("en");
});

describe("a routine's schedule in words", () => {
  test("weekdays and every day", () => {
    expect(scheduleText("Weekdays at 09:00")).toBe("Dias úteis às 09:00");
    expect(scheduleText("Every day at 18:30")).toBe("Todos os dias às 18:30");
  });

  test("each weekday", () => {
    expect(scheduleText("Mondays at 08:00")).toBe("Toda segunda às 08:00");
    expect(scheduleText("Saturdays at 10:00")).toBe("Todo sábado às 10:00");
    expect(scheduleText("Sundays at 10:00")).toBe("Todo domingo às 10:00");
  });

  test("recurring within the hour", () => {
    expect(scheduleText("Every 30 minutes")).toBe("A cada 30 minutos");
    expect(scheduleText("Every hour")).toBe("A cada hora");
    expect(scheduleText("Every hour at 15 past")).toBe(
      "A cada hora, aos 15 minutos",
    );
  });

  test("a step through working hours on weekdays", () => {
    expect(scheduleText("Every 5 minutes on weekdays, 09:00–16:00")).toBe(
      "A cada 5 minutos, dias úteis, 9h–16h",
    );
  });

  test("a step through hours on a fixed date", () => {
    expect(scheduleText("Every 5 minutes on November 6, 09:00–15:00")).toBe(
      "A cada 5 minutos, 6 de novembro, 9h–15h",
    );
  });

  test("a day of the month, in Portuguese (#697 r2)", () => {
    expect(scheduleText("On the 15th of the month at 10:00")).toBe(
      "Todo dia 15 do mês às 10:00",
    );
    expect(scheduleText("On the 1st of the month at 07:00")).toBe(
      "Todo dia 1 do mês às 07:00",
    );
  });

  test("leaves an expression it does not recognise as the server wrote it", () => {
    expect(scheduleText("0,30 9 * * *")).toBe("0,30 9 * * *");
  });
});
