import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMPANY_OVERVIEW_SECTIONS } from "@/components/settings/company-overview-page";
import { SETTINGS_PAGE_BY_ID } from "@/components/settings/settings-pages";

/**
 * Every Overview row, section, and page label reads in Portuguese.
 */
const ptBR = JSON.parse(
  readFileSync(join(import.meta.dir, "../src/i18n/locales/pt-BR.json"), "utf8"),
) as Record<string, string>;

test("every Overview row and section reads in Portuguese", () => {
  const missing: string[] = [];
  for (const section of COMPANY_OVERVIEW_SECTIONS) {
    if (!ptBR[section.title]) missing.push(section.title);
    for (const row of section.rows) {
      if (!ptBR[row.title]) missing.push(row.title);
      if (!ptBR[row.description]) missing.push(row.description);
    }
  }
  expect(missing).toEqual([]);
});

test("the Overview page itself reads in Portuguese", () => {
  const page = SETTINGS_PAGE_BY_ID.get("company");
  expect(page).toBeDefined();
  if (!page) return;
  expect(page.path).toBe("/settings/company");
  expect(ptBR[page.title]).toBeTruthy();
  expect(ptBR[page.description]).toBeTruthy();
});
