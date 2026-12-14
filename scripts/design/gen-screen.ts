/**
 * Figma tree -> JSX, the pilot's code generator.
 *
 *   bun scripts/design/gen-screen.ts            # writes the screen, the i18n keys and the warnings
 *   bun scripts/design/gen-screen.ts --check     # same, but fails if the files on disk would change
 *
 * Inputs, all versioned:
 * - `screens/tarefas-390.tree.json` — the frame's tree, as `figma_execute` exported it (read-only);
 * - `screens/tarefas-390.strings.json` — the frame's pt-BR copy and the English key each string
 *   becomes; a string with no key stops the generation instead of leaking Portuguese into the code;
 * - `components.map.json` — the diagram -> app contract: component, props, slots, icons, colours.
 *
 * What it refuses to do, on purpose:
 * - write a hex, a font size or a radius as a literal: every value must resolve to a token of the
 *   design system, and an unresolved one becomes a warning, never a magic number;
 * - copy an unmapped component: a component set with no entry becomes a warning and an empty box.
 */

import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dir;
const repo = join(here, "..", "..");

type Node = {
  n: string;
  t: "FRAME" | "TEXT" | "INSTANCE";
  w: number;
  h: number;
  hidden?: number;
  lm?: "HORIZONTAL" | "VERTICAL";
  gap?: number;
  pad?: [number, number, number, number];
  pa?: string;
  ca?: string;
  sh?: string;
  sv?: string;
  r?: number;
  f?: string;
  s?: string;
  sw?: number;
  ch?: string;
  fs?: number;
  fw?: number | string;
  lh?: number;
  ls?: number;
  ta?: string;
  set?: string;
  var?: string;
  abs?: [number, number];
  c?: Node[];
};

type MapEntry = {
  kind: "component" | "container" | "inline" | "plain";
  status: string;
  /** Which edge the hairline belongs to ("b", "t"): a full-bleed bar draws no side borders. */
  borderSides?: string;
  import: { module: string; name: string } | null;
  props?: Record<
    string,
    {
      from?: string;
      map?: Record<string, string>;
      fallback?: string | null;
      equals?: string;
    }
  >;
  slot?: Record<string, string | boolean>;
  diffs?: string[];
};

type ComponentMap = {
  pieces: Record<string, MapEntry>;
  icons: Record<string, string>;
  fills: Record<string, string>;
  textColors: Record<string, string>;
  borderColors: Record<string, string>;
  radius: Record<string, string>;
};

type Strings = { data: string[]; keys: Record<string, string> };

const tree = JSON.parse(
  readFileSync(join(here, "screens", "tarefas-390.tree.json"), "utf8"),
) as {
  tree: Node;
  stats: { containers: number; autoLayout: number; notAutoLayout: number };
};
const map = JSON.parse(
  readFileSync(join(here, "components.map.json"), "utf8"),
) as ComponentMap;
const strings = JSON.parse(
  readFileSync(join(here, "screens", "tarefas-390.strings.json"), "utf8"),
) as Strings;
const ptBR = JSON.parse(
  readFileSync(
    join(repo, "app", "src", "i18n", "locales", "pt-BR.json"),
    "utf8",
  ),
) as Record<string, string>;

const warnings: string[] = [];
const usedImports = new Set<string>();
const usedIcons = new Set<string>();
const usedKeys = new Set<string>();
const newKeys: Record<string, string> = {};

/* ---------------------------------------------------------------------------------------------
 * Tokens. Every value the tree carries is looked up here; nothing is emitted as a literal.
 * ------------------------------------------------------------------------------------------- */

const space = (px: number): string | undefined => {
  const step = px / 4;
  if (Number.isInteger(step)) return String(step);
  if (step === 0.5) return "0.5";
  if (step === 1.5) return "1.5";
  return undefined;
};

function gapClass(px: number, where: string): string {
  const step = space(px);
  if (step === undefined) {
    warnings.push(`gap ${px}px sem passo na grade de 4 (${where})`);
    return "";
  }
  return `gap-${step}`;
}

