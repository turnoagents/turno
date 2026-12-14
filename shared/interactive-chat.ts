/**
 * Native interactive chat primitives (#798 Phase 1):
 * - Limits & truncation (chart points, Explorer controls, formulas, diagram nodes).
 * - Safe formula-driven Explorer evaluation engine (built on `shared/formula-eval.ts`, zero eval).
 * - Diagram source & SVG sanitizer (blocks scripts, event handlers, javascript: URLs, click directives).
 * - Plain-text + Markdown table fallback generator for non-interactive channels (Slack, Telegram, email).
 * - Converter from an interactive A2UI surface to a Live Page document (`POST /api/pages`).
 *
 * Adapted in part from:
 * - CopilotKit/OpenBot (MIT) commits 527c4024, ca5ccda0, 6d14a380, 2e2636c0, 6ee661ec, 27b0d2e5
 * - milind-soni/OpenMausBot (Apache-2.0) commit 8d0fccd92171fd50f734a5d6fd78faf05265dd1f
 */

import {
  evaluateFormula,
  MAX_FORMULA_LENGTH,
  validateFormulaSyntax,
} from "./formula-eval";

export const MAX_CHART_POINTS = 5_000;
export const MAX_EXPLORER_CONTROLS = 12;
export const MAX_EXPLORER_OUTPUTS = 12;
export const MAX_EXPLORER_STEPS = 200;
export const MAX_DIAGRAM_NODES = 100;
export const MAX_DIAGRAM_SOURCE_CHARS = 32_768;
export const MAX_MATH_FORMULA_CHARS = 512;
export { MAX_FORMULA_LENGTH };

// ---------------------------------------------------------------------------
// Chart limits & helpers
// ---------------------------------------------------------------------------

export type CappedChartResult<T> = {
  data: T[];
  truncated: boolean;
  originalCount: number;
  maxPoints: number;
};

/** Cap chart points to `MAX_CHART_POINTS`, preserving the newest/evenly-spaced head and flagging truncation. */
export function capChartData<T>(
  data: readonly T[],
  maxPoints = MAX_CHART_POINTS,
): CappedChartResult<T> {
  const limit = Math.max(1, Math.floor(maxPoints));
  if (data.length <= limit) {
    return {
      data: [...data],
      truncated: false,
      originalCount: data.length,
      maxPoints: limit,
    };
  }
  return {
    data: data.slice(0, limit),
    truncated: true,
    originalCount: data.length,
    maxPoints: limit,
  };
}

const CURRENCY_UNIT_MAP: Record<string, string> = {
  R$: "BRL",
  US$: "USD",
  $: "USD",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
};

/** Map a common currency symbol unit (e.g. `R$`, `$`, `€`) to its ISO-4217 currency code. */
export function currencyFromUnit(unit: string | undefined): string | undefined {
  const trimmed = unit?.trim();
  if (!trimmed) return undefined;
  return CURRENCY_UNIT_MAP[trimmed];
}

/** Attach a unit the way the language writes it: 12%, 10 anos. */
function withUnit(formatted: string, unit: string | undefined): string {
  const trimmed = unit?.trim();
  if (!trimmed) return formatted;
  if (trimmed === "%") return `${formatted}%`;
  if (/^(R\$|US\$|\$|€|£|¥)$/.test(trimmed)) return `${trimmed} ${formatted}`;
  return `${formatted} ${trimmed}`;
}

/** Format a numeric value with `Intl.NumberFormat` in the person's locale (pt-BR or en). */
export function formatInteractiveNumber(
  value: number,
  options: {
    format?: "number" | "currency" | "percent" | "compact";
    currency?: string;
    decimals?: number;
    unit?: string;
    locale?: string;
  } = {},
): string {
  if (!Number.isFinite(value)) return "—";
  const locale = options.locale ?? "pt-BR";
  const unitCurrency = currencyFromUnit(options.unit);
  const format = options.format ?? (unitCurrency ? "currency" : "number");
  const defaultCurrencyDecimals = options.format === "currency" ? 2 : 0;
  const trailingUnit =
    format === "currency" && unitCurrency ? undefined : options.unit;
  try {
    let formatted: string;
    if (format === "currency") {
      const decimals = options.decimals ?? defaultCurrencyDecimals;
      formatted = new Intl.NumberFormat(locale, {
        style: "currency",
        currency:
          options.currency ??
          unitCurrency ??
          (locale.startsWith("pt") ? "BRL" : "USD"),
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      }).format(value);
    } else if (format === "percent") {
      const decimals = options.decimals ?? 1;
      formatted = new Intl.NumberFormat(locale, {
        style: "percent",
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      }).format(Math.abs(value) > 1.5 ? value / 100 : value);
    } else if (format === "compact") {
      formatted = new Intl.NumberFormat(locale, {
        notation: "compact",
        maximumFractionDigits: options.decimals ?? 1,
      }).format(value);
    } else {
      formatted = new Intl.NumberFormat(locale, {
        maximumFractionDigits: options.decimals ?? 2,
      }).format(value);
    }
    return withUnit(formatted, trailingUnit);
  } catch {
    const fixed = value.toFixed(options.decimals ?? 2);
    return withUnit(fixed, options.unit);
  }
}

