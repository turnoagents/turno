import { expect, test } from "bun:test";
import i18n from "@/i18n";
import { parsePlace } from "@/lib/place";

/** #338: Settings and Admin are one tab, because the menu inside it holds both. */
test("an Admin page is named like Settings in the tab strip", async () => {
  await i18n.changeLanguage("pt-BR");
  expect(parsePlace("/admin/people", {}).label).toBe("Configurações");
  expect(parsePlace("/admin", {}).label).toBe("Configurações");
  expect(parsePlace("/settings/profile", {}).label).toBe("Configurações");
  await i18n.changeLanguage("en");
  expect(parsePlace("/admin/people", {}).label).toBe("Settings");
});
