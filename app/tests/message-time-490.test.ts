import { afterAll, expect, test } from "bun:test";
import i18n from "@/i18n";
import {
  dayKey,
  formatDayLabel,
  formatMessageTime,
} from "@/lib/channels/message-time";

afterAll(async () => {
  await i18n.changeLanguage("en");
});

test("pt: 24-hour clock and short day labels", async () => {
  await i18n.changeLanguage("pt-BR");
  expect(formatMessageTime("2026-11-25T20:42:00.000Z")).toMatch(
    /^\d{2}:\d{2}$/,
  );
  expect(formatMessageTime(undefined)).toBeNull();
  expect(formatMessageTime("not a date")).toBeNull();
  expect(dayKey("2026-11-25T12:00:00.000Z")).not.toBeNull();
  expect(formatDayLabel(new Date().toISOString())).toBe("Hoje");
  expect(formatDayLabel(new Date(Date.now() - 86_400_000).toISOString())).toBe(
    "Ontem",
  );
});

test("en: 12-hour clock and Today/Yesterday", async () => {
  await i18n.changeLanguage("en");
  expect(formatMessageTime("2026-11-25T17:42:00.000Z")).toMatch(
    /^\d{1,2}:\d{2}\s?(AM|PM)$/,
  );
  expect(formatDayLabel(new Date().toISOString())).toBe("Today");
  expect(formatDayLabel(new Date(Date.now() - 86_400_000).toISOString())).toBe(
    "Yesterday",
  );
});
