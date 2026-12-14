/**
 * Reading and writing the design tokens, with no dependencies.
 *
 * Three inputs meet here, and the names are what ties them:
 * - the Figma export (`brutos/figma-variables.dtcg.json`, W3C DTCG, written by `figma_export_tokens`);
 * - the app's CSS (`app/src/styles/app-look.css` + `app/src/theme.css`), where a token is a custom
 *   property that is either a literal or an alias to another custom property;
 * - the generated block (`app/src/styles/figma-tokens.css`).
 *
 * Figma writes `bg/canvas`; the app writes `--bg-canvas`. The mapping is the slash, and that is the
 * whole contract: no hand table to drift.
 */

import { readFileSync } from "node:fs";

export type Tokens = {
  /** `bg/canvas` -> `{ light, dark }` as `#rrggbb` or `#rrggbbaa`. */
  colors: Record<string, { light: string; dark: string }>;
  /** `space/4` -> `4`, `radius/lg` -> `12`, unitless px. */
  measures: Record<string, number>;
};

export type FigmaExport = {
  colors: Record<string, { light: string; dark: string }>;
  measures: Record<string, number>;
  /** Collections in the order Figma lists them, for the header of the generated file. */
  collections: string[];
};

type Variables = Map<string, string>;

/** Slices the declarations of the blocks whose selector contains `selector`. */
export function readBlocks(css: string, selector: string): Variables[] {
  const blocks: Variables[] = [];
  const pattern = new RegExp(
    `(^|\\n)[^{}]*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^{}]*\\{`,
    "g",
  );
  for (const match of css.matchAll(pattern)) {
    const start = (match.index ?? 0) + match[0].length;
    const end = css.indexOf("}", start);
    if (end === -1) continue;
    const block: Variables = new Map();
    for (const line of css.slice(start, end).split("\n")) {
      const declaration = /^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/i.exec(line);
      if (declaration) block.set(declaration[1], declaration[2].trim());
    }
    blocks.push(block);
  }
  return blocks;
}

/** All `--name: value` declarations of a stylesheet, last wins. */
export function readAll(css: string): Variables {
  const all: Variables = new Map();
  for (const match of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    all.set(match[1], match[2].trim());
  }
  return all;
}

function lookup(name: string, scopes: Variables[]): string | undefined {
  for (const scope of scopes) {
    const found = scope.get(name);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * Follows `var(--x, fallback)` until a literal comes out. `undefined` when the chain leaves the
 * declarations we were given — a real hole, reported as missing rather than guessed.
 */
export function resolveValue(
  value: string,
  scopes: Variables[],
  seen: string[] = [],
): string | undefined {
  const trimmed = value.trim();
  const alias = /^var\(\s*(--[a-z0-9-]+)\s*(?:,\s*([^)]*))?\)$/i.exec(trimmed);
  if (alias) {
    const [, name, fallback] = alias;
    if (seen.includes(name)) return undefined;
    const next = lookup(name, scopes);
    if (next === undefined) return fallback?.trim();
    return resolveValue(next, scopes, [...seen, name]);
  }
  return trimmed;
}

/** `var(--a) var(--b)` and friends: every alias replaced by its literal. */
export function resolveChain(value: string, scopes: Variables[]): string {
  return value.replace(
    /var\(\s*(--[a-z0-9-]+)\s*(?:,\s*([^)]*))?\)/gi,
    (_, name, fallback) => {
      const next = lookup(name, scopes);
      if (next === undefined) return fallback?.trim() ?? "";
      return resolveChain(next, scopes);
    },
  );
}

/* ---------------------------------------------------------------------------------------------
 * Colour, from any notation the app writes to `#rrggbbaa`.
 * The OKLCH conversion is Björn Ottosson's, the one every browser implements.
 * ------------------------------------------------------------------------------------------- */

type Rgba = { r: number; g: number; b: number; a: number };

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function gamma(linear: number): number {
  const v = clamp01(linear);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
}