function paddingClasses(
  pad: [number, number, number, number],
  where: string,
): string {
  const [top, right, bottom, left] = pad;
  const step = (value: number, side: string): string | undefined => {
    if (value === 0) return undefined;
    const found = space(value);
    if (found === undefined) {
      warnings.push(
        `padding ${side} ${value}px sem passo na grade de 4 (${where})`,
      );
      return undefined;
    }
    return found;
  };
  if (top === right && right === bottom && bottom === left) {
    const one = step(top, "p");
    return one ? `p-${one}` : "";
  }
  if (top === bottom && left === right) {
    const y = step(top, "y");
    const x = step(left, "x");
    return [y ? `py-${y}` : "", x ? `px-${x}` : ""].filter(Boolean).join(" ");
  }
  return (
    [
      ["pt", top],
      ["pr", right],
      ["pb", bottom],
      ["pl", left],
    ] as const
  )
    .map(([side, value]) => {
      const found = step(value, side);
      return found ? `${side}-${found}` : "";
    })
    .filter(Boolean)
    .join(" ");
}

function fillClass(hex: string, where: string): string {
  const token = map.fills[hex.toLowerCase()];
  if (!token) {
    warnings.push(`fundo ${hex} sem token (${where})`);
    return "";
  }
  return `bg-${token}`;
}

function textColorClass(hex: string, where: string): string {
  const token = map.textColors[hex.toLowerCase()];
  if (!token) {
    warnings.push(`cor de texto ${hex} sem token (${where})`);
    return "";
  }
  return `text-${token}`;
}

function borderClass(hex: string, where: string, sides?: string): string {
  const token = map.borderColors[hex.toLowerCase()];
  if (!token) {
    warnings.push(`borda ${hex} sem token (${where})`);
    return "";
  }
  return sides ? `border-${sides} border-${token}` : `border border-${token}`;
}

const TEXT_STYLES: Record<string, string> = {
  "11-500": "text-caption-micro",
  "12-400": "text-caption",
  "12-500": "text-label-small",
  "13-400": "text-body-small",
  "13-500": "text-label",
  "14-400": "text-body",
  "14-500": "text-title-item",
  "15-600": "text-title-section",
  "20-600": "text-title-page-mobile",
  "22-600": "text-title-page",
  "28-600": "text-title-display",
};

function textStyle(node: Node): string {
  const key = `${node.fs}-${node.fw}`;
  const style = TEXT_STYLES[key];
  if (!style) {
    warnings.push(
      `texto ${node.fs}px/${node.fw} fora da escala (${node.n}: ${node.ch})`,
    );
    return "text-body";
  }
  return style;
}

/* ---------------------------------------------------------------------------------------------
 * Copy. A string with no key is an error: it would put Portuguese inside `t()`.
 * ------------------------------------------------------------------------------------------- */

const missing = new Set<string>();
const dataTexts = new Set(strings.data);

function copy(text: string): string {
  if (dataTexts.has(text)) return JSON.stringify(text);
  const key = strings.keys[text];
  if (key === undefined) {
    missing.add(text);
    return JSON.stringify(text);
  }
  usedKeys.add(key);
  if (ptBR[key] === undefined) newKeys[key] = text;
  else if (ptBR[key] !== text) {
    warnings.push(
      `a chave "${key}" já diz "${ptBR[key]}" e o quadro diz "${text}"`,
    );
  }
  return `t(${JSON.stringify(key)})`;
}

/* ---------------------------------------------------------------------------------------------
 * Components.
 * ------------------------------------------------------------------------------------------- */

function variantProps(node: Node): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (node.var ?? "").split(",")) {
    const [name, value] = pair.split("=").map((part) => part.trim());
    if (name && value) out[name] = value;
  }
  return out;
}

function firstText(node: Node): Node | undefined {
  if (node.t === "TEXT") return node;
  for (const child of node.c ?? []) {
    const found = firstText(child);
    if (found) return found;
  }
  return undefined;
}

