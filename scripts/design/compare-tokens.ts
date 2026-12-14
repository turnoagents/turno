/**
 * The audit the brief asks for: every Figma token, name by name, against the app's CSS.
 *
 *   bun scripts/design/compare-tokens.ts [--tokens <file>] [--out <dir>]
 *
 * Writes `brutos/tokens-comparison.md` and `.json` and prints the counts. "Iguais" is exact after
 * resolution: the app writes `var(--card)` or `oklch(...)` and both are reduced to `#rrggbb` before
 * comparing, because a token that looks different and is the same is not a finding.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  cssName,
  distance,
  readAppTokens,
  readBlocks,
  resolveValue,
  sortKeys,
  type Tokens,
  toHex,
} from "./lib/tokens";

const here = import.meta.dir;
const repo = join(here, "..", "..");

function argument(name: string, fallback: string): string {
  const index = Bun.argv.indexOf(name);
  return index === -1 ? fallback : (Bun.argv[index + 1] ?? fallback);
}

const tokensPath = argument(
  "--tokens",
  join(here, "tokens", "figma.tokens.json"),
);
const outDir = argument("--out", join(repo, "brutos"));

const tokens = JSON.parse(readFileSync(tokensPath, "utf8")) as Tokens;
const app = readAppTokens(
  join(repo, "app", "src", "styles", "app-look.css"),
  join(repo, "app", "src", "theme.css"),
);

/** The app's own names for the design system's colour families. */
const FAMILIES = [
  "--bg-",
  "--text-",
  "--border-",
  "--action-",
  "--status-",
  "--tint-",
  "--icon-",
  "--chat-",
  "--overlay-",
  "--brand-",
  "--chart-",
];

type Row = {
  token: string;
  css: string;
  light: {
    figma: string;
    app?: string;
    hex?: string;
    delta?: number;
    state: string;
  };
  dark: {
    figma: string;
    app?: string;
    hex?: string;
    delta?: number;
    state: string;
  };
};

const rows: Row[] = [];
for (const token of Object.keys(tokens.colors)) {
  const name = cssName(token);
  const row: Row = {
    token,
    css: name,
    light: { figma: tokens.colors[token].light, state: "faltando no app" },
    dark: { figma: tokens.colors[token].dark, state: "faltando no app" },
  };
  for (const theme of ["light", "dark"] as const) {
    const raw = app[theme].get(name);
    if (raw === undefined) continue;
    const hex = toHex(raw);
    if (hex === undefined) {
      row[theme] = {
        figma: row[theme].figma,
        app: raw,
        state: "app não resolvido",
      };
      continue;
    }
    const delta = distance(hex, row[theme].figma);
    row[theme] = {
      figma: row[theme].figma,
      app: raw.length > 40 ? `${raw.slice(0, 37)}...` : raw,
      hex,
      delta,
      state: delta === 0 ? "igual" : "diferente",
    };
  }
  rows.push(row);
}

const figmaNames = new Set(Object.keys(tokens.colors).map(cssName));
const extra = [...new Set([...app.light.keys()])]
  .filter((name) => FAMILIES.some((family) => name.startsWith(family)))
  .filter((name) => !figmaNames.has(name))
  .sort();

const count = (state: string, theme: "light" | "dark") =>
  rows.filter((row) => row[theme].state === state).length;

const equal = rows.filter(
  (row) => row.light.state === "igual" && row.dark.state === "igual",
);
const bothDifferent = rows.filter(
  (row) => row.light.state === "diferente" && row.dark.state === "diferente",
);
const oneTheme = rows.filter(
  (row) =>
    (row.light.state === "igual" && row.dark.state === "diferente") ||
    (row.light.state === "diferente" && row.dark.state === "igual"),
);
const missing = rows.filter(
  (row) =>
    row.light.state === "faltando no app" ||
    row.dark.state === "faltando no app",
);

/*
 * Measures the app already carries, and where the number was read. Everything else in the Figma
 * collection has no counterpart and is listed as such — an app that has no token for a 216 sidebar
 * hard-codes it in the layout, which is the gap DS-2 closes.
 */
