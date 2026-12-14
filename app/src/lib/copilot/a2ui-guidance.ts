// Adapted from CopilotKit/OpenBot PR #2965, commit 4b3cb9f88dd425076108975fcb47140b2d53f4fd (MIT).
import type { RunAgentInput } from "@ag-ui/core";
import { GENERATIVE_UI_DESIGN_SKILL } from "./generative-ui";

/**
 * How to answer with the native generative UI catalog (`a2ui.ts`), for every Bot a run offers it to.
 *
 * WHY. The runtime's `render_ui` guide says what the catalog holds and how to call it, not when an
 * interface helps or how to make one worth using. Without this, a Bot handed a request for an
 * interface delegated it, drew an HTML iframe, or followed the iframe's grey chart rules on native
 * charts. Builds on #1764, which gave it to the starter Personal Assistant alone.
 *
 * WHEN IS THE STANDING RULE'S, NOT A LIST. Its first line used to name cases (alternatives, a plan,
 * adjusting assumptions; a quick answer, a fact, a confirmation). It now says only the principle the
 * answer-format rule says (`COMPONENT_GUIDANCE` in `shared/bot-prompt.ts`): draw an interface when
 * it makes the answer clearer or more useful. The rest is how to make one worth using.
 *
 * HERE, OR AN ARTIFACT. Whether an answer is given in the conversation at all is the artifact rules'
 * call (`ARTIFACT_LINES` in `shared/bot-prompt.ts`), and this defers to them in one sentence. Without
 * it, this said an interactive answer should be drawn while those said "interactive" meant a page,
 * and a Bot asked for an interactive dinner planner made a page every time.
 *
 * EVERY BOT, OVER AG-UI. It travels as an ordinary entry of the run's AG-UI `context`, beside the
 * `render_ui` guide it qualifies, so a built-in Bot and any Bot a person connects are told the same
 * thing the same way. Nothing here asks which Bot the run belongs to, and nothing may: a built-in Bot
 * gets nothing a connected one can't have.
 *
 * THE DESCRIPTION DOES NOT START WITH "OpenBot ". OpenBot's Mastra harness keeps context under that
 * prefix out of the model's instructions (`agent-mastra/src/mastra/index.ts`).
 *
 * This is a prompt, written for a model, not copy a person reads.
 */
