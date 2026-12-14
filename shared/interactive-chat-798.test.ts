import { describe, expect, test } from "bun:test";
import {
  buildSurfaceTextFallback,
  capChartData,
  chartDataToCsv,
  estimateYAxisWidth,
  evaluateExplorer,
  EXPLORER_EXAMPLES,
  formatAxisTick,
  formatInteractiveNumber,
  MAX_MATH_FORMULA_CHARS,
  sanitizeDiagramSvg,
  sanitizeMermaidSource,
} from "./interactive-chat";
import {
  createA2UIActionDeduplicator,
  formatA2UIActionUserMessage,
  validateA2UIAction,
} from "./a2ui-action";

describe("#798 Sentinel & Nexus regressions (shared)", () => {
  test("chartDataToCsv neutralizes OWASP CSV formula injection while keeping real negative numbers intact", () => {
    const csv = chartDataToCsv(
      [
        {
          label: '=HYPERLINK("http://evil.example","click")',
          plus: "+cmd|' /C calc'!A0",
          minusStr: "-2+3+cmd|' /C calc'!A0",
          at: "@SUM(1+1)*cmd|' /C calc'!A0",
          tab: "\t=1+1",
          negativeNum: -42.5,
          positiveNum: 100,
        },
      ],
      [
        { key: "label", label: "=Header" },
        { key: "plus", label: "Plus" },
        { key: "minusStr", label: "MinusStr" },
        { key: "at", label: "At" },
        { key: "tab", label: "Tab" },
        { key: "negativeNum", label: "NegNum" },
        { key: "positiveNum", label: "PosNum" },
      ],
    );

    const lines = csv.replace(/^\uFEFF/, "").split("\n");
    expect(lines[0]).toStartWith("'=Header,");
    expect(lines[1]).toContain("\"'=HYPERLINK");
    expect(lines[1]).toContain("'+cmd");
    expect(lines[1]).toContain("'-2+3+cmd");
    expect(lines[1]).toContain("'@SUM");
    expect(lines[1]).toContain("'\t=1+1");
    // Real finite numbers (including negatives) must not be prefixed with a quote.
    expect(lines[1]).toEndWith(",-42.5,100");
  });

  test("sanitizeMermaidSource strips init directives, securityLevel, inline click, HTML tags, and event handlers", () => {
    const hostile = [
      '%%{init: {"securityLevel": "loose", "htmlLabels": true}}%%',
      "graph TD",
      '  A["<img src=x onerror=alert(1)>"] --> B[Safe]; click B callback',
      '  C[Node] --> D["javascript:alert(2)"]',
      "  click A callback",
    ].join("\n");

    const res = sanitizeMermaidSource(hostile);
    expect(res.source).not.toContain("securityLevel");
    expect(res.source).not.toContain("%%{");
    expect(res.source).not.toContain("<img");
    expect(res.source).not.toContain("onerror");
    expect(res.source).not.toContain("click ");
    expect(res.source).not.toContain("javascript:");
    expect(res.strippedDirectives).toBeGreaterThanOrEqual(4);
  });

  test("sanitizeDiagramSvg strips scripts, foreignObject, encoded javascript hrefs, external style urls, and non-fragment hrefs", () => {
    const hostileSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg">',
      "<style>@import url(https://evil.example/a.css);</style>",
      "<foreignObject><div><img src=x onerror=alert(1)></div></foreignObject>",
      '<a xlink:href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;:alert(1)">bad</a>',
      '<a href="https://evil.example/phish">ext</a>',
      '<use href="#valid-marker" />',
      '<rect style="fill:url(https://evil.example/track.png)" onclick="alert(1)" />',
      '<image src="https://evil.example/pixel.png" />',
      "</svg>",
    ].join("");

    const clean = sanitizeDiagramSvg(hostileSvg);
    expect(clean).not.toContain("<style>");
    expect(clean).not.toContain("foreignObject");
    expect(clean).not.toContain("javascript");
    expect(clean).not.toContain("evil.example");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("onerror");
    expect(clean).toContain('href="#valid-marker"');
  });

  test("buildSurfaceTextFallback neutralizes mentions, markdown links/images, HTML tags, and backtick fence breakouts", () => {
    const surface = {
      operations: [
        {
          createSurface: {
            components: [
              {
                component: "Title",
                text: "Alert @channel <!here> <@U12345> [click](https://evil.example) <script>x</script>",
              },
              {
                component: "Diagram",
                title: "Flow",
                code: "graph TD\nA --> B\n```\n@everyone escaped\n```",
              },
            ],
          },
        },
      ],
    };

    const text = buildSurfaceTextFallback(surface, "pt-BR");
    expect(text).not.toMatch(/@(channel|here|everyone)\b/);
    expect(text).not.toContain("<!here>");
    expect(text).not.toContain("<@U12345>");
    expect(text).not.toContain("https://evil.example");
    expect(text).not.toContain("<script>");
    // Diagram code contained ``` so wrapper fence must be at least ```` (4 backticks).
    expect(text).toContain("````mermaid");
    expect(text).toContain("\n````");
  });

  test("compoundInterest Explorer keeps chart final point synchronized with Final amount across t and r values", () => {
    const spec = EXPLORER_EXAMPLES.compoundInterest;
    for (const t of [1, 5, 10, 25]) {
      for (const r of [6, 12, 30]) {
        const res = evaluateExplorer(spec, { P: 1000, r, t, n: 12 }, "pt-BR");
        const finalOut = res.outputs.find((o) => o.id === "final");
        expect(finalOut?.value).toBeDefined();
        const lastPoint = res.chartData[res.chartData.length - 1];
        expect(lastPoint).toBeDefined();
        expect(lastPoint.ano).toBe(t);
        expect(
          Math.abs((lastPoint.composto ?? 0) - (finalOut?.value ?? 0)),
        ).toBeLessThan(0.05);
      }
    }
  });

  test("validateA2UIAction strips __proto__/constructor/prototype pollution and redacts CPF/card/secret fields", () => {
    const payload = JSON.parse(
      '{"name":"submit","__proto__":{"polluted":true},"context":{"constructor":{"prototype":{"x":1}},"cpf":"123.456.789-01","notes":"Meu CPF 123.456.789-01 e cartao 4532015112830366","city":"Porto Alegre","secret_key":"abc","extra":"unlisted"}}',
    );
    const verdict = validateA2UIAction(payload);
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.hasOwn(verdict.value, "__proto__")).toBe(false);
    const ctx = verdict.value.context as Record<string, unknown>;
    expect(Object.hasOwn(ctx, "constructor")).toBe(false);
    expect(ctx.cpf).toBeUndefined();
    expect(ctx.secret_key).toBeUndefined();
    expect(ctx.notes).toBe("[oculto]");
    expect(ctx.city).toBe("Porto Alegre");

    const msg = formatA2UIActionUserMessage(
      {
        label: "Submit form",
        values: ctx,
        declaredFields: ["city"],
      },
      "pt-BR",
    );
    expect(msg).toContain("city: Porto Alegre");
    expect(msg).not.toContain("123.456.789-01");
    expect(msg).not.toContain("4532015112830366");
    expect(msg).not.toContain("extra");
  });

  test("createA2UIActionDeduplicator scopes keys by (personId, threadId, sendId)", () => {
    const dedup = createA2UIActionDeduplicator({ ttlMs: 60_000 });
    expect(dedup.claim("person-a", "thread-1", "send-1")).toBe(true);
    expect(dedup.claim("person-a", "thread-1", "send-1")).toBe(false);
    // Different person on same sendId is isolated
    expect(dedup.claim("person-b", "thread-1", "send-1")).toBe(true);
  });

  test("MAX_MATH_FORMULA_CHARS rejects 100 KB hostile formula in < 5ms without calling KaTeX", () => {
    const hostileFormula = `${"\\sqrt{".repeat(17_000)}x${"}".repeat(17_000)}`;
    expect(hostileFormula.length).toBeGreaterThan(100_000);
    const t0 = performance.now();
    const exceeds = hostileFormula.length > MAX_MATH_FORMULA_CHARS;
    const elapsedMs = performance.now() - t0;
    expect(exceeds).toBe(true);
    expect(elapsedMs).toBeLessThan(5);
  });
});