function iconChild(node: Node): Node | undefined {
  return (node.c ?? []).find(
    (child) => child.t === "INSTANCE" && child.set?.startsWith("ícone/"),
  );
}

function icon(node: Node, size: number): string {
  const name = map.icons[node.set ?? ""];
  if (!name) {
    warnings.push(`ícone ${node.set} sem nome Tabler no mapa`);
    return "";
  }
  usedIcons.add(name);
  const sizeClass =
    ["size-3.5", "size-4", "size-5"][[14, 16, 20].indexOf(size)] ?? "size-4";
  return `<${name} className="${sizeClass}" stroke={1.5} aria-hidden="true" />`;
}

function propsFor(entry: MapEntry, node: Node): string[] {
  const variants = variantProps(node);
  const attributes: string[] = [];
  for (const [prop, rule] of Object.entries(entry.props ?? {})) {
    if (rule.equals !== undefined) {
      const matches = rule.from ? variants[rule.from] === rule.equals : false;
      if (matches) attributes.push(prop);
      continue;
    }
    const raw = rule.from ? variants[rule.from] : undefined;
    const value = raw !== undefined ? rule.map?.[raw] : undefined;
    if (rule.fallback && value === undefined && raw !== undefined) {
      warnings.push(`variante ${prop}="${raw}" sem mapa em ${node.set}`);
    }
    const chosen = value ?? rule.fallback;
    if (chosen === undefined || chosen === null) continue;
    attributes.push(`${prop}="${chosen}"`);
  }
  return attributes;
}

function sizeClasses(node: Node, parent: Node | undefined): string {
  const parts: string[] = [];
  const inRow = parent?.lm === "HORIZONTAL";
  const inColumn = parent?.lm === "VERTICAL";
  if (node.sh === "FILL") {
    if (inRow) parts.push("flex-1 min-w-0");
    else parts.push("self-stretch");
  } else if (node.sh === "FIXED") {
    parts.push(`w-[${node.w}px]`);
  }
  if (parent && overflows(parent) && node.sh !== "FILL") parts.push("shrink-0");
  if (node.sv === "FIXED" && !parent) parts.push(`h-[${node.h}px]`);
  else if (node.sv === "FIXED" && parent) parts.push(`h-[${node.h}px]`);
  else if (node.sv === "FILL" && inColumn) parts.push("flex-1");
  return parts.join(" ");
}

/** A component already owns its height; only the width comes from the diagram. */
function componentSizeClasses(node: Node, parent: Node | undefined): string {
  if (node.sh === "FILL")
    return parent?.lm === "HORIZONTAL" ? "flex-1 min-w-0" : "self-stretch";
  return "";
}

/** True when a row's children are wider than the row, which is the board's horizontal scroll. */
function overflows(node: Node): boolean {
  if (node.lm !== "HORIZONTAL" || !node.c?.length) return false;
  if (node.c.some((child) => child.sh === "FILL")) return false;
  const width =
    node.c.reduce((sum, child) => sum + child.w, 0) +
    (node.gap ?? 0) * (node.c.length - 1);
  const padding = (node.pad?.[1] ?? 0) + (node.pad?.[3] ?? 0);
  return width + padding > node.w;
}

/**
 * The child that takes the leftover width. Figma draws a filling text as a wide box, so a text
 * whose box is almost exactly what the siblings leave becomes `flex-1` — that is how "Código"
 * pushes the badge right and how the count pushes the column's button to the edge.
 */