const theme = readFileSync(join(repo, "app", "src", "theme.css"), "utf8");
const themeInline =
  readBlocks(theme, "@theme inline").at(0) ?? new Map<string, string>();
const radius = (name: string) =>
  resolveValue(themeInline.get(`--radius-${name}`) ?? "", [themeInline]);

const appMeasures: Record<string, { value: number; source: string }> = {
  "radius/xs": {
    value: Number.parseFloat(radius("xs") ?? "NaN"),
    source: "theme.css --radius-xs",
  },
  "radius/sm": {
    value: Number.parseFloat(radius("sm") ?? "NaN"),
    source: "theme.css --radius-sm",
  },
  "radius/md": {
    value: Number.parseFloat(radius("md") ?? "NaN"),
    source: "theme.css --radius-md",
  },
  "radius/lg": {
    value: Number.parseFloat(radius("lg") ?? "NaN"),
    source: "theme.css --radius-lg",
  },
  "radius/xl": {
    value: Number.parseFloat(radius("xl") ?? "NaN"),
    source: "theme.css --radius-xl",
  },
  "size/control-sm": { value: 28, source: "button.tsx size=sm h-7" },
  "size/control-md": { value: 32, source: "button.tsx size=default h-8" },
  "size/control-lg": { value: 36, source: "button.tsx size=lg h-9" },
  "size/control-xl": { value: 44, source: "button.tsx size=xl h-11" },
  "size/icon-sm": { value: 14, source: "ícones 14 no app (README: 14/16/20)" },
  "size/icon-md": { value: 16, source: "ícones 16 no app" },
  "size/icon-lg": { value: 20, source: "ícones 20 no app" },
  "radius/full": {
    value: 999,
    source: "rounded-full (9999 no Tailwind; o Figma arredonda)",
  },
  "space/0": { value: 0, source: "Tailwind p-0 (grade de 4)" },
  "space/2": { value: 2, source: "Tailwind p-0.5 (grade de 4)" },
  "space/4": { value: 4, source: "Tailwind p-1 (grade de 4)" },
  "space/6": { value: 6, source: "Tailwind p-1.5 (grade de 4)" },
  "space/8": { value: 8, source: "Tailwind p-2 (grade de 4)" },
  "space/12": { value: 12, source: "Tailwind p-3 (grade de 4)" },
  "space/16": { value: 16, source: "Tailwind p-4 (grade de 4)" },
  "space/20": { value: 20, source: "Tailwind p-5 (grade de 4)" },
  "space/24": { value: 24, source: "Tailwind p-6 (grade de 4)" },
  "space/32": { value: 32, source: "Tailwind p-8 (grade de 4)" },
  "space/40": { value: 40, source: "Tailwind p-10 (grade de 4)" },
  "space/48": { value: 48, source: "Tailwind p-12 (grade de 4)" },
  "space/64": { value: 64, source: "Tailwind p-16 (grade de 4)" },
  "layout/sidebar": {
    value: 216,
    source: "app-frame.tsx w-[216px] (sem token)",
  },
  "layout/narrow": { value: 768, source: "page-parts max-w-3xl (sem token)" },
  "layout/mobile-topbar": {
    value: 52,
    source: "app-frame.tsx h-[52px] (sem token)",
  },
  "layout/gutter-desktop": {
    value: 32,
    source: "page-parts COLUMN_GUTTER px-8 (sem token)",
  },
  "layout/gutter-mobile": {
    value: 16,
    source: "page-parts COLUMN_GUTTER px-4 (sem token)",
  },
};

/** Figma says 48; the README says the page bar is 56. Nothing in the app is both, so it is a finding. */
const CONFLICTS: Record<string, string> = {
  "layout/toolbar": "Figma 48 x README 56 (Barra da página)",
  "layout/header": "Figma 64: não usado por nenhuma shell medida",
  "layout/tabstrip": "Figma 36: a faixa de abas não existe no app atual",
  "layout/mobile-tabbar": "Figma 56: barra de abas do 390, não medida no app",
};

