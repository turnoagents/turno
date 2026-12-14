/**
 * Figma export (DTCG) -> the normalized token file the generator reads.
 *
 * The DTCG file is evidence, kept whole under `brutos/` with its aliases and per-mode machinery.
 * The generator only needs the two things a CSS block can carry: each colour's value per theme,
 * and each measure's number. Normalizing once, here, keeps the generator a pure function of a
 * small file — which is what makes "one token changed, one line changed" true.
 *
 *   bun scripts/design/import-tokens.ts [--from <dtcg.json>] [--to <tokens.json>]
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readFigmaExport, sortKeys, type Tokens } from "./lib/tokens";

const here = import.meta.dir;
const repo = join(here, "..", "..");

function argument(name: string, fallback: string): string {
  const index = Bun.argv.indexOf(name);
  return index === -1 ? fallback : (Bun.argv[index + 1] ?? fallback);
}

const from = argument(
  "--from",
  join(repo, "brutos", "figma-variables.dtcg.json"),
);
const to = argument("--to", join(here, "tokens", "figma.tokens.json"));

const exported = readFigmaExport(from);

const tokens: Tokens = {
  colors: sortKeys(exported.colors),
  measures: sortKeys(exported.measures),
};

const header = {
  $comment:
    "Normalized from brutos/figma-variables.dtcg.json (Figma 54gSmUgqFan00emkrESXTN). " +
    "Do not edit by hand: bun scripts/design/import-tokens.ts.",
  $collections: exported.collections,
};

mkdirSync(dirname(to), { recursive: true });
writeFileSync(to, `${JSON.stringify({ ...header, ...tokens }, null, 2)}\n`);

const colors = Object.keys(tokens.colors).length;
const measures = Object.keys(tokens.measures).length;
console.log(`${to}: ${colors} colours, ${measures} measures`);