function fillerChildren(node: Node): Set<Node> {
  const fillers = new Set<Node>();
  // Only a row distributes width; in a column "filling" would stretch the text and uncentre it.
  if (!node.c?.length || node.lm !== "HORIZONTAL") return fillers;
  const inner = (node.pad ? node.w - node.pad[1] - node.pad[3] : node.w) - 0;
  const others = node.c.reduce((sum, child) => sum + child.w, 0);
  const gaps = (node.gap ?? 0) * (node.c.length - 1);
  let chosen: Node | undefined;
  const centered = node.pa === "CENTER";
  if (!centered) {
    for (const child of node.c) {
      if (child.t !== "TEXT") continue;
      const left = inner - (others - child.w) - gaps;
      if (child.w >= left - 1 && (!chosen || child.w > chosen.w))
        chosen = child;
    }
  }
  if (chosen) fillers.add(chosen);
  else if (!centered && node.c.length === 1 && node.c[0].t === "TEXT")
    fillers.add(node.c[0]);
  return fillers;
}

/** A component that wraps children needs the instance's own layout inside it. */
function layoutClasses(node: Node): string {
  if (!node.lm) return "";
  const parts = ["flex", node.lm === "VERTICAL" ? "flex-col" : "flex-row"];
  if (node.gap) parts.push(gapClass(node.gap, node.n));
  if (node.pa === "CENTER") parts.push("justify-center");
  if (node.pa === "MAX") parts.push("justify-end");
  if (node.pa === "SPACE_BETWEEN") parts.push("justify-between");
  if (node.ca === "CENTER") parts.push("items-center");
  if (node.ca === "MAX") parts.push("items-end");
  return parts.join(" ");
}

function frameClasses(
  node: Node,
  parent: Node | undefined,
  sides?: string,
): string {
  const parts: string[] = [];
  if (node.lm) {
    parts.push("flex", node.lm === "VERTICAL" ? "flex-col" : "flex-row");
    if (node.pa === "CENTER") parts.push("justify-center");
    if (node.pa === "MAX") parts.push("justify-end");
    if (node.pa === "SPACE_BETWEEN") parts.push("justify-between");
    if (node.ca === "CENTER") parts.push("items-center");
    if (node.ca === "MAX") parts.push("items-end");
    if (node.gap) parts.push(gapClass(node.gap, node.n));
    if (node.pad) parts.push(paddingClasses(node.pad, node.n));
  }
  if (node.r && map.radius[String(node.r)])
    parts.push(map.radius[String(node.r)]);
  else if (node.r) warnings.push(`raio ${node.r} sem token (${node.n})`);
  if (node.f) parts.push(fillClass(node.f, node.n));
  if (node.s) parts.push(borderClass(node.s, node.n, sides));
  if (overflows(node)) parts.push("overflow-x-auto");
  parts.push(sizeClasses(node, parent));
  return parts.filter(Boolean).join(" ");
}

/* ---------------------------------------------------------------------------------------------
 * Emission.
 * ------------------------------------------------------------------------------------------- */