/**
 * Compact, zero-cents axis tick formatter using `Intl.NumberFormat` in the person's locale.
 * Keeps full decimal precision for tooltips and tables (`formatInteractiveNumber`) while
 * preventing clipped currency labels on chart axes (e.g. "R$ 60 mil" in pt-BR, "R$60K" in en).
 */
export function formatAxisTick(
  value: number,
  options: {
    format?: "number" | "currency" | "percent" | "compact";
    currency?: string;
    unit?: string;
    locale?: string;
  } = {},
): string {
  if (!Number.isFinite(value)) return "—";
  const locale = options.locale ?? "pt-BR";
  const unitCurrency = currencyFromUnit(options.unit);
  const format = options.format ?? (unitCurrency ? "currency" : "number");
  const trailingUnit =
    format === "currency" && unitCurrency ? undefined : options.unit;
  try {
    if (format === "currency") {
      const currency =
        options.currency ??
        unitCurrency ??
        (locale.startsWith("pt") ? "BRL" : "USD");
      if (Math.abs(value) >= 1_000) {
        return new Intl.NumberFormat(locale, {
          style: "currency",
          currency,
          notation: "compact",
          maximumFractionDigits: 1,
        }).format(value);
      }
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      }).format(value);
    }
    if (format === "percent") {
      return new Intl.NumberFormat(locale, {
        style: "percent",
        maximumFractionDigits: 0,
      }).format(Math.abs(value) > 1.5 ? value / 100 : value);
    }
    if (format === "compact" || Math.abs(value) >= 10_000) {
      const formatted = new Intl.NumberFormat(locale, {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(value);
      return withUnit(formatted, trailingUnit);
    }
    const formatted = new Intl.NumberFormat(locale, {
      maximumFractionDigits: 1,
    }).format(value);
    return withUnit(formatted, trailingUnit);
  } catch {
    return String(Math.round(value));
  }
}

/** Estimate Recharts Y-axis width in pixels from the longest formatted tick label. */
export function estimateYAxisWidth(
  values: readonly number[],
  formatter: (value: number) => string,
): number {
  const finite = values.filter((v) => Number.isFinite(v));
  const samples = finite.length > 0 ? [...finite, 0] : [0, 100];
  let maxChars = 0;
  for (const sample of samples) {
    const len = formatter(sample).length;
    if (len > maxChars) maxChars = len;
  }
  return Math.max(48, Math.min(112, Math.ceil(maxChars * 7.4 + 16)));
}

