import { afterAll, expect, test } from "bun:test";
import i18n from "@/i18n";
import {
  homeGreeting,
  homeGreetingLine,
  homeGreetingPhrase,
} from "@/lib/auth/greeting";

/** #498 — the clock greeting, its boundaries and the short phrase, in both languages. */
const at = (hour: number) => new Date(2026, 10, 25, hour, 0, 0);

afterAll(async () => {
  // Back to the suite's language: bun walks every file in one process.
  await i18n.changeLanguage("en");
});

test("pt-BR: Bom dia, Boa tarde, Boa noite by the local hour", async () => {
  await i18n.changeLanguage("pt-BR");
  expect(homeGreeting(at(5))).toBe("Bom dia");
  expect(homeGreeting(at(11))).toBe("Bom dia");
  expect(homeGreeting(at(12))).toBe("Boa tarde");
  expect(homeGreeting(at(17))).toBe("Boa tarde");
  expect(homeGreeting(at(18))).toBe("Boa noite");
  expect(homeGreeting(at(4))).toBe("Boa noite");
  expect(
    homeGreetingLine(
      { id: "u", email: "eu@teste.local", name: "Ana" },
      at(15),
    ),
  ).toBe("Boa tarde, Ana");
  expect(homeGreetingLine(null, at(9))).toBe("Bom dia");
  expect(homeGreetingPhrase()).toBe("Peça algo ou escolha um agente.");
});

test("en: the same greeting in English", async () => {
  await i18n.changeLanguage("en");
  expect(homeGreeting(at(8))).toBe("Good morning");
  expect(homeGreeting(at(14))).toBe("Good afternoon");
  expect(homeGreeting(at(21))).toBe("Good evening");
  expect(
    homeGreetingLine(
      { id: "u", email: "eu@teste.local", name: "Ana" },
      at(14),
    ),
  ).toBe("Good afternoon, Ana");
  expect(homeGreetingPhrase()).toBe("Ask for something or pick an agent.");
});