function emit(
  node: Node,
  depth: number,
  parent?: Node,
  filler = false,
): string[] {
  const indent = "  ".repeat(depth);
  if (node.hidden) return [];

  if (node.t === "TEXT") {
    const classes = [
      textStyle(node),
      textColorClass(node.f ?? "#1b1b1b", node.n),
      filler
        ? parent?.lm === "VERTICAL"
          ? "self-stretch"
          : "flex-1 min-w-0"
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    return [
      `${indent}<span className="${classes}">{${copy(node.ch ?? "")}}</span>`,
    ];
  }

  if (node.t === "INSTANCE") {
    if (node.set?.startsWith("ícone/")) {
      const glyph = icon(node, node.w);
      if (!glyph) return [];
      return [
        `${indent}<span className="flex shrink-0 text-icon-default">${glyph}</span>`,
      ];
    }
    const entry = map.pieces[node.set ?? ""];
    if (!entry) {
      warnings.push(
        `componente sem mapa: ${node.set} (${node.n}) — não copiado`,
      );
      return [`${indent}{/* sem mapa: ${node.set} */}`];
    }
    return emitComponent(node, entry, depth, parent);
  }

  // A plain frame: structure only, every value a token.
  const fillers = fillerChildren(node);
  const children = (node.c ?? []).flatMap((child) =>
    emit(child, depth + 1, node, fillers.has(child)),
  );
  const classes = frameClasses(node, parent);
  if (!children.length) return [`${indent}<div className="${classes}" />`];
  return [
    `${indent}<div className="${classes}">`,
    ...children,
    `${indent}</div>`,
  ];
}

function emitComponent(
  node: Node,
  entry: MapEntry,
  depth: number,
  parent?: Node,
): string[] {
  const indent = "  ".repeat(depth);
  const attributes = propsFor(entry, node);
  const extra = componentSizeClasses(node, parent);
  if (extra) attributes.push(`className="${extra}"`);

  if (entry.kind === "plain") {
    const fillers = fillerChildren(node);
    const children = (node.c ?? []).flatMap((child) =>
      emit(child, depth + 1, node, fillers.has(child)),
    );
    const classes = frameClasses(node, parent, entry.borderSides);
    return [
      `${indent}<div className="${classes}">`,
      ...children,
      `${indent}</div>`,
    ];
  }

  if (entry.kind === "inline") {
    const label = firstText(node)?.ch ?? "";
    const box: Record<number, string> = {
      16: "size-4",
      20: "size-5",
      24: "size-6",
      28: "size-7",
      32: "size-8",
    };
    const classes = [
      "flex shrink-0 items-center justify-center",
      box[node.w] ?? "",
      componentSizeClasses(node, parent),
    ]
      .filter(Boolean)
      .join(" ");
    return [
      `${indent}<span className="${classes} rounded-full bg-chart-2 text-caption-micro text-text-inverse">`,
      `${indent}  {${copy(label)}}`,
      `${indent}</span>`,
    ];
  }

  const name = entry.import?.name;
  if (!name) {
    warnings.push(`peça ${node.set} sem import no mapa`);
    return [];
  }
  usedImports.add(`${entry.import?.module}|${name}`);

  if (entry.kind === "container") {
    const fillers = fillerChildren(node);
    const children = (node.c ?? []).flatMap((child) =>
      emit(child, depth + 2, node, fillers.has(child)),
    );
    const layout = layoutClasses(node);
    return [
      `${indent}<${name}${attributes.length ? ` ${attributes.join(" ")}` : ""}>`,
      `${indent}  <div className="${layout}">`,
      ...children,
      `${indent}  </div>`,
      `${indent}</${name}>`,
    ];
  }

  // A piece with a slot: icon + label, or a placeholder.
  const iconNode = iconChild(node);
  const labelNode = entry.slot?.placeholder
    ? (node.c ?? []).find(
        (child) => child.t === "TEXT" && child.n === entry.slot?.placeholder,
      )
    : firstText(node);

  const inner: string[] = [];
  if (iconNode) {
    const glyph = icon(iconNode, iconNode.w);
    if (entry.slot?.icon) inner.push(`${indent}  ${glyph}`);
  }

  if (entry.slot?.placeholder && labelNode) {
    const value = `placeholder={${copy(labelNode.ch ?? "")}}`;
    const input = `<${name} ${[...attributes, value].join(" ")} />`;
    if (!iconNode) return [`${indent}${input}`];
    return [
      `${indent}<div className="relative flex flex-1 items-center">`,
      `${indent}  <span className="pointer-events-none absolute left-2.5">`,
      `${indent}    ${icon(iconNode, iconNode.w)}`,
      `${indent}  </span>`,
      `${indent}  ${input.replace('className="', 'className="pl-8 ')}`,
      `${indent}</div>`,
    ];
  }

  if (labelNode && entry.slot?.label)
    inner.push(`${indent}  {${copy(labelNode.ch ?? "")}}`);
  else if (labelNode) {
    warnings.push(`${node.set}: texto "${labelNode.ch}" sem slot no mapa`);
  }

  return [
    `${indent}<${name}${attributes.length ? ` ${attributes.join(" ")}` : ""}>`,
    ...inner,
    `${indent}</${name}>`,
  ];
}

const body = emit(tree.tree, 2);

if (missing.size) {
  console.error("textos sem chave em screens/tarefas-390.strings.json:");
  for (const text of missing) console.error(`  ${JSON.stringify(text)}`);
  process.exit(1);
}

const imports: string[] = [];
const byModule = new Map<string, Set<string>>();
for (const entry of usedImports) {
  const [module, name] = entry.split("|");
  const names = byModule.get(module) ?? new Set<string>();
  names.add(name);
  byModule.set(module, names);
}
if (usedIcons.size) byModule.set("@tabler/icons-react", usedIcons);
byModule.set("react-i18next", new Set(["useTranslation"]));

for (const [module, names] of [...byModule].sort(([a], [b]) => {
  // Biome's import order: packages first, then the `@/` alias.
  const aliasA = a.startsWith("@/") ? 1 : 0;
  const aliasB = b.startsWith("@/") ? 1 : 0;
  if (aliasA !== aliasB) return aliasA - aliasB;
  return a < b ? -1 : 1;
})) {
  imports.push(`import { ${[...names].sort().join(", ")} } from "${module}";`);
}

const file = `/*
 * GENERATED FILE — do not edit by hand. bun scripts/design/gen-screen.ts
 *
 * The 390 frame of "Croquis · Tarefas" (Figma 2:15327 > Shell/Quadro 2:15033) as code: the
 * component sets the map knows become the app's own pieces, everything else is a frame drawn with
 * tokens. No hex, no font size and no radius is written as a number here.
 *
 * Not a page: the app's page brings the data, the router and the gestures. This is the drawing.
 */

${imports.join("\n")}

export function Tarefas390() {
  const { t } = useTranslation();
  return (
${body.join("\n")}
  );
}
`;

/*
 * The gate is the repo's Biome, so the generator runs it too: the file it writes is already the
 * file the linter accepts, and `--check` compares like with like.
 */
const outFile = join(repo, "scripts", "design", "preview", "tarefas-390.tsx");
const scratch = join(repo, "scripts", "design", "preview", ".generated.tsx");
writeFileSync(scratch, file);
const biome = Bun.spawnSync(
  [join(repo, "node_modules", ".bin", "biome"), "format", "--write", scratch],
  {
    cwd: repo,
    stdout: "ignore",
    stderr: "pipe",
  },
);
if (biome.exitCode !== 0) {
  console.error(biome.stderr.toString());
  process.exit(1);
}
const formatted = readFileSync(scratch, "utf8");
unlinkSync(scratch);
const i18nFile = join(here, "screens", "tarefas-390.i18n.json");
const warningsFile = join(here, "screens", "tarefas-390.warnings.txt");

const i18n = `${JSON.stringify(Object.fromEntries(Object.entries(newKeys).sort()), null, 2)}\n`;
const uniqueWarnings = [...new Set(warnings)];
const warningText = [
  `# Avisos da geração (${uniqueWarnings.length}, ${warnings.length} ocorrências)`,
  "",
  ...uniqueWarnings.map((warning) => `- ${warning}`),
  "",
  `# Auto Layout: ${tree.stats.autoLayout} de ${tree.stats.containers} contêineres (${Math.round(
    (tree.stats.autoLayout / tree.stats.containers) * 100,
  )}%)`,
  `# Camadas absolutas: ${tree.stats.notAutoLayout} (todas slots de ícone dentro de instâncias)`,
  "",
].join("\n");

if (Bun.argv.includes("--check")) {
  const current = readFileSync(outFile, "utf8");
  const currentI18n = readFileSync(i18nFile, "utf8");
  if (current !== formatted || currentI18n !== i18n) {
    console.error("a tela gerada está desatualizada; rode sem --check");
    process.exit(1);
  }
  console.log("a tela gerada está atualizada");
  process.exit(0);
}

writeFileSync(outFile, formatted);
writeFileSync(i18nFile, i18n);
writeFileSync(warningsFile, warningText);

console.log(`${outFile}: ${body.length} linhas de JSX`);
console.log(`${i18nFile}: ${Object.keys(newKeys).length} chaves novas`);
console.log(`${warningsFile}: ${warnings.length} avisos`);
