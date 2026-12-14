import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * #378, item 2 — NO ENGLISH SENTENCE IN THE PORTUGUESE INTERFACE.
 *
 * The catalogue's summaries are English source text, translated at the point they are drawn
 * (`t(entry.summary)`), so a summary with no entry in `pt-BR.json` falls through as English. Atlas saw
 * GitHub's, Slack's, Notion's and Gmail's on a pt screen. This test reads the real catalogue and the
 * real locale, and fails naming any sentence that has no translation.
 *
 * The catalogue is a TypeScript file, so its `summary` values are read from the source: an entry that
 * is added tomorrow is covered without anybody remembering this test exists.
 */

const root = join(import.meta.dir, "..");
const catalogue = readFileSync(
  join(root, "..", "server", "src", "plugins", "catalogue.ts"),
  "utf8",
);
const pt = JSON.parse(
  readFileSync(join(root, "src", "i18n", "locales", "pt-BR.json"), "utf8"),
) as Record<string, string>;

/** Every `summary:` value in the catalogue, quoted or templated, however it was written. */
function summariesOf(source: string): string[] {
  const found: string[] = [];
  const pattern = /summary:\s*(?:"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`)/g;
  for (const match of source.matchAll(pattern))
    found.push((match[1] ?? match[2] ?? "").trim());
  return found;
}

test("every catalogue summary has a pt-BR translation", () => {
  const summaries = summariesOf(catalogue);
  expect(summaries.length).toBeGreaterThan(100);
  const missing = [...new Set(summaries)].filter(
    (summary) => summary !== "" && !(summary in pt),
  );
  expect(missing, `sem tradução em pt-BR:\n${missing.join("\n")}`).toEqual([]);
});

test("no catalogue summary is left as its English text in pt-BR", () => {
  /*
   * A KEY PRESENT WITH ITSELF AS THE VALUE is the same defect wearing a translation: `t()` returns it
   * and the screen still reads English. Only sentences with letters are checked — a value like "—"
   * needs no language.
   */
  const same: string[] = [];
  for (const summary of new Set(summariesOf(catalogue))) {
    if (!/[A-Za-z]{3,}/.test(summary)) continue;
    if (pt[summary] === summary) same.push(summary);
  }
  expect(same, `traduzido como o próprio inglês:\n${same.join("\n")}`).toEqual(
    [],
  );
});

test("the sentence the app drew for a vendor that names no scope is translated", () => {
  // `{{app}} did not say which permissions it grants.` — the old template produced "Sentry didn't say."
  // in English on a pt screen, and a template built at the call site cannot be translated by `t`.
  expect(pt["{{app}} did not say which permissions it grants."]).toBeString();
});
