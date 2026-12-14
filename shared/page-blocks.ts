/**
 * Expanded declarative A2UI catalog blocks for Live Pages (#774):
 * 1. `PageForm` — structured form (text, number, date, select); submit creates an agent request or approval.
 * 2. `Timeline` — calendar/timeline of events with date and duration.
 * 3. `Board` — read-only Kanban board (columns with cards).
 * 4. `Calculator` — numeric inputs + formula-driven outputs evaluated by `shared/formula-eval.ts`.
 * 5. `ProgressGoals` — progress bars with target and deadline.
 *
 * Map is intentionally omitted in this phase to avoid adding `maplibre-gl` or any new dependency.
 */

import { validateFormulaSyntax } from "./formula-eval";

export const EXPANDED_PAGE_BLOCK_NAMES = [
  "PageForm",
  "Timeline",
  "Board",
  "Calculator",
  "ProgressGoals",
  "KpiCard",
  "FilterBar",
  "SourceNote",
  "Explorer",
  "Diagram",
] as const;

export type ExpandedPageBlockName = (typeof EXPANDED_PAGE_BLOCK_NAMES)[number];

export type PageFormFieldType = "text" | "number" | "date" | "select";

export type PageFormField = {
  id: string;
  label: string;
  type: PageFormFieldType;
  required?: boolean;
  placeholder?: string;
  defaultValue?: string | number;
  options?: string[];
};

export type PageFormProps = {
  title?: string;
  description?: string;
  submitLabel?: string;
  /** Submitting always becomes a request to the agent or an approval, never a direct action. */
  submitMode?: "agent_request" | "approval";
  fields: PageFormField[];
};

export type TimelineEvent = {
  id: string;
  title: string;
  /** ISO date or datetime string (e.g. "2026-12-10" or "2026-12-10T14:00"). */
  date: string;
  /** Duration in minutes (optional, defaults to all-day/point event). */
  durationMinutes?: number;
  /** Optional end date/time string. */
  endDate?: string;
  owner?: string;
  status?: "planned" | "in_progress" | "done" | "blocked";
  note?: string;
};

export type TimelineProps = {
  title?: string;
  events: TimelineEvent[];
};

export type BoardCard = {
  id: string;
  title: string;
  subtitle?: string;
  tag?: string;
  owner?: string;
};

export type BoardColumn = {
  id: string;
  title: string;
  cards: BoardCard[];
};

export type BoardProps = {
  title?: string;
  readOnly?: true;
  columns: BoardColumn[];
};

export type CalculatorInput = {
  id: string;
  label: string;
  defaultValue: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
};

export type CalculatorOutput = {
  id: string;
  label: string;
  formula: string;
  format?: "number" | "currency" | "percent";
  currency?: string;
  unit?: string;
  decimals?: number;
};

export type CalculatorProps = {
  title?: string;
  inputs: CalculatorInput[];
  outputs: CalculatorOutput[];
};

export type ProgressGoal = {
  id: string;
  label: string;
  current: number;
  target: number;
  unit?: string;
  deadline?: string;
  status?: "on_track" | "at_risk" | "completed";
};

export type ProgressGoalsProps = {
  title?: string;
  goals: ProgressGoal[];
};