/** Serialize chart rows to RFC-4180 CSV with BOM for Excel/pt-BR compatibility. */
export function chartDataToCsv(
  data: readonly Record<string, unknown>[],
  columns: readonly { key: string; label: string }[],
): string {
  const escapeCell = (cell: unknown): string => {
    if (cell === null || cell === undefined) return "";
    if (typeof cell === "number" && Number.isFinite(cell)) {
      return String(cell);
    }
    let text = String(cell);
    // OWASP CSV formula injection defense: prefix non-numeric cells starting with formula triggers.
    if (/^[=+\-@\t\r]/.test(text)) {
      text = `'${text}`;
    }
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const header = columns.map((c) => escapeCell(c.label)).join(",");
  const rows = data.map((row) =>
    columns.map((c) => escapeCell(row[c.key])).join(","),
  );
  return `\uFEFF${[header, ...rows].join("\n")}`;
}

// ---------------------------------------------------------------------------
// Diagram sanitization & node limits
// ---------------------------------------------------------------------------

/** Estimate the number of nodes/participants in a Mermaid diagram source. */
export function countDiagramNodes(source: string): number {
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith("%%") &&
        !/^(graph|flowchart|sequenceDiagram|stateDiagram|classDiagram|erDiagram|gantt|pie|mindmap|timeline|gitGraph|journey|quadrantChart)\b/i.test(
          line,
        ) &&
        !/^(subgraph|end|style|classDef|class|linkStyle|direction)\b/i.test(
          line,
        ),
    );
  const nodeIds = new Set<string>();
  const edgeToken =
    /([A-Za-z_][A-Za-z0-9_-]*)\s*(?:\[|\(|\{|\[\[|\(\(|-->|---|-\.-|==>|:)/g;
  for (const line of lines) {
    let matched = false;
    for (const m of line.matchAll(edgeToken)) {
      if (m[1]) {
        nodeIds.add(m[1]);
        matched = true;
      }
    }
    if (!matched) {
      nodeIds.add(`line:${nodeIds.size}`);
    }
  }
  return Math.max(nodeIds.size, Math.min(lines.length, nodeIds.size));
}

export type SanitizedMermaidSource = {
  source: string;
  strippedDirectives: number;
  nodeCount: number;
  exceedsNodeLimit: boolean;
  truncated: boolean;
};

/**
 * Strip unsafe Mermaid directives (`click`, `href`, `javascript:`, raw `<script>`) before passing
 * diagram code to Mermaid even under `securityLevel: "strict"`.
 */
export function sanitizeMermaidSource(
  raw: string,
  maxNodes = MAX_DIAGRAM_NODES,
): SanitizedMermaidSource {
  let truncated = false;
  let source = raw;
  if (source.length > MAX_DIAGRAM_SOURCE_CHARS) {
    source = source.slice(0, MAX_DIAGRAM_SOURCE_CHARS);
    truncated = true;
  }
  let strippedDirectives = 0;
  // Strip Mermaid init/config directives `%%{...}%%` (can override securityLevel/htmlLabels).
  source = source.replace(/%%\{[\s\S]*?\}%%/g, () => {
    strippedDirectives += 1;
    return "";
  });
  const cleanedLines: string[] = [];
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (
      /^click\s+/i.test(trimmed) ||
      /\bsecurityLevel\b/i.test(trimmed) ||
      /\bjavascript\s*:/i.test(trimmed) ||
      /<script\b/i.test(trimmed)
    ) {
      strippedDirectives += 1;
      continue;
    }
    // Strip inline semicolon-chained `click ...` statements.
    let sanitizedLine = line.replace(/;\s*click\b[^;]*/gi, () => {
      strippedDirectives += 1;
      return "";
    });
    // Strip raw HTML tags embedded in node labels (e.g. `<img onerror=...>`, `<svg onload=...>`).
    sanitizedLine = sanitizedLine.replace(/<\/?[a-zA-Z][^>]*>/g, () => {
      strippedDirectives += 1;
      return "";
    });
    // Strip any residual inline event handler syntax.
    sanitizedLine = sanitizedLine.replace(
      /\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s;\]]+)/gi,
      () => {
        strippedDirectives += 1;
        return "";
      },
    );
    cleanedLines.push(sanitizedLine);
  }
  const cleaned = cleanedLines.join("\n").trim();
  const nodeCount = countDiagramNodes(cleaned);
  return {
    source: cleaned,
    strippedDirectives,
    nodeCount,
    exceedsNodeLimit: nodeCount > maxNodes,
    truncated,
  };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#([0-9]+);?/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n");
}

/**
 * Defense-in-depth SVG sanitizer for Mermaid output.
 * Removes `<script>`, `<iframe>`, `<object>`, `<embed>`, `<foreignObject>`, inline `on*` event
 * handlers, dangerous `<style>` blocks, and non-fragment `href` / `xlink:href` / `src` attributes.
 */
export function sanitizeDiagramSvg(svg: string): string {
  let out = svg;
  // Remove dangerous elements with their contents.
  for (const tag of ["script", "iframe", "object", "embed", "foreignObject"]) {
    const paired = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi");
    const selfClosing = new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi");
    out = out.replace(paired, "").replace(selfClosing, "");
  }
  // Strip `<style>` blocks that attempt external fetches, imports, or legacy CSS expressions.
  out = out.replace(
    /<style\b[^>]*>([\s\S]*?)<\/style>/gi,
    (full, css: string) => {
      const decoded = decodeHtmlEntities(css);
      if (
        /(?:url\s*\(|@import|expression\s*\(|javascript\s*:)/i.test(decoded)
      ) {
        return "";
      }
      return full;
    },
  );
  // Remove inline event handlers (onclick, onload, onerror, onmouseover, ...).
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // Strip `src` attributes unconditionally and only allow same-document `#...` fragments on `href`/`xlink:href`.
  out = out.replace(
    /\s+(xlink:href|href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (full, attr: string, dq?: string, sq?: string, uq?: string) => {
      if (attr.toLowerCase() === "src") return "";
      const raw = dq ?? sq ?? uq ?? "";
      const normalized = Array.from(decodeHtmlEntities(raw))
        .filter((ch) => (ch.codePointAt(0) ?? 0) > 0x20)
        .join("")
        .trim();
      if (normalized.startsWith("#")) {
        return full;
      }
      return "";
    },
  );
  // Strip dangerous inline `style` attributes (url(), expression(), javascript:, @import).
  out = out.replace(
    /\s+style\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    (full, dq?: string, sq?: string) => {
      const decoded = decodeHtmlEntities(dq ?? sq ?? "");
      if (
        /(?:url\s*\(|expression\s*\(|javascript\s*:|@import)/i.test(decoded)
      ) {
        return "";
      }
      return full;
    },
  );
  // Strip any stray javascript: inside remaining text/attributes.
  out = out.replace(/javascript\s*:/gi, "");
  return out;
}

// ---------------------------------------------------------------------------
// Explorer — formula-driven interactive parameter sandbox
// ---------------------------------------------------------------------------

export type ExplorerControlType = "slider" | "number" | "select" | "toggle";

export type ExplorerSelectOption = {
  label: string;
  value: number;
};

export type ExplorerControl = {
  id: string;
  label: string;
  type: ExplorerControlType;
  defaultValue: number | boolean;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: ExplorerSelectOption[];
};

export type ExplorerOutput = {
  id: string;
  label: string;
  formula: string;
  format?: "number" | "currency" | "percent" | "compact";
  currency?: string;
  unit?: string;
  decimals?: number;
  highlight?: boolean;
};

export type ExplorerChartSeries = {
  id: string;
  label: string;
  formula: string;
};

export type ExplorerChartSpec = {
  title?: string;
  chartType?: "line" | "area" | "bar";
  xVar: string;
  xLabel: string;
  xMin: number;
  xMax: number;
  /** Optional control ID whose current value dynamically sets the chart's right boundary. */
  xMaxVar?: string;
  steps?: number;
  xUnit?: string;
  yUnit?: string;
  yFormat?: "number" | "currency" | "percent" | "compact";
  series: ExplorerChartSeries[];
  /** Optional equilibrium/marker point computed from the current control values. */
  marker?: {
    label: string;
    xFormula: string;
    yFormula: string;
  };
};

export type ExplorerProps = {
  title?: string;
  description?: string;
  controls: ExplorerControl[];
  outputs: ExplorerOutput[];
  chart?: ExplorerChartSpec;
  askLabel?: string;
};

export type EvaluatedExplorerOutput = {
  id: string;
  label: string;
  value: number | null;
  formatted: string;
  error?: string;
  highlight?: boolean;
};

export type EvaluatedExplorerResult = {
  values: Record<string, number>;
  controls: ExplorerControl[];
  truncatedControls: boolean;
  outputs: EvaluatedExplorerOutput[];
  chartData: Record<string, number>[];
  chartErrors: string[];
  marker?: { label: string; x: number; y: number };
};

/** Normalize control values to a finite numeric scope for `formula-eval`. */
export function buildExplorerScope(
  controls: readonly ExplorerControl[],
  overrides: Record<string, number | boolean> = {},
): Record<string, number> {
  const scope: Record<string, number> = {};
  for (const control of controls.slice(0, MAX_EXPLORER_CONTROLS)) {
    const raw =
      overrides[control.id] !== undefined
        ? overrides[control.id]
        : control.defaultValue;
    let num = typeof raw === "boolean" ? (raw ? 1 : 0) : Number(raw);
    if (!Number.isFinite(num)) {
      num =
        typeof control.defaultValue === "boolean"
          ? control.defaultValue
            ? 1
            : 0
          : control.defaultValue;
    }
    if (control.min !== undefined) num = Math.max(control.min, num);
    if (control.max !== undefined) num = Math.min(control.max, num);
    scope[control.id] = num;
  }
  return scope;
}

/**
 * Evaluate an `Explorer` completely in-browser with zero `eval` and zero model round-trips.
 * Invalid formulas produce an inline error on that output/series without crashing the component.
 */
export function evaluateExplorer(
  spec: ExplorerProps,
  overrides: Record<string, number | boolean> = {},
  locale = "pt-BR",
): EvaluatedExplorerResult {
  const truncatedControls = spec.controls.length > MAX_EXPLORER_CONTROLS;
  const controls = spec.controls.slice(0, MAX_EXPLORER_CONTROLS);
  const values = buildExplorerScope(controls, overrides);

  const outputs: EvaluatedExplorerOutput[] = spec.outputs
    .slice(0, MAX_EXPLORER_OUTPUTS)
    .map((output) => {
      if (output.formula.length > MAX_FORMULA_LENGTH) {
        return {
          id: output.id,
          label: output.label,
          value: null,
          formatted: "—",
          error: `Fórmula excede o limite de ${MAX_FORMULA_LENGTH} caracteres.`,
          highlight: output.highlight,
        };
      }
      const res = evaluateFormula(output.formula, values);
      if (!res.ok) {
        return {
          id: output.id,
          label: output.label,
          value: null,
          formatted: "—",
          error: res.message,
          highlight: output.highlight,
        };
      }
      return {
        id: output.id,
        label: output.label,
        value: res.value,
        formatted: formatInteractiveNumber(res.value, {
          format: output.format,
          currency: output.currency,
          decimals: output.decimals,
          unit: output.unit,
          locale,
        }),
        highlight: output.highlight,
      };
    });

  const chartData: Record<string, number>[] = [];
  const chartErrors: string[] = [];
  let marker: { label: string; x: number; y: number } | undefined;

  if (spec.chart && spec.chart.series.length > 0) {
    const steps = Math.max(
      2,
      Math.min(MAX_EXPLORER_STEPS, Math.round(spec.chart.steps ?? 24)),
    );
    const xMin = Number.isFinite(spec.chart.xMin) ? spec.chart.xMin : 0;
    const dynamicXMax =
      spec.chart.xMaxVar && Number.isFinite(values[spec.chart.xMaxVar])
        ? values[spec.chart.xMaxVar]
        : spec.chart.xMax;
    const xMax =
      Number.isFinite(dynamicXMax) && dynamicXMax > xMin
        ? dynamicXMax
        : xMin + 10;
    const delta = (xMax - xMin) / steps;

    // Pre-validate series formulas once to avoid repeating error messages per point.
    const allowedVars = new Set([...Object.keys(values), spec.chart.xVar]);
    const validSeries: ExplorerChartSeries[] = [];
    for (const s of spec.chart.series) {
      const check = validateFormulaSyntax(s.formula, allowedVars);
      if (!check.ok) {
        chartErrors.push(`${s.label}: ${check.message}`);
      } else {
        validSeries.push(s);
      }
    }

    if (validSeries.length > 0) {
      for (let i = 0; i <= steps; i++) {
        const xVal =
          i === steps
            ? Number(xMax.toFixed(4))
            : Number((xMin + delta * i).toFixed(4));
        const pointScope = { ...values, [spec.chart.xVar]: xVal };
        const row: Record<string, number> = { [spec.chart.xVar]: xVal };
        for (const s of validSeries) {
          const r = evaluateFormula(s.formula, pointScope);
          if (r.ok && Number.isFinite(r.value)) {
            row[s.id] = Number(r.value.toFixed(4));
          }
        }
        chartData.push(row);
      }
    }

    if (spec.chart.marker) {
      const mx = evaluateFormula(spec.chart.marker.xFormula, values);
      const my = evaluateFormula(spec.chart.marker.yFormula, values);
      if (
        mx.ok &&
        my.ok &&
        Number.isFinite(mx.value) &&
        Number.isFinite(my.value)
      ) {
        marker = {
          label: spec.chart.marker.label,
          x: Number(mx.value.toFixed(4)),
          y: Number(my.value.toFixed(4)),
        };
      }
    }
  }

  return {
    values,
    controls,
    truncatedControls,
    outputs,
    chartData,
    chartErrors,
    marker,
  };
}

/**
 * The 5 canonical Explorer examples required by #798 Phase 1:
 * 1. Compound interest
 * 2. Supply & demand with equilibrium marker
 * 3. Business break-even
 * 4. Price with margin and tax
 * 5. Free fall
 */
export const EXPLORER_EXAMPLES: Record<
  "compoundInterest" | "supplyDemand" | "breakEven" | "marginTax" | "freeFall",
  ExplorerProps
> = {
  compoundInterest: {
    title: "Compound interest",
    description:
      "Adjust the initial capital, annual rate and term to watch the balance grow.",
    controls: [
      {
        id: "P",
        label: "Initial capital",
        type: "slider",
        defaultValue: 10_000,
        min: 1_000,
        max: 100_000,
        step: 1_000,
        unit: "R$",
      },
      {
        id: "r",
        label: "Annual rate",
        type: "slider",
        defaultValue: 12,
        min: 1,
        max: 30,
        step: 0.5,
        unit: "%",
      },
      {
        id: "t",
        label: "Term",
        type: "slider",
        defaultValue: 10,
        min: 1,
        max: 30,
        step: 1,
        unit: "years",
      },
      {
        id: "n",
        label: "Compounding per year",
        type: "select",
        defaultValue: 12,
        options: [
          { label: "Annual (1x)", value: 1 },
          { label: "Monthly (12x)", value: 12 },
        ],
      },
    ],
    outputs: [
      {
        id: "final",
        label: "Final amount",
        formula: "P * (1 + r / 100 / n) ^ (n * t)",
        format: "currency",
        currency: "BRL",
        highlight: true,
      },
      {
        id: "juros",
        label: "Interest earned",
        formula: "P * (1 + r / 100 / n) ^ (n * t) - P",
        format: "currency",
        currency: "BRL",
      },
    ],
    chart: {
      title: "Growth year by year",
      chartType: "area",
      xVar: "ano",
      xLabel: "Years",
      xMin: 0,
      xMax: 30,
      xMaxVar: "t",
      steps: 20,
      yFormat: "currency",
      series: [
        {
          id: "composto",
          label: "Compound interest",
          formula: "P * (1 + r / 100 / n) ^ (n * ano)",
        },
        {
          id: "simples",
          label: "Simple interest",
          formula: "P * (1 + (r / 100) * ano)",
        },
      ],
    },
  },
  supplyDemand: {
    title: "Supply and demand",
    description:
      "Shift the demand and supply curves to see the new equilibrium price.",
    controls: [
      {
        id: "a",
        label: "Base demand (a)",
        type: "slider",
        defaultValue: 120,
        min: 60,
        max: 200,
        step: 5,
      },
      {
        id: "b",
        label: "Demand sensitivity (b)",
        type: "slider",
        defaultValue: 2,
        min: 0.5,
        max: 5,
        step: 0.5,
      },
      {
        id: "c",
        label: "Base supply (c)",
        type: "slider",
        defaultValue: 20,
        min: 0,
        max: 80,
        step: 5,
      },
      {
        id: "d",
        label: "Supply sensitivity (d)",
        type: "slider",
        defaultValue: 3,
        min: 0.5,
        max: 5,
        step: 0.5,
      },
    ],
    outputs: [
      {
        id: "p_eq",
        label: "Equilibrium price",
        formula: "(a - c) / (b + d)",
        format: "currency",
        currency: "BRL",
        highlight: true,
      },
      {
        id: "q_eq",
        label: "Equilibrium quantity",
        formula: "a - b * ((a - c) / (b + d))",
        format: "number",
        decimals: 1,
        unit: "units",
      },
    ],
    chart: {
      title: "Supply and demand curves",
      chartType: "line",
      xVar: "p",
      xLabel: "Price (R$)",
      xMin: 0,
      xMax: 50,
      steps: 25,
      series: [
        { id: "demanda", label: "Demand", formula: "max(0, a - b * p)" },
        { id: "oferta", label: "Supply", formula: "max(0, c + d * p)" },
      ],
      marker: {
        label: "Equilibrium",
        xFormula: "(a - c) / (b + d)",
        yFormula: "a - b * ((a - c) / (b + d))",
      },
    },
  },
  breakEven: {
    title: "Business break-even",
    description:
      "Find out how many units you must sell per month to cover fixed costs.",
    controls: [
      {
        id: "fixed",
        label: "Monthly fixed cost",
        type: "slider",
        defaultValue: 25_000,
        min: 5_000,
        max: 100_000,
        step: 1_000,
        unit: "R$",
      },
      {
        id: "price",
        label: "Unit price",
        type: "slider",
        defaultValue: 150,
        min: 50,
        max: 500,
        step: 10,
        unit: "R$",
      },
      {
        id: "cost",
        label: "Unit variable cost",
        type: "slider",
        defaultValue: 70,
        min: 10,
        max: 400,
        step: 5,
        unit: "R$",
      },
    ],
    outputs: [
      {
        id: "margin",
        label: "Contribution margin",
        formula: "price - cost",
        format: "currency",
        currency: "BRL",
      },
      {
        id: "units",
        label: "Break-even units",
        formula: "ceil(fixed / (price - cost))",
        format: "number",
        decimals: 0,
        unit: "units",
        highlight: true,
      },
      {
        id: "revenue",
        label: "Break-even revenue",
        formula: "ceil(fixed / (price - cost)) * price",
        format: "currency",
        currency: "BRL",
      },
    ],
    chart: {
      title: "Revenue vs. total cost",
      chartType: "line",
      xVar: "q",
      xLabel: "Units sold",
      xMin: 0,
      xMax: 600,
      steps: 24,
      yFormat: "currency",
      series: [
        { id: "receita", label: "Revenue", formula: "q * price" },
        { id: "custo", label: "Total cost", formula: "fixed + q * cost" },
      ],
      marker: {
        label: "Break-even",
        xFormula: "fixed / (price - cost)",
        yFormula: "(fixed / (price - cost)) * price",
      },
    },
  },
  marginTax: {
    title: "Price with margin and tax",
    description:
      "Calculate the sale price needed to keep the desired net margin after taxes.",
    controls: [
      {
        id: "cost",
        label: "Product cost",
        type: "number",
        defaultValue: 100,
        min: 1,
        max: 10_000,
        step: 5,
        unit: "R$",
      },
      {
        id: "margin",
        label: "Desired net margin",
        type: "slider",
        defaultValue: 25,
        min: 5,
        max: 60,
        step: 1,
        unit: "%",
      },
      {
        id: "tax",
        label: "Tax rate",
        type: "slider",
        defaultValue: 15,
        min: 0,
        max: 35,
        step: 0.5,
        unit: "%",
      },
      {
        id: "express",
        label: "Include free shipping (+R$ 15)",
        type: "toggle",
        defaultValue: false,
      },
    ],
    outputs: [
      {
        id: "price",
        label: "Sale price",
        formula: "(cost + express * 15) / (1 - (margin + tax) / 100)",
        format: "currency",
        currency: "BRL",
        highlight: true,
      },
      {
        id: "taxValue",
        label: "Tax paid",
        formula:
          "((cost + express * 15) / (1 - (margin + tax) / 100)) * (tax / 100)",
        format: "currency",
        currency: "BRL",
      },
      {
        id: "profit",
        label: "Net profit",
        formula:
          "((cost + express * 15) / (1 - (margin + tax) / 100)) * (margin / 100)",
        format: "currency",
        currency: "BRL",
      },
    ],
  },
  freeFall: {
    title: "Free fall",
    description:
      "Compare the distance travelled and the speed under different gravities.",
    controls: [
      {
        id: "g",
        label: "Gravity",
        type: "select",
        defaultValue: 9.81,
        options: [
          { label: "Earth (9.81 m/s²)", value: 9.81 },
          { label: "Moon (1.62 m/s²)", value: 1.62 },
          { label: "Mars (3.72 m/s²)", value: 3.72 },
        ],
      },
      {
        id: "t",
        label: "Fall time",
        type: "slider",
        defaultValue: 4,
        min: 0.5,
        max: 15,
        step: 0.5,
        unit: "s",
      },
    ],
    outputs: [
      {
        id: "distance",
        label: "Distance travelled",
        formula: "0.5 * g * t ^ 2",
        format: "number",
        decimals: 2,
        unit: "m",
        highlight: true,
      },
      {
        id: "velocity",
        label: "Final speed",
        formula: "g * t",
        format: "number",
        decimals: 2,
        unit: "m/s",
      },
    ],
    chart: {
      title: "Distance over time",
      chartType: "area",
      xVar: "sec",
      xLabel: "Time (s)",
      xMin: 0,
      xMax: 10,
      xMaxVar: "t",
      steps: 20,
      series: [
        { id: "dist", label: "Distance (m)", formula: "0.5 * g * sec ^ 2" },
      ],
    },
  },
};

// ---------------------------------------------------------------------------
// Text + Markdown table fallback for channels without interactive UI
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractSurfaceComponents(surface: unknown): Record<string, unknown>[] {
  if (!isRecord(surface)) return [];
  const ops = surface.operations;
  if (!Array.isArray(ops)) return [];
  const out: Record<string, unknown>[] = [];
  for (const op of ops) {
    if (!isRecord(op)) continue;
    for (const key of ["createSurface", "updateComponents"] as const) {
      const body = op[key];
      if (isRecord(body) && Array.isArray(body.components)) {
        for (const item of body.components) {
          if (isRecord(item)) out.push(item);
        }
      }
    }
  }
  return out;
}

function markdownTable(headers: string[], rows: string[][]): string {
  if (headers.length === 0) return "";
  const safe = (v: string) => v.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const head = `| ${headers.map(safe).join(" | ")} |`;
  const sep = `| ${headers.map(() => "---").join(" | ")} |`;
  const body = rows
    .slice(0, 20)
    .map((r) => `| ${r.map((c) => safe(c)).join(" | ")} |`);
  return [head, sep, ...body].join("\n");
}

/**
 * Generate a readable plain-text summary + Markdown table fallback for any interactive A2UI
 * surface (for Slack, Telegram, email, or older clients without interactive widgets).
 */
/**
 * Neutralize channel-wide mentions (`@channel`, `@here`, `@everyone`, Slack `<!here>`, `<@U...>`),
 * Markdown links/images, and raw HTML tags before emitting text to external chat channels.
 */
export function sanitizeFallbackText(input: string): string {
  return input
    .replace(
      /<!(here|channel|everyone)\b[^>]*>/gi,
      (_, kw: string) => `&lt;!\u200B${kw}&gt;`,
    )
    .replace(/<@([A-Za-z0-9._-]+)>/g, (_, id: string) => `&lt;@\u200B${id}&gt;`)
    .replace(/@(channel|here|everyone)\b/gi, (_, kw: string) => `@\u200B${kw}`)
    .replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, (_, label: string) => label)
    .replace(/<\/?[a-zA-Z][^>]*>/g, (tag) =>
      tag.replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    );
}

function sanitizeCodeFenceMentions(code: string): string {
  return code
    .replace(
      /<!(here|channel|everyone)\b[^>]*>/gi,
      (_, kw: string) => `<!\u200B${kw}>`,
    )
    .replace(/<@([A-Za-z0-9._-]+)>/g, (_, id: string) => `<@\u200B${id}>`)
    .replace(/@(channel|here|everyone)\b/gi, (_, kw: string) => `@\u200B${kw}`);
}

function dynamicBacktickFence(code: string): string {
  const runs = code.match(/`+/g);
  const maxRun = runs ? Math.max(...runs.map((r) => r.length)) : 0;
  return "`".repeat(Math.max(3, maxRun + 1));
}

export function buildSurfaceTextFallback(
  surface: unknown,
  locale = "pt-BR",
): string {
  const components = extractSurfaceComponents(surface);
  if (components.length === 0) return "";

  const lines: string[] = [];

  for (const comp of components) {
    const kind = typeof comp.component === "string" ? comp.component : "";
    if (kind === "Title" && typeof comp.text === "string") {
      lines.push(`**${sanitizeFallbackText(comp.text)}**`);
    } else if (kind === "Text" && typeof comp.text === "string") {
      lines.push(sanitizeFallbackText(comp.text));
    } else if (kind === "KpiCard") {
      const label = sanitizeFallbackText(
        typeof comp.label === "string" ? comp.label : "KPI",
      );
      const val = sanitizeFallbackText(
        comp.value !== undefined ? String(comp.value) : "—",
      );
      const delta =
        typeof comp.delta === "string"
          ? ` (${sanitizeFallbackText(comp.delta)})`
          : "";
      lines.push(`- **${label}**: ${val}${delta}`);
    } else if (kind === "Chart") {
      const title = sanitizeFallbackText(
        typeof comp.title === "string" ? comp.title : "Gráfico",
      );
      const data = Array.isArray(comp.data)
        ? (comp.data.filter(isRecord) as Record<string, unknown>[])
        : [];
      const xKey = typeof comp.xKey === "string" ? comp.xKey : "";
      const series = Array.isArray(comp.series) ? comp.series : [];
      const cols: { key: string; label: string }[] = [];
      if (xKey) cols.push({ key: xKey, label: sanitizeFallbackText(xKey) });
      for (const s of series) {
        if (typeof s === "string")
          cols.push({ key: s, label: sanitizeFallbackText(s) });
        else if (isRecord(s) && typeof s.key === "string") {
          cols.push({
            key: s.key,
            label: sanitizeFallbackText(
              typeof s.label === "string" ? s.label : s.key,
            ),
          });
        }
      }
      lines.push(`**${title}**`);
      if (cols.length > 0 && data.length > 0) {
        const rows = data.map((row) =>
          cols.map((c) => {
            const v = row[c.key];
            return typeof v === "number"
              ? formatInteractiveNumber(v, { locale })
              : sanitizeFallbackText(String(v ?? ""));
          }),
        );
        lines.push(
          markdownTable(
            cols.map((c) => c.label),
            rows,
          ),
        );
      }
    } else if (kind === "Explorer") {
      const title = sanitizeFallbackText(
        typeof comp.title === "string" ? comp.title : "Simulador",
      );
      const controls = Array.isArray(comp.controls)
        ? (comp.controls as ExplorerControl[])
        : [];
      const outputs = Array.isArray(comp.outputs)
        ? (comp.outputs as ExplorerOutput[])
        : [];
      const evalRes = evaluateExplorer(
        { title, controls, outputs },
        {},
        locale,
      );
      lines.push(`**${title}**`);
      const rows = [
        ...evalRes.controls.map((c) => [
          sanitizeFallbackText(c.label),
          sanitizeFallbackText(
            `${evalRes.values[c.id] ?? c.defaultValue}${c.unit ? ` ${c.unit}` : ""}`,
          ),
        ]),
        ...evalRes.outputs.map((o) => [
          sanitizeFallbackText(o.label),
          sanitizeFallbackText(o.error ? `Erro: ${o.error}` : o.formatted),
        ]),
      ];
      if (rows.length > 0) {
        lines.push(markdownTable(["Item", "Valor"], rows));
      }
    } else if (kind === "Diagram") {
      const title = sanitizeFallbackText(
        typeof comp.title === "string" ? comp.title : "Diagrama",
      );
      const rawCode =
        typeof comp.code === "string" ? comp.code.slice(0, 600) : "";
      const safeCode = sanitizeCodeFenceMentions(rawCode);
      const fence = dynamicBacktickFence(safeCode);
      lines.push(`**${title}**\n${fence}mermaid\n${safeCode}\n${fence}`);
    } else if (kind === "SourceNote" && typeof comp.text === "string") {
      lines.push(`_${sanitizeFallbackText(comp.text)}_`);
    }
  }

  return lines.join("\n\n").trim();
}

// ---------------------------------------------------------------------------
// Save interactive surface as a Live Page (`POST /api/pages`)
// ---------------------------------------------------------------------------

export type SaveAsPagePayload = {
  title: string;
  description?: string;
  document: {
    schemaVersion: 1;
    layout: "stack";
    blocks: PageBlock[];
  };
};

type PageBlock = {
  id: string;
  component: string;
  props: Record<string, unknown>;
  children?: PageBlock[];
};

/**
 * Convert an interactive chat surface into a `POST /api/pages` payload so the person can save
 * any interactive answer as a durable Live Page.
 */
export function surfaceToPagePayload(
  surface: unknown,
  fallbackTitle = "Página interativa",
): SaveAsPagePayload | null {
  if (!isRecord(surface) || !Array.isArray(surface.operations)) return null;
  if (surface.operations.length === 0) return null;

  const specs = new Map<string, Record<string, unknown>>();
  for (const operation of surface.operations) {
    if (!isRecord(operation)) continue;
    const update = operation.updateComponents;
    if (!isRecord(update) || !Array.isArray(update.components)) continue;
    for (const entry of update.components) {
      if (!isRecord(entry) || typeof entry.id !== "string") continue;
      specs.set(entry.id, entry);
    }
  }
  if (specs.size === 0) return null;

  const referenced = new Set<string>();
  for (const spec of specs.values()) {
    if (Array.isArray(spec.children)) {
      for (const child of spec.children) {
        if (typeof child === "string") referenced.add(child);
      }
    }
    if (typeof spec.child === "string") referenced.add(spec.child);
  }
  const roots = [...specs.keys()].filter(
    (id) => id === "root" || !referenced.has(id),
  );
  if (roots.length === 0) return null;

  const usedIds = new Set<string>();
  const safeId = (raw: string): string => {
    let base = raw.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 120);
    if (!/^[A-Za-z0-9]/.test(base)) base = `b-${base}`.slice(0, 120);
    if (!base) base = "block";
    let id = base;
    let suffix = 2;
    while (usedIds.has(id)) {
      const tail = `-${suffix++}`;
      id = `${base.slice(0, 120 - tail.length)}${tail}`;
    }
    usedIds.add(id);
    return id;
  };

  const LAYOUT_COMPONENTS = new Set([
    "Column",
    "Row",
    "Grid",
    "Card",
    "List",
    "Stack",
  ]);
  const buildAll = (id: string, path: Set<string>): PageBlock[] => {
    if (path.has(id)) return [];
    const spec = specs.get(id);
    if (!spec || typeof spec.component !== "string") return [];
    const nextPath = new Set(path).add(id);
    const childIds: string[] = [];
    if (Array.isArray(spec.children)) {
      for (const child of spec.children) {
        if (typeof child === "string") childIds.push(child);
      }
    } else if (typeof spec.child === "string") {
      childIds.push(spec.child);
    }
    // Layout containers only group other blocks in a chat surface; a Page stacks its blocks and
    // has no Column/Card wrapper, so their children are promoted instead of drawn as placeholders.
    if (LAYOUT_COMPONENTS.has(spec.component)) {
      return childIds.flatMap((childId) => buildAll(childId, nextPath));
    }
    const children = childIds.flatMap((childId) => buildAll(childId, nextPath));
    const props: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(spec)) {
      if (
        key === "id" ||
        key === "component" ||
        key === "children" ||
        key === "child" ||
        value === undefined
      )
        continue;
      props[key] = value;
    }
    const block: PageBlock = {
      id: safeId(id),
      component: spec.component,
      props,
    };
    if (children.length > 0) block.children = children;
    return [block];
  };

  const blocks = roots.flatMap((root) => buildAll(root, new Set()));
  if (blocks.length === 0) return null;
  if (blocks.length > 200) return null;

  let title = fallbackTitle;
  for (const spec of specs.values()) {
    if (
      (spec.component === "Title" &&
        typeof spec.text === "string" &&
        spec.text.trim()) ||
      (typeof spec.title === "string" && spec.title.trim())
    ) {
      title = String(spec.text ?? spec.title)
        .trim()
        .slice(0, 120);
      break;
    }
  }
  return {
    title,
    document: {
      schemaVersion: 1,
      layout: "stack",
      blocks,
    },
  };
}
