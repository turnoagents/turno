import { expect, test } from "bun:test";
import i18n from "@/i18n";
import { effortLabel } from "@/lib/models/effort";

test("CommandCode's `off` level reads Off / Desligado (#393)", async () => {
  await i18n.changeLanguage("en");
  expect(effortLabel("off")).toBe("Off");
  await i18n.changeLanguage("pt-BR");
  expect(effortLabel("off")).toBe("Desligado");
  await i18n.changeLanguage("en");
});