export const EXPANDED_CATALOG_COMPONENTS = {
  PageForm: {
    description:
      "Declarative form with text, number, date, and select fields. Submitting sends a structured request to the agent or opens an approval — never executes an action directly.",
    props: {
      type: "object",
      additionalProperties: false,
      required: ["fields"],
      properties: {
        title: { type: "string" },
        description: { type: "string" },
        submitLabel: { type: "string" },
        submitMode: { type: "string", enum: ["agent_request", "approval"] },
        fields: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "label", "type"],
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              type: {
                type: "string",
                enum: ["text", "number", "date", "select"],
              },
              required: { type: "boolean" },
              placeholder: { type: "string" },
              defaultValue: { anyOf: [{ type: "string" }, { type: "number" }] },
              options: { type: "array", items: { type: "string" } },
            },
          },
        },
      },
    },
  },
  Timeline: {
    description:
      "Calendar/timeline showing ordered events with date, duration, owner, and status.",
    props: {
      type: "object",
      additionalProperties: false,
      required: ["events"],
      properties: {
        title: { type: "string" },
        events: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "title", "date"],
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              date: { type: "string" },
              durationMinutes: { type: "number" },
              endDate: { type: "string" },
              owner: { type: "string" },
              status: {
                type: "string",
                enum: ["planned", "in_progress", "done", "blocked"],
              },
              note: { type: "string" },
            },
          },
        },
      },
    },
  },
  Board: {
    description:
      "Read-only Kanban board with columns and cards for summarizing pipeline, sprint, or work stages.",
    props: {
      type: "object",
      additionalProperties: false,
      required: ["columns"],
      properties: {
        title: { type: "string" },
        readOnly: { type: "boolean" },
        columns: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "title", "cards"],
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              cards: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["id", "title"],
                  properties: {
                    id: { type: "string" },
                    title: { type: "string" },
                    subtitle: { type: "string" },
                    tag: { type: "string" },
                    owner: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  Calculator: {
    description:
      "Interactive calculator with numeric inputs and formula-computed outputs using a safe arithmetic evaluator (no eval).",
    props: {
      type: "object",
      additionalProperties: false,
      required: ["inputs", "outputs"],
      properties: {
        title: { type: "string" },
        inputs: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "label", "defaultValue"],
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              defaultValue: { type: "number" },
              min: { type: "number" },
              max: { type: "number" },
              step: { type: "number" },
              unit: { type: "string" },
            },
          },
        },
        outputs: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "label", "formula"],
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              formula: { type: "string" },
              format: {
                type: "string",
                enum: ["number", "currency", "percent"],
              },
              currency: { type: "string" },
              unit: { type: "string" },
              decimals: { type: "number" },
            },
          },
        },
      },
    },
  },
  ProgressGoals: {
    description:
      "Progress bars with current value, target, and deadline for tracking goals and KPIs.",
    props: {
      type: "object",
      additionalProperties: false,
      required: ["goals"],
      properties: {
        title: { type: "string" },
        goals: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "label", "current", "target"],
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              current: { type: "number" },
              target: { type: "number" },
              unit: { type: "string" },
              deadline: { type: "string" },
              status: {
                type: "string",
                enum: ["on_track", "at_risk", "completed"],
              },
            },
          },
        },
      },
    },
  },
  KpiCard: {
    description:
      "Single KPI metric card with label, primary value, optional delta, trend direction, and caption.",
    props: {
      type: "object",
      additionalProperties: false,
      required: ["label", "value"],
      properties: {
        label: { type: "string" },
        value: { anyOf: [{ type: "string" }, { type: "number" }] },
        delta: { type: "string" },
        trend: { type: "string", enum: ["up", "down", "neutral"] },
        caption: { type: "string" },
        format: {
          type: "string",
          enum: ["number", "currency", "percent", "compact"],
        },
        currency: { type: "string" },
        unit: { type: "string" },
      },
    },
  },
  FilterBar: {
    description:
      "Horizontal filter bar with select or segmented pill filters that update bound data paths.",
    props: {
      type: "object",
      additionalProperties: false,
      required: ["filters"],
      properties: {
        title: { type: "string" },
        filters: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "label", "options"],
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              value: { type: "string" },
              options: {
                type: "array",
                items: {
                  anyOf: [
                    { type: "string" },
                    {
                      type: "object",
                      required: ["label", "value"],
                      properties: {
                        label: { type: "string" },
                        value: { type: "string" },
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      },
    },
  },
  SourceNote: {
    description:
      "Compact source attribution footer showing data origin, timestamp, and optional link.",
    props: {
      type: "object",
      additionalProperties: false,
      required: ["text"],
      properties: {
        text: { type: "string" },
        updatedAt: { type: "string" },
        href: { type: "string" },
        linkLabel: { type: "string" },
      },
    },
  },
  Explorer: {
    description:
      "Interactive parameter sandbox with up to 12 controls (slider, number, select, toggle), live formula-computed outputs (no eval), optional formula-driven chart, and 'Ask the agent about this' button.",
    props: {
      type: "object",
      additionalProperties: false,
      required: ["controls", "outputs"],
      properties: {
        title: { type: "string" },
        description: { type: "string" },
        askLabel: { type: "string" },
        controls: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "label", "type", "defaultValue"],
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              type: {
                type: "string",
                enum: ["slider", "number", "select", "toggle"],
              },
              defaultValue: {
                anyOf: [{ type: "number" }, { type: "boolean" }],
              },
              min: { type: "number" },
              max: { type: "number" },
              step: { type: "number" },
              unit: { type: "string" },
              options: {
                type: "array",
                items: {
                  type: "object",
                  required: ["label", "value"],
                  properties: {
                    label: { type: "string" },
                    value: { type: "number" },
                  },
                },
              },
            },
          },
        },
        outputs: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "label", "formula"],
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              formula: { type: "string" },
              format: {
                type: "string",
                enum: ["number", "currency", "percent", "compact"],
              },
              currency: { type: "string" },
              unit: { type: "string" },
              decimals: { type: "number" },
              highlight: { type: "boolean" },
            },
          },
        },
        chart: { type: "object" },
      },
    },
  },
  Diagram: {
    description:
      "Sanitized Mermaid diagram (flowchart, sequence, state, ER, Gantt, mindmap) rendered with securityLevel strict, mobile pan/zoom, and text fallback on error.",
    props: {
      type: "object",
      additionalProperties: false,
      required: ["code"],
      properties: {
        title: { type: "string" },
        caption: { type: "string" },
        code: { type: "string" },
      },
    },
  },
} as const;