function oklchToRgba(l: number, c: number, hDeg: number, a: number): Rgba {
  const h = (hDeg * Math.PI) / 180;
  const A = c * Math.cos(h);
  const B = c * Math.sin(h);
  const l_ = (l + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m_ = (l - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s_ = (l - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return {
    r: gamma(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_),
    g: gamma(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_),
    b: gamma(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_),
    a,
  };
}

function hue(token: string): number {
  if (token.endsWith("deg")) return Number.parseFloat(token);
  if (token.endsWith("rad")) return (Number.parseFloat(token) * 180) / Math.PI;
  if (token.endsWith("turn")) return Number.parseFloat(token) * 360;
  return Number.parseFloat(token);
}

function alphaOf(
  token: string | undefined,
  percentage: string | undefined,
): number {
  if (percentage) return clamp01(Number.parseFloat(percentage) / 100);
  if (!token) return 1;
  const value = Number.parseFloat(token);
  return clamp01(value > 1 ? value / 100 : value);
}

/** Parses the colour notations this repo writes into 8-bit channels. */
export function parseColor(input: string): Rgba | undefined {
  const value = input.trim().toLowerCase();
  if (value === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (value === "black") return { r: 0, g: 0, b: 0, a: 1 };
  if (value === "white") return { r: 255, g: 255, b: 255, a: 1 };

  const hex = /^#([0-9a-f]{3,8})$/.exec(value);
  if (hex) {
    const digits = hex[1];
    const expand = (pair: string) =>
      Number.parseInt(pair.length === 1 ? pair + pair : pair, 16);
    if (digits.length === 3 || digits.length === 4) {
      const [r, g, b, a] = [...digits].map(expand);
      return { r, g, b, a: a === undefined ? 1 : a / 255 };
    }
    if (digits.length === 6 || digits.length === 8) {
      return {
        r: expand(digits.slice(0, 2)),
        g: expand(digits.slice(2, 4)),
        b: expand(digits.slice(4, 6)),
        a: digits.length === 8 ? expand(digits.slice(6, 8)) / 255 : 1,
      };
    }
    return undefined;
  }

  const fn = /^(rgba?|oklch|oklab)\(([^)]*)\)$/.exec(value);
  if (!fn) return undefined;
  const [, name, body] = fn;
  const [channelsPart, alphaPart] = body.split("/");
  const channels = channelsPart.trim().split(/\s+/);
  const [alphaToken, alphaPercentage] = (alphaPart ?? "").trim().split(/\s+/);

  if (name === "rgba" || name === "rgb") {
    const [r, g, b, a] = channels;
    const channel = (token: string) =>
      token.endsWith("%")
        ? (Number.parseFloat(token) * 255) / 100
        : Number.parseFloat(token);
    return {
      r: channel(r),
      g: channel(g),
      b: channel(b),
      a: alphaOf(alphaToken ?? a, alphaPercentage),
    };
  }

  if (name === "oklab") {
    const [l, a, b] = channels.map(Number.parseFloat);
    const lightness = (l ?? 0) * 100;
    const c = Math.hypot(a ?? 0, b ?? 0);
    const h = (Math.atan2(b ?? 0, a ?? 0) * 180) / Math.PI;
    return oklchToRgba(
      lightness / 100,
      c,
      h,
      alphaOf(alphaToken, alphaPercentage),
    );
  }

  const [l, c, hToken] = channels;
  return oklchToRgba(
    Number.parseFloat(l) / (l.endsWith("%") ? 100 : 1),
    Number.parseFloat(c),
    hToken ? hue(hToken) : 0,
    alphaOf(alphaToken, alphaPercentage),
  );
}

function hex2(value: number): string {
  return Math.round(Math.min(255, Math.max(0, value)))
    .toString(16)
    .padStart(2, "0");
}

/** `#rrggbb`, or `#rrggbbaa` when not opaque — the notation Figma's export uses. */
export function toHex(input: string): string | undefined {
  const color = parseColor(input);
  if (!color) return undefined;
  const base = `#${hex2(color.r)}${hex2(color.g)}${hex2(color.b)}`;
  return color.a >= 1 ? base : `${base}${hex2(color.a * 255)}`;
}

/** Distance in sRGB, for a report that says how far two colours are. */
export function distance(a: string, b: string): number {
  const first = parseColor(a);
  const second = parseColor(b);
  if (!first || !second) return Number.NaN;
  return (
    Math.round(
      Math.hypot(first.r - second.r, first.g - second.g, first.b - second.b) *
        10,
    ) / 10
  );
}

/* ---------------------------------------------------------------------------------------------
 * The Figma export.
 * ------------------------------------------------------------------------------------------- */

type DtcgNode = {
  $type?: string;
  $value?: unknown;
  $description?: string;
  [key: string]: unknown;
};

function walkDtcg(
  node: DtcgNode,
  path: string[],
  out: Array<[string, DtcgNode]>,
): void {
  if (typeof node === "object" && node !== null && "$value" in node) {
    out.push([path.join("/"), node]);
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith("$")) continue;
    walkDtcg(value as DtcgNode, [...path, key], out);
  }
}

/** Collections come out as `turno-claro`, `turno-escuro`, `turno-medidas` (the export's slugs). */
export function readFigmaExport(path: string): FigmaExport {
  const file = JSON.parse(readFileSync(path, "utf8")) as Record<
    string,
    unknown
  >;
  const collections = Object.keys(file).filter((key) => !key.startsWith("$"));
  const colors: FigmaExport["colors"] = {};
  const measures: FigmaExport["measures"] = {};

  for (const collection of collections) {
    const nodes: Array<[string, DtcgNode]> = [];
    walkDtcg(file[collection] as DtcgNode, [], nodes);
    const dark = collection.includes("escuro");
    for (const [name, node] of nodes) {
      const value = node.$value;
      if (node.$type === "color" && typeof value === "string") {
        const hex = toHex(value);
        if (!hex) continue;
        colors[name] ??= { light: "", dark: "" };
        if (dark) colors[name].dark = hex;
        else colors[name].light = hex;
      } else if (node.$type === "dimension") {
        const number =
          typeof value === "number"
            ? value
            : typeof value === "object" && value !== null && "value" in value
              ? Number((value as { value: number }).value)
              : Number.parseFloat(String(value));
        if (Number.isFinite(number)) measures[name] = number;
      }
    }
  }

  return {
    colors: sortKeys(colors),
    measures: sortKeys(measures),
    collections,
  };
}

export function sortKeys<T>(input: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(input).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/* ---------------------------------------------------------------------------------------------
 * The app's own tokens, resolved to literals.
 * ------------------------------------------------------------------------------------------- */

export type AppTokens = {
  light: Map<string, string>;
  dark: Map<string, string>;
};

/**
 * `app-look.css` carries the theme's values and `theme.css` the shadcn set they alias; the light
 * scope is `:root` and the dark one `.dark`. Both files are read together so a chain that crosses
 * them still resolves.
 */
export function readAppTokens(
  appLookPath: string,
  themePath: string,
): AppTokens {
  const appLook = readFileSync(appLookPath, "utf8");
  const theme = readFileSync(themePath, "utf8");
  const lightRoot = readBlocks(appLook, ":root").at(0) ?? new Map();
  const lightTheme = readBlocks(theme, ":root").at(0) ?? new Map();
  const darkRoot = readBlocks(appLook, ".dark").at(0) ?? new Map();
  const darkTheme = readBlocks(theme, ".dark").at(0) ?? new Map();

  const scopesForLight = [lightRoot, lightTheme];
  const scopesForDark = [darkRoot, lightRoot, darkTheme, lightTheme];

  const resolveAll = (scopes: Variables[], own: Variables) => {
    const out = new Map<string, string>();
    for (const name of new Set([...own.keys()])) {
      const raw = own.get(name);
      if (!raw) continue;
      const resolved = resolveValue(raw, scopes);
      if (resolved) out.set(name, resolved);
    }
    return out;
  };

  return {
    light: resolveAll(scopesForLight, new Map([...lightTheme, ...lightRoot])),
    dark: resolveAll(scopesForDark, new Map([...darkTheme, ...darkRoot])),
  };
}

/** `bg/canvas` -> `--bg-canvas`; the only mapping the repo needs. */
export function cssName(token: string): string {
  return `--${token.replace(/\//g, "-")}`;
}

/** Reads a CSS block straight into a name -> literal map, following var() chains inside it. */
export function resolveDeclarations(
  css: string,
  selector: string,
): Map<string, string> {
  const own = readBlocks(css, selector).at(0) ?? new Map<string, string>();
  const out = new Map<string, string>();
  for (const [name, raw] of own) {
    const resolved = resolveValue(raw, [own]);
    if (resolved) out.set(name, resolved);
  }
  return out;
}
