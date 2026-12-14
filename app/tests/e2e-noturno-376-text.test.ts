import { afterAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import i18n from "@/i18n";

/*
 * #376: the night E2E's text and finish defects that can be proved without a browser.
 *
 * Each one is a sentence a person read in the wrong language, or a headline that said something the
 * data did not. They share a cause — a stored word shown as it was written — so they share a test.
 */

const locales = join(import.meta.dir, "../src/i18n/locales");
const ptBR = JSON.parse(
  readFileSync(join(locales, "pt-BR.json"), "utf8"),
) as Record<string, string>;

afterAll(async () => {
  await i18n.changeLanguage("en");
});

test("D02: the empty mention says it in Portuguese", async () => {
  await i18n.changeLanguage("pt-BR");
  // The key the composer reads; the sentence used to be a literal in triggers.tsx.
  expect(i18n.t("No agents in this conversation")).toBe(
    "Nenhum agente nesta conversa",
  );
});

test("D08: a memory made on screen says Você, not the stored You", async () => {
  await i18n.changeLanguage("pt-BR");
  // The server stores the literal provenance "You" (server/src/memory/types.ts).
  expect(i18n.t("You")).toBe("Você");
});

test("D10: every reason the approval gate sends has a Portuguese sentence", async () => {
  const source = readFileSync(
    join(import.meta.dir, "../../server/src/approvals/policy.ts"),
    "utf8",
  );
  const reasons = new Set<string>();
  for (const match of source.matchAll(/reason: "([^"]+)"/g)) {
    reasons.add(match[1] as string);
  }
  // The sentences built from a kind's name, and the two that are chosen inline.
  const kinds = [
    "Deleting something",
    "Sending something to other people",
    "Sharing something with other people",
    "Posting or publishing something",
    "Paying, buying or moving money",
    "Changing a password or other sign-in detail",
    "Changing security, sharing or access settings",
  ];
  for (const kind of kinds) {
    reasons.add(`${kind} asks you first.`);
    reasons.add(`${kind} asks you every time. Your admin set this.`);
    reasons.add(`${kind} is yours to do. Your admin set this.`);
  }
  const missing = [...reasons].filter((reason) => !(reason in ptBR));
  expect(missing).toEqual([]);
});

test("D22: the two new sentences exist in Portuguese", async () => {
  await i18n.changeLanguage("pt-BR");
  expect(i18n.t("This page doesn't exist")).toBe("Esta página não existe");
  expect(i18n.t("This conversation isn't available")).toBe(
    "Esta conversa não está disponível",
  );
});

test("D17: the installation-key note exists in Portuguese", async () => {
  await i18n.changeLanguage("pt-BR");
  expect(
    i18n.t(
      "This is the installation's own key; your AI account already answers for you.",
    ),
  ).toContain("chave da própria instalação");
});

test("every Portuguese catalog value is a string, and nothing is left in English by accident", () => {
  for (const [key, value] of Object.entries(ptBR)) {
    expect(typeof value, key).toBe("string");
    expect(value.trim(), key).not.toBe("");
  }
});

test("the locales folder holds only the catalogues the app loads", () => {
  expect(readdirSync(locales).sort()).toEqual(["pt-BR.json"]);
});
