import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import i18n from "@/i18n";
import {
  anchorFrom,
  cronFrom,
  routineFormSchema,
  scheduleSentence,
  scheduleText,
  validWeeks,
} from "@/lib/routines/form";
import { createRoutineMutationOptions } from "@/lib/routines/mutations";
import { QueryClient } from "@tanstack/react-query";

/*
 * #132: "every N weeks", from a start date. The cron still says which weekday and what time; the
 * weeks are `everyNWeeks` (1 to 52) with `anchorAt`, the start of the first day, both or neither.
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

const weeks = {
  repeat: "weeks",
  time: "09:00",
  weekday: "1",
  monthDay: "1",
  everyNWeeks: "2",
  startDate: "2026-11-23",
} as const;

test("every N weeks keeps one weekday in the cron and reads back as a sentence", () => {
  expect(cronFrom(weeks)).toBe("0 9 * * 1");
  expect(scheduleSentence(weeks)).toBe(
    "A cada 2 semanas, segunda-feira às 09:00, a partir de 23 de novembro",
  );
  expect(scheduleSentence({ ...weeks, everyNWeeks: "1" })).toBe(
    "Toda semana, segunda-feira às 09:00, a partir de 23 de novembro",
  );
});

test("the list says the server's every-N-weeks line in Portuguese", () => {
  expect(scheduleText("Every 3 weeks, weekdays at 09:00")).toBe(
    "A cada 3 semanas, dias úteis às 09:00",
  );
});

test("the form accepts 1 to 52 weeks and a start date, and only asks for them when it repeats by weeks", () => {
  const base = {
    agentId: "a",
    instruction: "x",
    title: "",
    repeat: "weeks",
    time: "09:00",
    weekday: "1",
    monthDay: "1",
    everyNWeeks: "2",
    startDate: "2026-11-23",
    channelId: "new",
  };
  expect(routineFormSchema.safeParse(base).success).toBe(true);
  for (const bad of ["0", "53", "1.5", "", "abc"])
    expect(
      routineFormSchema.safeParse({ ...base, everyNWeeks: bad }).success,
    ).toBe(false);
  expect(routineFormSchema.safeParse({ ...base, startDate: "" }).success).toBe(
    false,
  );
  // Another repeat does not read the two fields at all.
  expect(
    routineFormSchema.safeParse({
      ...base,
      repeat: "weekly",
      everyNWeeks: "",
      startDate: "",
    }).success,
  ).toBe(true);
  expect(validWeeks("52")).toBe(true);
  expect(validWeeks("1")).toBe(true);
});

test("the anchor is the start of the chosen day in the person's own calendar", () => {
  expect(anchorFrom("2026-11-23")).toBe(new Date(2026, 10, 23).toISOString());
});

test("creating the routine sends the weeks and the anchor together", async () => {
  const sent: unknown[] = [];
  const original = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/routines" && init?.method === "POST") {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ id: "r1" }, { status: 201 });
    }
    return Response.json({});
  }) as typeof fetch;
  try {
    const options = createRoutineMutationOptions(new QueryClient());
    await options.mutationFn?.(
      {
        agentId: "a",
        instruction: "x",
        cron: "0 9 * * 1",
        timezone: "America/Sao_Paulo",
        channelId: "c1",
        everyNWeeks: 2,
        anchorAt: anchorFrom("2026-11-23"),
      },
      {} as never,
    );
  } finally {
    global.fetch = original;
  }
  expect(sent[0]).toMatchObject({
    everyNWeeks: 2,
    anchorAt: new Date(2026, 10, 23).toISOString(),
  });
});