export const NATIVE_UI_GUIDANCE = `Use the smallest format that clearly solves the person's question: plain text for a quick fact or explanation, a compact Table for structured rows, a KpiCard/Chart for numbers and trends, an Explorer when manipulating parameters clarifies a model or trade-off, a Diagram for flows and architecture, and target canvas (or a Live Page) when the answer spans multiple views or many figures. Do not draw an interface just for decoration, and do not ask permission just to choose which components to use.

When an interface helps, draw native A2UI in this conversation with render_ui and target chat (or target canvas for multi-view analyses and Live Pages). Use only catalog components and value functions — never emit raw HTML or JavaScript. When read_ui_guide is offered, call it once before drawing.

Single-frame rule (#2966): the conversation already frames every surface in a card, so start at the top with Column rather than wrapping the whole reply in a Card. Use Card only for side-by-side panels inside a Grid. Start with a short takeaway, then place primary controls and live results before supporting notes.

Component selection & limits:
- KpiCard: single headline metric with optional delta, trend ("up"|"down"|"neutral"), format ("number"|"currency"|"percent"|"compact"), and caption. Example: { id: "kpi1", component: "KpiCard", label: "MRR", value: 48500, format: "currency", currency: "BRL", delta: "+12%", trend: "up" }.
- FilterBar: compact pills/selects to slice a dashboard. Example: { id: "fb1", component: "FilterBar", filters: [{ id: "period", label: "Período", options: ["7d", "30d", "90d"] }] }.
- SourceNote: compact attribution footer with origin, updatedAt, and optional https link. Example: { id: "src1", component: "SourceNote", text: "Fonte: Relatório financeiro interno", updatedAt: "2026-12-08" }.
- Chart (Recharts, max 5,000 points): chartType in "line"|"area"|"bar"|"stackedBar"|"horizontalBar"|"pie"|"donut"|"scatter"|"radar"|"funnel"|"composed"|"treemap"|"gauge". Always supply human-readable series labels ({ key, label }), xKey, and format when numeric. Users can hover, toggle series, toggle table view, and download CSV. Example: { id: "ch1", component: "Chart", chartType: "bar", title: "Receita mensal", xKey: "mes", format: "currency", currency: "BRL", series: [{ key: "receita", label: "Receita" }], data: [{ mes: "Out", receita: 42000 }, { mes: "Nov", receita: 48500 }] }.
- Explorer (max 12 controls, formulas <= 512 chars): interactive parameter sandbox recalculated locally in the browser with safe math (no eval). Controls support "slider"|"number"|"select"|"toggle". Supports optional formula-driven chart and equilibrium marker. Example: { id: "exp1", component: "Explorer", title: "Ponto de equilíbrio", controls: [{ id: "fixed", label: "Custo fixo", type: "slider", defaultValue: 25000, min: 5000, max: 100000, step: 1000, unit: "R$" }, { id: "price", label: "Preço", type: "slider", defaultValue: 150, min: 50, max: 500, step: 10, unit: "R$" }, { id: "cost", label: "Custo unitário", type: "slider", defaultValue: 70, min: 10, max: 400, step: 5, unit: "R$" }], outputs: [{ id: "units", label: "Unidades", formula: "ceil(fixed / (price - cost))", format: "number", decimals: 0, highlight: true }] }.
- Diagram (Mermaid, max 100 nodes): flowchart, sequenceDiagram, stateDiagram-v2, erDiagram, gantt, mindmap. Never include click directives or scripts. Example: { id: "dg1", component: "Diagram", title: "Fluxo de aprovação", code: "flowchart LR\\n  A[Pedido] --> B{Aprovado?}\\n  B -->|Sim| C[Executar]\\n  B -->|Não| D[Arquivar]" }.
- Math: LaTeX formula rendered cleanly via KaTeX. Example: { id: "m1", component: "Math", formula: "M = P \\\\left(1 + \\\\frac{r}{n}\\\\right)^{nt}", display: true }.

Make interactivity real: initialize the data model, bind inputs with @path, and derive values with calc/formatNumber/formatString or Explorer formulas. Never invent JavaScript, array mapping, or unsupported props. Never ask for passwords or secrets. Keep research proportionate, label estimates and assumptions, revise an existing surface by surfaceId rather than duplicating it, and keep surrounding prose brief.`;

/** The guidance's context entry's description. */
export const NATIVE_UI_GUIDANCE_DESCRIPTION =
  "Native generative UI guidance: when to answer with render_ui, and how to make the interface useful.";

/** Put before the HTML design guide on a run that also offers the native catalog. */
export const HTML_ONLY_PREFIX =
  "These design guidelines apply only to sandboxed HTML (generateSandboxedUi or HtmlView), not to native A2UI components drawn with render_ui.";

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Whether this run advertises the native catalog: the generative UI envelope the browser sends as
 * `forwardedProps.copilotkit.ui`, naming at least one catalog. The runtime offers `render_ui` from
 * exactly that, so the guidance goes where the tool goes.
 */
export function offersNativeCatalog(forwardedProps: unknown): boolean {
  const kit = record(record(forwardedProps)?.copilotkit);
  const catalogs = record(record(kit?.ui)?.["1.0"])?.supportedCatalogIds;
  return Array.isArray(catalogs) && catalogs.length > 0;
}

/**
 * The run with the native generative UI guidance in its context, when it advertises the catalog,
 * and the HTML design guide scoped to HTML. Unchanged otherwise, and unchanged when it already
 * carries the guidance (a copied agent runs the middleware twice). Never changes the input it is given.
 *
 * Takes the run alone, not its Bot: whether the guidance is sent must never depend on which Bot it is.
 */
export function withNativeUiGuidance<
  T extends Pick<RunAgentInput, "context" | "forwardedProps">,
>(input: T): T {
  if (!offersNativeCatalog(input.forwardedProps)) return input;
  if (input.context.some((entry) => entry.value === NATIVE_UI_GUIDANCE))
    return input;
  return {
    ...input,
    context: [
      ...input.context.map((entry) =>
        entry.value === GENERATIVE_UI_DESIGN_SKILL
          ? { ...entry, value: `${HTML_ONLY_PREFIX}\n\n${entry.value}` }
          : entry,
      ),
      {
        description: NATIVE_UI_GUIDANCE_DESCRIPTION,
        value: NATIVE_UI_GUIDANCE,
      },
    ],
  };
}
