/**
 * Figma tokens -> the CSS block the design system is heading for.
 *
 *   bun scripts/design/gen-tokens.ts            # conference: prints the diff, exits 1 if any
 *   bun scripts/design/gen-tokens.ts --write     # writes scripts/design/out/figma-tokens.css
 *   bun scripts/design/gen-tokens.ts --tokens <file> --out <file>
 *
 * Deterministic: same JSON in, same bytes out, no clock and no counts in the header. A value change
 * touches exactly the line that carries it (`gen-tokens.test.ts` proves it).
 *
 * The block is NOT imported by the app. `app/src/styles/app-look.css` still owns these names, and
 * swapping that file's block for this one is the design-system migration (DS-2), decided by the
 * Atlas — not a side effect of this pilot.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Tokens } from "./lib/tokens";

const here = import.meta.dir;
const repo = join(here, "..", "..");

const FILE = join(repo, "scripts", "design", "out", "figma-tokens.css");

function argument(name: string, fallback: string): string {
  const index = Bun.argv.indexOf(name);
  return index === -1 ? fallback : (Bun.argv[index + 1] ?? fallback);
}

export function renderTokens(tokens: Tokens): string {
  const colors = Object.keys(tokens.colors).sort();
  const measures = Object.keys(tokens.measures).sort();

  const lines: string[] = [
    "/*",
    " * GENERATED FILE — do not edit by hand.",
    ' * Source: Figma "Turno — Design System" (54gSmUgqFan00emkrESXTN), collections',
    ' * "Turno · Claro" and "Turno · Escuro", normalized in scripts/design/tokens/figma.tokens.json.',
    " * Regenerate: bun scripts/design/gen-tokens.ts --write",
    " *",
    " * NOT imported by the app yet: app/src/styles/app-look.css still defines these names, and",
    " * the migration that swaps one for the other is the Atlas's call (DS-2).",
    " * Measures keep the `--ds-` prefix on purpose: the app's own --radius-* and --space-* are",
    " * Tailwind's, and a second set with the same names would silently fight them.",
    " */",
    "",
    ":root {",
  ];

  for (const name of colors) {
    lines.push(
      `  ${cssName(name)}: ${tokens.colors[name].light.toLowerCase()};`,
    );
  }
  for (const name of measures) {
    lines.push(`  ${measureName(name)}: ${tokens.measures[name]}px;`);
  }
  lines.push("}", "", ".dark {");
  for (const name of colors) {
    lines.push(
      `  ${cssName(name)}: ${tokens.colors[name].dark.toLowerCase()};`,
    );
  }
  lines.push("}", "");

  return lines.join("\n");
}

function cssName(token: string): string {
  return `--${token.replace(/\//g, "-")}`;
}

function measureName(token: string): string {
  return `--ds-${token.replace(/\//g, "-")}`;
}

/** Line-by-line diff of two generated files; enough to name the token that moved. */
export function diffLines(before: string, after: string): string[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const out: string[] = [];
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    if (a[index] === b[index]) continue;
    if (a[index] !== undefined) out.push(`-${a[index]}`);
    if (b[index] !== undefined) out.push(`+${b[index]}`);
  }
  return out;
}

if (import.meta.main) {
  const tokensPath = argument(
    "--tokens",
    join(here, "tokens", "figma.tokens.json"),
  );
  const outPath = argument("--out", FILE);
  const write = Bun.argv.includes("--write");

  const tokens = JSON.parse(readFileSync(tokensPath, "utf8")) as Tokens;
  const rendered = renderTokens(tokens);

  if (write) {
    writeFileSync(outPath, rendered);
    console.log(`wrote ${outPath}`);
    process.exit(0);
  }

  let current = "";
  try {
    current = readFileSync(outPath, "utf8");
  } catch {
    console.error(`${outPath} does not exist; run with --write`);
    process.exit(1);
  }

  if (current === rendered) {
    console.log("figma-tokens.css is up to date");
    process.exit(0);
  }

  const diff = diffLines(current, rendered);
  console.error(`figma-tokens.css is stale (${diff.length} lines differ):`);
  for (const line of diff.slice(0, 40)) console.error(line);
  if (diff.length > 40) console.error(`... ${diff.length - 40} more`);
  process.exit(1);
}
