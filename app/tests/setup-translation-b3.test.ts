import { expect, test } from "bun:test";
import { translatedDetail } from "@/components/setup/translate-detail";
import i18n from "@/i18n";
import type { SetupRow } from "@/lib/setup/queries";

test("translates known details without losing provider or model and preserves unknown advice", async () => {
  await i18n.changeLanguage("pt-BR");
  const row: SetupRow = {
    id: "model",
    scope: "deployment",
    title: "AI model",
    required: true,
    status: "needs_setup",
    ready: false,
    detail: "The model key can't use gemini-2, so Acme can't answer.",
    fix: null,
  };
  expect(translatedDetail(row)).toBe(
    "A chave não permite usar gemini-2; Acme não consegue responder.",
  );
  expect(translatedDetail({ ...row, detail: "Unknown server advice." })).toBe(
    "Unknown server advice.",
  );
  expect(
    translatedDetail({
      ...row,
      id: "future" as SetupRow["id"],
      detail: "Future detail.",
    }),
  ).toBe("Future detail.");
  const computer: SetupRow = {
    ...row,
    id: "computer",
    title: "Agent computer",
    detail: "Without it, agents can't browse the web or work with files.",
  };
  expect(translatedDetail(computer)).toBe(
    "Sem ele, os agentes não podem navegar na web ou trabalhar com arquivos.",
  );
  // A server from before the Bot→agent copy change still reads in Portuguese.
  expect(
    translatedDetail({
      ...computer,
      detail: "Without it, Bots can't browse the web or work with files.",
    }),
  ).toBe(
    "Sem ele, os agentes não podem navegar na web ou trabalhar com arquivos.",
  );
  await i18n.changeLanguage("en");
  expect(translatedDetail(row)).toBe(row.detail);
  expect(translatedDetail(computer)).toBe(computer.detail);
});

test("translates short status details Connected., Ready., and Optional. in pt-BR and keeps en", async () => {
  const base: SetupRow = {
    id: "intelligence",
    scope: "deployment",
    title: "Intelligence",
    required: true,
    status: "ready",
    ready: true,
    detail: "Connected.",
    fix: null,
  };
  await i18n.changeLanguage("pt-BR");
  expect(
    translatedDetail({ ...base, id: "intelligence", detail: "Connected." }),
  ).toBe("Conectado.");
  expect(translatedDetail({ ...base, id: "computer", detail: "Ready." })).toBe(
    "Pronto.",
  );
  expect(translatedDetail({ ...base, id: "apps", detail: "Optional." })).toBe(
    "Opcional.",
  );

  await i18n.changeLanguage("en");
  expect(
    translatedDetail({ ...base, id: "intelligence", detail: "Connected." }),
  ).toBe("Connected.");
  expect(translatedDetail({ ...base, id: "computer", detail: "Ready." })).toBe(
    "Ready.",
  );
  expect(translatedDetail({ ...base, id: "apps", detail: "Optional." })).toBe(
    "Optional.",
  );
});
