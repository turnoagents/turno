import { z } from "zod";
import { SERIES_COLOURS } from "@/components/gallery/palette";
import {
  BoardBlock,
  CalculatorBlock,
  PageFormBlock,
  ProgressGoalsBlock,
  TimelineBlock,
} from "@/components/pages/page-blocks";
import type { TurnoChatProviderProps } from "@/lib/turno-chat";
import {
  createGenerativeUI,
  type GenerativeUITheme,
  standardUI,
} from "@/lib/turno-chat/generative-ui";
import {
  A2UIFilterBar,
  A2UIKpiCard,
  A2UISingleFrameCard,
  A2UISourceNote,
  filterBarProps,
  kpiCardProps,
  sourceNoteProps,
} from "./a2ui-bi";
import {
  A2UIBreakdown,
  BREAKDOWN_DESCRIPTION,
  breakdownProps,
} from "./a2ui-breakdown";
import { LazyA2UIChart, LazyA2UIExplorer } from "./a2ui-charts-lazy";
import { A2UIDiagram, diagramProps } from "./a2ui-diagram";
import { explorerProps } from "./a2ui-explorer-schema";
import { A2UICode, A2UIMarkdown } from "./a2ui-markdown";
import { A2UIMath } from "./a2ui-math";
import { A2UITextField } from "./a2ui-text-field";

/**
 * The standard components a Bot is not given.
 *
 * - Map needs maplibre-gl, which OpenBot does not ship. Without it the SDK draws a list of places,
 *   which the model would then be promising as a map.
 * - Favicon, LinkCard and Citation load site icons from Google's favicon service, which would send
 *   every linked domain to Google.
 */
export const OMITTED_STANDARD_COMPONENTS = [
  "Map",
  "Favicon",
  "LinkCard",
  "Citation",
] as const;

const pageFormProps = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  submitLabel: z.string().optional(),
  submitMode: z.enum(["agent_request", "approval"]).optional(),
  fields: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      type: z.enum(["text", "number", "date", "select"]),
      required: z.boolean().optional(),
      placeholder: z.string().optional(),
      defaultValue: z.union([z.string(), z.number()]).optional(),
      options: z.array(z.string()).optional(),
    }),
  ),
});

const timelineProps = z.object({
  title: z.string().optional(),
  events: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      date: z.string(),
      durationMinutes: z.number().optional(),
      endDate: z.string().optional(),
      owner: z.string().optional(),
      status: z.enum(["planned", "in_progress", "done", "blocked"]).optional(),
      note: z.string().optional(),
    }),
  ),
});

const boardProps = z.object({
  title: z.string().optional(),
  readOnly: z.literal(true).optional(),
  columns: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      cards: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          subtitle: z.string().optional(),
          tag: z.string().optional(),
          owner: z.string().optional(),
        }),
      ),
    }),
  ),
});

const calculatorProps = z.object({
  title: z.string().optional(),
  inputs: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      defaultValue: z.number(),
      min: z.number().optional(),
      max: z.number().optional(),
      step: z.number().optional(),
      unit: z.string().optional(),
    }),
  ),
  outputs: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      formula: z.string(),
      format: z.enum(["number", "currency", "percent"]).optional(),
      currency: z.string().optional(),
      unit: z.string().optional(),
      decimals: z.number().optional(),
    }),
  ),
});

const progressGoalsProps = z.object({
  title: z.string().optional(),
  goals: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      current: z.number(),
      target: z.number(),
      unit: z.string().optional(),
      deadline: z.string().optional(),
      status: z.enum(["on_track", "at_risk", "completed"]).optional(),
    }),
  ),
});

export const PRODUCT_UI = createGenerativeUI({
  id: "turno/ui@1",
  extends: [standardUI.omit([...OMITTED_STANDARD_COMPONENTS])],
  overrides: {
    // Single-frame Card (#2966), full Recharts Chart (#3116), KaTeX Math, and existing overrides.
    Card: { component: A2UISingleFrameCard as never },
    Chart: { component: LazyA2UIChart as never },
    Code: { component: A2UICode },
    Markdown: { component: A2UIMarkdown },
    Math: { component: A2UIMath as never },
    TextField: { component: A2UITextField },
  },
  components: {
    Breakdown: {
      description: BREAKDOWN_DESCRIPTION,
      component: A2UIBreakdown,
      props: breakdownProps,
      writable: ["items"],
    },
    KpiCard: {
      description:
        "Single KPI metric card with label, animated numeric value, optional delta, trend, and caption.",
      component: A2UIKpiCard as never,
      props: kpiCardProps,
    },
    FilterBar: {
      description:
        "Horizontal filter bar with segmented pills or select controls for slicing a view.",
      component: A2UIFilterBar as never,
      props: filterBarProps,
    },
    SourceNote: {
      description:
        "Compact source attribution footer with origin text, timestamp, and optional link.",
      component: A2UISourceNote as never,
      props: sourceNoteProps,
    },
    Explorer: {
      description:
        "Interactive parameter sandbox (sliders, numbers, selects, toggles) with live safe-formula outputs, optional curve chart, and 'Ask the agent about this' button.",
      component: LazyA2UIExplorer as never,
      props: explorerProps,
    },
    Diagram: {
      description:
        "Sanitized Mermaid diagram (flowchart, sequence, state, ER, Gantt) with mobile zoom and text fallback.",
      component: A2UIDiagram as never,
      props: diagramProps,
    },
    PageForm: {
      description:
        "Declarative form (text, number, date, select). Submitting creates an agent request or approval.",
      component: PageFormBlock as never,
      props: pageFormProps,
    },
    Timeline: {
      description:
        "Calendar/timeline showing ordered events with date and duration.",
      component: TimelineBlock as never,
      props: timelineProps,
    },
    Board: {
      description: "Read-only Kanban board with columns and cards.",
      component: BoardBlock as never,
      props: boardProps,
    },
    Calculator: {
      description:
        "Interactive calculator with numeric inputs and safe arithmetic formulas.",
      component: CalculatorBlock as never,
      props: calculatorProps,
    },
    ProgressGoals: {
      description: "Progress bars with current value, target, and deadline.",
      component: ProgressGoalsBlock as never,
      props: progressGoalsProps,
    },
  },
});

