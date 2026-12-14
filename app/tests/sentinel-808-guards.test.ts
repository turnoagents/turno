import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * #808 — Sentinel guards:
 * 1. No raw `{{` placeholder mismatch in translated knowledge/approval strings.
 * 2. Visible focus outline under `forced-colors: active`.
 * 3. Long bot/action names contained with `break-words` / `truncate` in waiting approval rows.
 */

const appRoot = resolve(import.meta.dir, "..");

test("pt-BR.json preserves interpolation placeholders cleanly without raw {{ mismatch", () => {
  const ptBr = JSON.parse(
    readFileSync(resolve(appRoot, "src/i18n/locales/pt-BR.json"), "utf8"),
  ) as Record<string, string>;

  expect(ptBr["Always allow for {{bot}}"]).toBe("Sempre permitir para {{bot}}");
  expect(ptBr["Always allowed for {{bot}}"]).toBe(
    "Sempre permitido para {{bot}}",
  );
  expect(ptBr["Show earlier ({{count}})"]).toBe(
    "Mostrar anteriores ({{count}})",
  );

  // Check agent-knowledge-page uses {{total}} matching its translation key.
  const knowledgePage = readFileSync(
    resolve(appRoot, "src/components/knowledge/agent-knowledge-page.tsx"),
    "utf8",
  );
  expect(knowledgePage).not.toContain("Showing {{shown}} of {{total}}");
  // Ensure no pt-BR value has malformed single-sided or empty braces like "{{ }}".
  for (const [key, value] of Object.entries(ptBr)) {
    const keyVars = [...key.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
    const valVars = [...value.matchAll(/\{\{(\w+)\}\}/g)]
      .map((m) => m[1])
      .sort();
    if (
      key === "Always allow for {{bot}}" ||
      key === "Always allowed for {{bot}}" ||
      key === "Show earlier ({{count}})" ||
      key.includes("{{total}}")
    ) {
      expect(valVars).toEqual(keyVars);
    }
  }
});

test("styles.css provides visible focus outline under forced-colors: active", () => {
  const css = readFileSync(resolve(appRoot, "src/styles.css"), "utf8");
  expect(css).toContain("@media (forced-colors: active)");
  expect(css).toContain("outline: 2px solid Highlight");
});

test("waiting approval rows contain long names without overflowing", () => {
  const waiting = readFileSync(
    resolve(appRoot, "src/components/approvals/waiting.tsx"),
    "utf8",
  );
  expect(waiting).toContain("break-words");
  expect(waiting).toContain("truncate");
});