const measureRows = Object.keys(tokens.measures).map((token) => {
  const known = appMeasures[token];
  const conflict = CONFLICTS[token];
  return {
    token,
    figma: tokens.measures[token],
    app: known?.value ?? null,
    source: conflict ?? known?.source ?? "sem equivalente no app",
    state:
      conflict !== undefined
        ? "conflito"
        : known === undefined
          ? "só no Figma"
          : known.value === tokens.measures[token]
            ? "igual"
            : "diferente",
  };
});

const lines: string[] = [];
lines.push("# Tokens: Figma x app", "");
lines.push(
  `Fonte: \`brutos/figma-variables.dtcg.json\` (Figma 54gSmUgqFan00emkrESXTN, ${Object.keys(tokens.colors).length} cores e ${Object.keys(tokens.measures).length} medidas) contra \`app/src/styles/app-look.css\` e \`app/src/theme.css\` em f577e50de.`,
  "",
  "## Cores",
  "",
  "| Situação | Claro | Escuro |",
  "|---|---|---|",
  `| iguais | ${count("igual", "light")} | ${count("igual", "dark")} |`,
  `| diferentes | ${count("diferente", "light")} | ${count("diferente", "dark")} |`,
  `| faltando no app | ${count("faltando no app", "light")} | ${count("faltando no app", "dark")} |`,
  "",
  `Iguais nos dois temas: ${equal.length}. Diferentes nos dois: ${bothDifferent.length}. Diferentes em um só: ${oneTheme.length}. Faltando: ${missing.length}.`,
  "",
);

if (bothDifferent.length || oneTheme.length) {
  lines.push(
    "### Diferentes (distância em sRGB, 0–441)",
    "",
    "| Token | Claro Figma | Claro app | Δ | Escuro Figma | Escuro app | Δ |",
    "|---|---|---|---|---|---|---|",
  );
  for (const row of [...bothDifferent, ...oneTheme]) {
    lines.push(
      `| \`${row.token}\` | ${row.light.figma} | ${row.light.state === "igual" ? `igual (${row.light.hex})` : `${row.light.hex ?? row.light.app} (Δ ${row.light.delta ?? "—"})`} | ${row.light.delta ?? "—"} | ${row.dark.figma} | ${row.dark.state === "igual" ? `igual (${row.dark.hex})` : `${row.dark.hex ?? row.dark.app} (Δ ${row.dark.delta ?? "—"})`} | ${row.dark.delta ?? "—"} |`,
    );
  }
  lines.push("");
}

if (missing.length) {
  lines.push(
    "### Faltando no app",
    "",
    "| Token | Claro | Escuro |",
    "|---|---|---|",
  );
  for (const row of missing) {
    lines.push(`| \`${row.token}\` | ${row.light.figma} | ${row.dark.figma} |`);
  }
  lines.push("");
}

lines.push(
  `### Só no app (${extra.length})`,
  "",
  extra.map((name) => `\`${name}\``).join(", "),
  "",
);

lines.push(
  "## Medidas",
  "",
  "| Token | Figma | App | Onde | Situação |",
  "|---|---|---|---|---|",
);
for (const row of measureRows) {
  lines.push(
    `| \`${row.token}\` | ${row.figma} | ${row.app ?? "—"} | ${row.source} | ${row.state} |`,
  );
}
lines.push("");

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "tokens-comparison.md"), lines.join("\n"));
writeFileSync(
  join(outDir, "tokens-comparison.json"),
  `${JSON.stringify({ rows, extra: sortKeys(Object.fromEntries(extra.map((name) => [name, true]))), measures: measureRows }, null, 2)}\n`,
);

console.log(
  `cores: ${equal.length} iguais nos dois temas, ${bothDifferent.length} diferentes nos dois, ` +
    `${oneTheme.length} diferentes em um, ${missing.length} faltando; ${extra.length} só no app`,
);
console.log(
  `medidas: ${measureRows.filter((row) => row.state === "igual").length} iguais, ` +
    `${measureRows.filter((row) => row.state === "diferente").length} diferentes, ` +
    `${measureRows.filter((row) => row.state === "só no Figma").length} só no Figma`,
);
console.log(join(outDir, "tokens-comparison.md"));