const SAFE_IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const FIELD_TYPES = new Set<string>(["text", "number", "date", "select"]);
const SUBMIT_MODES = new Set<string>(["agent_request", "approval"]);
const TIMELINE_STATUSES = new Set<string>([
  "planned",
  "in_progress",
  "done",
  "blocked",
]);
const CALC_FORMATS = new Set<string>(["number", "currency", "percent"]);
const GOAL_STATUSES = new Set<string>(["on_track", "at_risk", "completed"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
): string | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return `Campo desconhecido "${key}" em ${path}.`;
    }
  }
  return null;
}

/**
 * Strict schema check for the 5 expanded catalog blocks. Rejects unknown fields, invalid types,
 * and unsafe Calculator formulas. Returns an error string or `null` when valid.
 */
export function validateExpandedBlockProps(
  component: string,
  props: Record<string, unknown>,
  path = "props",
): string | null {
  if (component === "PageForm") {
    const err = assertAllowedKeys(
      props,
      new Set(["title", "description", "submitLabel", "submitMode", "fields"]),
      path,
    );
    if (err) return err;
    if (
      props.submitMode !== undefined &&
      (typeof props.submitMode !== "string" ||
        !SUBMIT_MODES.has(props.submitMode))
    ) {
      return `submitMode inválido em ${path}.`;
    }
    if (!Array.isArray(props.fields) || props.fields.length === 0) {
      return `PageForm requer ao menos um campo em ${path}.fields.`;
    }
    const seen = new Set<string>();
    const fieldKeys = new Set([
      "id",
      "label",
      "type",
      "required",
      "placeholder",
      "defaultValue",
      "options",
    ]);
    for (let i = 0; i < props.fields.length; i++) {
      const f = props.fields[i];
      const fp = `${path}.fields[${i}]`;
      if (!isRecord(f)) return `Campo inválido em ${fp}.`;
      const fkErr = assertAllowedKeys(f, fieldKeys, fp);
      if (fkErr) return fkErr;
      if (typeof f.id !== "string" || !f.id.trim() || seen.has(f.id)) {
        return `ID de campo inválido ou duplicado em ${fp}.`;
      }
      seen.add(f.id);
      if (typeof f.label !== "string" || !f.label.trim()) {
        return `Rótulo obrigatório em ${fp}.`;
      }
      if (typeof f.type !== "string" || !FIELD_TYPES.has(f.type)) {
        return `Tipo de campo inválido em ${fp}.`;
      }
      if (f.type === "select") {
        if (
          !Array.isArray(f.options) ||
          f.options.length === 0 ||
          f.options.some((o) => typeof o !== "string")
        ) {
          return `Campo select requer options em ${fp}.`;
        }
      }
    }
    return null;
  }

  if (component === "Timeline") {
    const err = assertAllowedKeys(props, new Set(["title", "events"]), path);
    if (err) return err;
    if (!Array.isArray(props.events)) {
      return `Timeline requer array events em ${path}.`;
    }
    const eventKeys = new Set([
      "id",
      "title",
      "date",
      "durationMinutes",
      "endDate",
      "owner",
      "status",
      "note",
    ]);
    for (let i = 0; i < props.events.length; i++) {
      const ev = props.events[i];
      const ep = `${path}.events[${i}]`;
      if (!isRecord(ev)) return `Evento inválido em ${ep}.`;
      const ekErr = assertAllowedKeys(ev, eventKeys, ep);
      if (ekErr) return ekErr;
      if (typeof ev.id !== "string" || !ev.id.trim())
        return `ID obrigatório em ${ep}.`;
      if (typeof ev.title !== "string" || !ev.title.trim())
        return `Título obrigatório em ${ep}.`;
      if (typeof ev.date !== "string" || !ev.date.trim())
        return `Data obrigatória em ${ep}.`;
      if (
        ev.durationMinutes !== undefined &&
        (typeof ev.durationMinutes !== "number" || ev.durationMinutes < 0)
      ) {
        return `durationMinutes inválido em ${ep}.`;
      }
      if (
        ev.status !== undefined &&
        (typeof ev.status !== "string" || !TIMELINE_STATUSES.has(ev.status))
      ) {
        return `Status inválido em ${ep}.`;
      }
    }
    return null;
  }

  if (component === "Board") {
    const err = assertAllowedKeys(
      props,
      new Set(["title", "readOnly", "columns"]),
      path,
    );
    if (err) return err;
    if (!Array.isArray(props.columns)) {
      return `Board requer array columns em ${path}.`;
    }
    const colKeys = new Set(["id", "title", "cards"]);
    const cardKeys = new Set(["id", "title", "subtitle", "tag", "owner"]);
    for (let i = 0; i < props.columns.length; i++) {
      const col = props.columns[i];
      const cp = `${path}.columns[${i}]`;
      if (!isRecord(col)) return `Coluna inválida em ${cp}.`;
      const ckErr = assertAllowedKeys(col, colKeys, cp);
      if (ckErr) return ckErr;
      if (typeof col.id !== "string" || !col.id.trim())
        return `ID obrigatório em ${cp}.`;
      if (typeof col.title !== "string" || !col.title.trim())
        return `Título obrigatório em ${cp}.`;
      if (!Array.isArray(col.cards)) return `cards deve ser array em ${cp}.`;
      for (let j = 0; j < col.cards.length; j++) {
        const card = col.cards[j];
        const cardPath = `${cp}.cards[${j}]`;
        if (!isRecord(card)) return `Card inválido em ${cardPath}.`;
        const cardErr = assertAllowedKeys(card, cardKeys, cardPath);
        if (cardErr) return cardErr;
        if (typeof card.id !== "string" || !card.id.trim())
          return `ID obrigatório em ${cardPath}.`;
        if (typeof card.title !== "string" || !card.title.trim())
          return `Título obrigatório em ${cardPath}.`;
      }
    }
    return null;
  }

  if (component === "Calculator") {
    const err = assertAllowedKeys(
      props,
      new Set(["title", "inputs", "outputs"]),
      path,
    );
    if (err) return err;
    if (!Array.isArray(props.inputs) || !Array.isArray(props.outputs)) {
      return `Calculator requer arrays inputs e outputs em ${path}.`;
    }
    const inputKeys = new Set([
      "id",
      "label",
      "defaultValue",
      "min",
      "max",
      "step",
      "unit",
    ]);
    const outputKeys = new Set([
      "id",
      "label",
      "formula",
      "format",
      "currency",
      "unit",
      "decimals",
    ]);
    const varNames = new Set<string>();
    for (let i = 0; i < props.inputs.length; i++) {
      const inp = props.inputs[i];
      const ip = `${path}.inputs[${i}]`;
      if (!isRecord(inp)) return `Input inválido em ${ip}.`;
      const ikErr = assertAllowedKeys(inp, inputKeys, ip);
      if (ikErr) return ikErr;
      if (typeof inp.id !== "string" || !SAFE_IDENT.test(inp.id)) {
        return `ID de variável inválido em ${ip}.`;
      }
      varNames.add(inp.id);
      if (typeof inp.label !== "string" || !inp.label.trim())
        return `Rótulo obrigatório em ${ip}.`;
      if (
        typeof inp.defaultValue !== "number" ||
        !Number.isFinite(inp.defaultValue)
      ) {
        return `defaultValue numérico obrigatório em ${ip}.`;
      }
    }
    for (let i = 0; i < props.outputs.length; i++) {
      const out = props.outputs[i];
      const op = `${path}.outputs[${i}]`;
      if (!isRecord(out)) return `Output inválido em ${op}.`;
      const okErr = assertAllowedKeys(out, outputKeys, op);
      if (okErr) return okErr;
      if (typeof out.id !== "string" || !out.id.trim())
        return `ID obrigatório em ${op}.`;
      if (typeof out.label !== "string" || !out.label.trim())
        return `Rótulo obrigatório em ${op}.`;
      if (typeof out.formula !== "string" || !out.formula.trim()) {
        return `Fórmula obrigatória em ${op}.`;
      }
      const check = validateFormulaSyntax(out.formula, varNames);
      if (!check.ok) {
        return `Fórmula inválida em ${op}: ${check.message}`;
      }
      if (
        out.format !== undefined &&
        (typeof out.format !== "string" || !CALC_FORMATS.has(out.format))
      ) {
        return `Formato inválido em ${op}.`;
      }
    }
    return null;
  }

  if (component === "ProgressGoals") {
    const err = assertAllowedKeys(props, new Set(["title", "goals"]), path);
    if (err) return err;
    if (!Array.isArray(props.goals)) {
      return `ProgressGoals requer array goals em ${path}.`;
    }
    const goalKeys = new Set([
      "id",
      "label",
      "current",
      "target",
      "unit",
      "deadline",
      "status",
    ]);
    for (let i = 0; i < props.goals.length; i++) {
      const goal = props.goals[i];
      const gp = `${path}.goals[${i}]`;
      if (!isRecord(goal)) return `Meta inválida em ${gp}.`;
      const gkErr = assertAllowedKeys(goal, goalKeys, gp);
      if (gkErr) return gkErr;
      if (typeof goal.id !== "string" || !goal.id.trim())
        return `ID obrigatório em ${gp}.`;
      if (typeof goal.label !== "string" || !goal.label.trim())
        return `Rótulo obrigatório em ${gp}.`;
      if (typeof goal.current !== "number" || !Number.isFinite(goal.current)) {
        return `Valor current numérico obrigatório em ${gp}.`;
      }
      if (
        typeof goal.target !== "number" ||
        !Number.isFinite(goal.target) ||
        goal.target <= 0
      ) {
        return `Meta target positiva obrigatória em ${gp}.`;
      }
      if (
        goal.status !== undefined &&
        (typeof goal.status !== "string" || !GOAL_STATUSES.has(goal.status))
      ) {
        return `Status inválido em ${gp}.`;
      }
    }
    return null;
  }

  if (component === "KpiCard") {
    const err = assertAllowedKeys(
      props,
      new Set([
        "label",
        "value",
        "delta",
        "trend",
        "caption",
        "format",
        "currency",
        "unit",
      ]),
      path,
    );
    if (err) return err;
    if (typeof props.label !== "string" || !props.label.trim()) {
      return `KpiCard requer label em ${path}.`;
    }
    if (typeof props.value !== "string" && typeof props.value !== "number") {
      return `KpiCard requer value string ou number em ${path}.`;
    }
    return null;
  }

  if (component === "FilterBar") {
    const err = assertAllowedKeys(props, new Set(["title", "filters"]), path);
    if (err) return err;
    if (!Array.isArray(props.filters) || props.filters.length === 0) {
      return `FilterBar requer ao menos um filtro em ${path}.filters.`;
    }
    return null;
  }

  if (component === "SourceNote") {
    const err = assertAllowedKeys(
      props,
      new Set(["text", "updatedAt", "href", "linkLabel"]),
      path,
    );
    if (err) return err;
    if (typeof props.text !== "string" || !props.text.trim()) {
      return `SourceNote requer text em ${path}.`;
    }
    if (
      typeof props.href === "string" &&
      !/^https?:\/\//i.test(props.href.trim())
    ) {
      return `SourceNote href deve usar http(s) em ${path}.`;
    }
    return null;
  }

  if (component === "Explorer") {
    const err = assertAllowedKeys(
      props,
      new Set([
        "title",
        "description",
        "askLabel",
        "controls",
        "outputs",
        "chart",
      ]),
      path,
    );
    if (err) return err;
    if (!Array.isArray(props.controls) || props.controls.length === 0) {
      return `Explorer requer controls em ${path}.`;
    }
    if (!Array.isArray(props.outputs) || props.outputs.length === 0) {
      return `Explorer requer outputs em ${path}.`;
    }
    const controlTypes = new Set(["slider", "number", "select", "toggle"]);
    const varNames = new Set<string>();
    for (let i = 0; i < Math.min(props.controls.length, 12); i++) {
      const c = props.controls[i];
      const cp = `${path}.controls[${i}]`;
      if (!isRecord(c)) return `Controle inválido em ${cp}.`;
      if (typeof c.id !== "string" || !SAFE_IDENT.test(c.id)) {
        return `ID de controle inválido em ${cp}.`;
      }
      varNames.add(c.id);
      if (typeof c.label !== "string" || !c.label.trim()) {
        return `Rótulo obrigatório em ${cp}.`;
      }
      if (typeof c.type !== "string" || !controlTypes.has(c.type)) {
        return `Tipo de controle inválido em ${cp}.`;
      }
    }
    for (let i = 0; i < Math.min(props.outputs.length, 12); i++) {
      const o = props.outputs[i];
      const op = `${path}.outputs[${i}]`;
      if (!isRecord(o)) return `Saída inválida em ${op}.`;
      if (typeof o.formula !== "string" || !o.formula.trim()) {
        return `Fórmula obrigatória em ${op}.`;
      }
      const check = validateFormulaSyntax(o.formula, varNames);
      if (!check.ok) {
        return `Fórmula inválida em ${op}: ${check.message}`;
      }
    }
    return null;
  }

  if (component === "Diagram") {
    const err = assertAllowedKeys(
      props,
      new Set(["title", "caption", "code"]),
      path,
    );
    if (err) return err;
    if (typeof props.code !== "string" || !props.code.trim()) {
      return `Diagram requer code em ${path}.`;
    }
    return null;
  }

  return null;
}