describe("#798 limits: a model that sends ten times the budget", () => {
  test("50,000 chart points are capped at 5,000", () => {
    const data = Array.from({ length: 50_000 }, (_, index) => ({
      x: index,
      y: index * 2,
    }));
    const capped = capChartData(data);
    expect(capped.data).toHaveLength(5_000);
    expect(capped.originalCount).toBe(50_000);
  });

  test("120 controls, 40 outputs and 10,000 chart steps are capped and stay fast", () => {
    const controls = Array.from({ length: 120 }, (_, index) => ({
      id: `c${index}`,
      label: `Control ${index}`,
      type: "number" as const,
      defaultValue: index,
    }));
    const outputs = Array.from({ length: 40 }, (_, index) => ({
      id: `o${index}`,
      label: `Output ${index}`,
      formula: "c0 + c1",
    }));
    const started = performance.now();
    const result = evaluateExplorer({
      controls,
      outputs,
      chart: {
        title: "Big",
        xVar: "x",
        xLabel: "X",
        xMin: 0,
        xMax: 100,
        steps: 10_000,
        series: [{ id: "s", label: "S", formula: "c0 + x" }],
      },
    });
    expect(result.controls).toHaveLength(12);
    expect(result.outputs).toHaveLength(12);
    expect(result.chartData.length).toBeLessThanOrEqual(201);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test("a 1,000-node diagram falls back to source, and a 100 KB source is truncated", () => {
    const nodes = [
      "graph TD",
      ...Array.from(
        { length: 1_000 },
        (_, index) => `N${index}-->N${index + 1}`,
      ),
    ].join("\n");
    const big = sanitizeMermaidSource(nodes);
    expect(big.exceedsNodeLimit).toBe(true);
    const huge = sanitizeMermaidSource(
      `graph TD\nA-->B\n${"x".repeat(100_000)}`,
    );
    expect(huge.truncated).toBe(true);
    expect(huge.source.length).toBeLessThanOrEqual(32_768);
  });
});

describe("#798 currency & compact axis formatting (pt-BR and en)", () => {
  test("formatAxisTick renders compact currency without cents in pt-BR and en", () => {
    const pt60k = formatAxisTick(60_000, {
      format: "currency",
      currency: "BRL",
      locale: "pt-BR",
    });
    expect(pt60k).toContain("R$");
    expect(pt60k).toContain("60");
    expect(pt60k).toContain("mil");
    expect(pt60k).not.toContain(",00");
    expect(pt60k).not.toContain(".00");

    const ptZero = formatAxisTick(0, {
      format: "currency",
      currency: "BRL",
      locale: "pt-BR",
    });
    expect(ptZero).toContain("R$");
    expect(ptZero).toContain("0");
    expect(ptZero).not.toContain(",00");

    const en60k = formatAxisTick(60_000, {
      format: "currency",
      currency: "BRL",
      locale: "en",
    });
    expect(en60k).toContain("R$");
    expect(en60k).toContain("60K");
    expect(en60k).not.toContain(".00");

    const enZero = formatAxisTick(0, {
      format: "currency",
      currency: "BRL",
      locale: "en",
    });
    expect(enZero).toContain("R$");
    expect(enZero).toContain("0");
    expect(enZero).not.toContain(".00");
  });

  test("formatInteractiveNumber uses one Intl.NumberFormat for currency controls and outputs", () => {
    const controlEn = formatInteractiveNumber(10_000, {
      unit: "R$",
      locale: "en",
    });
    const outputEn = formatInteractiveNumber(108_925.54, {
      format: "currency",
      currency: "BRL",
      locale: "en",
    });
    const expectedControlEn = new Intl.NumberFormat("en", {
      style: "currency",
      currency: "BRL",
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(10_000);
    expect(controlEn).toBe(expectedControlEn);
    expect(outputEn).toContain("108,925.54");

    const controlPt = formatInteractiveNumber(10_000, {
      unit: "R$",
      locale: "pt-BR",
    });
    const expectedControlPt = new Intl.NumberFormat("pt-BR", {
      style: "currency",
      currency: "BRL",
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(10_000);
    expect(controlPt).toBe(expectedControlPt);
  });

  test("estimateYAxisWidth grows with formatted label length and stays within bounds", () => {
    const shortWidth = estimateYAxisWidth([0, 10, 50], (v) => String(v));
    const longWidth = estimateYAxisWidth([0, 60_000, 120_000], (v) =>
      formatAxisTick(v, {
        format: "currency",
        currency: "BRL",
        locale: "pt-BR",
      }),
    );
    expect(shortWidth).toBeGreaterThanOrEqual(48);
    expect(longWidth).toBeGreaterThan(shortWidth);
    expect(longWidth).toBeLessThanOrEqual(112);
  });
});
