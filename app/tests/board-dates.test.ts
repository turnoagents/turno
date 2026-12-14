import { expect, test } from "bun:test";
import { formatDay, parseDay } from "@/lib/board/dates";

test("a day is written the Brazilian way in Portuguese and ISO elsewhere", () => {
  expect(formatDay("2026-11-15", "pt-BR")).toBe("15/11/2026");
  expect(formatDay("2026-11-15", "en")).toBe("2026-11-15");
  expect(formatDay(null, "pt-BR")).toBe("");
});

test("what was typed is read back, and a day that does not exist is refused", () => {
  expect(parseDay("15/11/2026", "pt-BR")).toBe("2026-11-15");
  expect(parseDay("5/1/2027", "pt-BR")).toBe("2027-01-05");
  expect(parseDay("31/02/2026", "pt-BR")).toBeUndefined();
  expect(parseDay("2026-11-15", "pt-BR")).toBeUndefined();
  expect(parseDay("", "pt-BR")).toBeNull();
  expect(parseDay("2026-11-15", "en")).toBe("2026-11-15");
});