const radius = (scale: number) => `calc(var(--radius) * ${scale})`;

/**
 * OpenBot's tokens, by reference. They switch under `.dark` themselves, so one set covers both
 * schemes, and set at the top level they outrank the SDK's built-in dark values. Status tints,
 * highlights and shadows have no OpenBot token and keep the SDK's light and dark values.
 *
 * The font is spelled out rather than `var(--font-sans)`: that one lives in `@theme inline`, which
 * Tailwind inlines into utilities instead of emitting as a variable.
 */
export const PRODUCT_UI_THEME: GenerativeUITheme = {
  "--a2ui-font-family":
    '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
  "--a2ui-color-text-default": "var(--foreground)",
  "--a2ui-color-text-prose": "var(--foreground)",
  "--a2ui-color-text-primary": "var(--foreground)",
  "--a2ui-color-text-emphasis": "var(--foreground)",
  "--a2ui-color-text-secondary": "var(--muted-foreground)",
  "--a2ui-color-text-tertiary": "var(--muted-foreground)",
  "--a2ui-color-text-success": "var(--success)",
  "--a2ui-color-text-danger": "var(--destructive)",
  "--a2ui-color-surface": "var(--card)",
  "--a2ui-color-surface-secondary": "var(--muted)",
  "--a2ui-color-surface-tertiary": "var(--accent)",
  "--a2ui-color-surface-elevated": "var(--popover)",
  "--a2ui-color-surface-elevated-secondary": "var(--muted)",
  "--a2ui-color-surface-inverted": "var(--foreground)",
  "--a2ui-color-surface-soft": "var(--muted)",
  "--a2ui-color-success-solid": "var(--success)",
  "--a2ui-color-danger-solid": "var(--destructive)",
  "--a2ui-color-border-default": "var(--border)",
  "--a2ui-color-border-subtle": "var(--border)",
  "--a2ui-color-border-strong": "var(--input)",
  "--a2ui-color-border-control": "var(--input)",
  "--a2ui-color-border-success": "var(--success)",
  "--a2ui-color-border-danger": "var(--destructive)",
  "--a2ui-color-accent": "var(--primary)",
  "--a2ui-color-on-accent": "var(--primary-foreground)",
  "--a2ui-color-panel": "var(--popover)",
  "--a2ui-color-control": "var(--background)",
  "--a2ui-color-focus": "var(--ring)",
  "--a2ui-color-badge-secondary": "var(--secondary)",
  "--a2ui-radius-sm": radius(0.6),
  "--a2ui-radius-md": radius(0.8),
  "--a2ui-radius-lg": radius(1),
  "--a2ui-radius-xl": radius(1.4),
  "--a2ui-radius-2xl": radius(1.8),
  "--a2ui-radius-3xl": radius(2.2),
  "--a2ui-radius-4xl": radius(2.6),
  // The gallery's fixed series colours, so a series reads the same in either kind of chart.
  "--a2ui-chart-1": SERIES_COLOURS[0],
  "--a2ui-chart-2": SERIES_COLOURS[1],
  "--a2ui-chart-3": SERIES_COLOURS[2],
  "--a2ui-chart-4": SERIES_COLOURS[3],
  "--a2ui-chart-5": SERIES_COLOURS[4],
  "--a2ui-chart-6": SERIES_COLOURS[5],
};

const GENERATIVE_UI = {
  ui: PRODUCT_UI,
  theme: PRODUCT_UI_THEME,
} satisfies NonNullable<TurnoChatProviderProps["generativeUI"]>;

/**
 * Prop presence is what makes the browser send the catalog, so an unresolved or disabled capability
 * must omit it. The server refuses the tool on its own as well; see server/src/copilot.ts.
 */
export function generativeUiProviderOptions(enabled: boolean | undefined) {
  return enabled ? { generativeUI: GENERATIVE_UI } : {};
}
