// Adapted from CopilotKit/OpenBot PR #2965, commit 4b3cb9f88dd425076108975fcb47140b2d53f4fd (MIT).
import catalog from "./a2ui-catalog.json";
import { EXPANDED_CATALOG_COMPONENTS } from "./page-blocks";

/**
 * The A2UI 1.0 catalog the browser draws from, generated from `OPENBOT_UI` by
 * `app/scripts/export-a2ui-catalog.ts`.
 *
 * The server uses the same component schemas for three things: the short index placed in a run's
 * context, the full guide served on demand by `read_ui_guide`, and `validateOperation` when a
 * `render_ui` call arrives. `app/tests/a2ui-catalog` fails when this file and `OPENBOT_UI` drift.
 */
export type A2UICatalog = {
  catalogId: string;
  catalogIds: string[];
  targets: {
    id: string;
    kind: "chat" | "inline";
    description?: string;
    components?: string[];
  }[];
  components: Record<
    string,
    {
      parameterOrder?: readonly string[];
      description?: string;
      props: Record<string, unknown>;
      events?: Record<
        string,
        { description?: string; parameters: Record<string, unknown> }
      >;
      slots?: Record<string, "single" | "multiple">;
    }
  >;
  functions: Record<
    string,
    {
      description?: string;
      parameters: Record<string, unknown>;
      requiresUserActivation?: boolean;
    }
  >;
};

const baseCatalog = catalog as A2UICatalog;

export const PRODUCT_UI_CATALOG_ID = "turno/ui@1";
export const LEGACY_UI_CATALOG_IDS = ["openbot/ui@1"] as const;

export function normalizeA2uiCatalogId(catalogId: string): string {
  return (LEGACY_UI_CATALOG_IDS as readonly string[]).includes(catalogId)
    ? PRODUCT_UI_CATALOG_ID
    : catalogId;
}

export function normalizeA2uiOperationCatalogId<T>(operation: T): T {
  if (!isRecord(operation) || !isRecord(operation.createSurface)) {
    return operation;
  }
  const rawId = operation.createSurface.catalogId;
  if (typeof rawId !== "string") return operation;
  const normalized = normalizeA2uiCatalogId(rawId);
  if (normalized === rawId) return operation;
  return {
    ...operation,
    createSurface: {
      ...operation.createSurface,
      catalogId: normalized,
    },
  };
}

export const CANVAS_TARGET_ID = "canvas";

export const CANVAS_TARGET_DESCRIPTION =
  "Side-by-side canvas panel beside the conversation (full-height sheet on mobile) for multi-view analyses, dashboards, and Live Pages that can be saved to a project.";

export const A2UI_CATALOG: A2UICatalog = {
  ...baseCatalog,
  catalogId: normalizeA2uiCatalogId(baseCatalog.catalogId),
  catalogIds: Array.from(
    new Set([
      normalizeA2uiCatalogId(baseCatalog.catalogId),
      ...baseCatalog.catalogIds,
      ...LEGACY_UI_CATALOG_IDS,
    ]),
  ),
  targets: baseCatalog.targets.some((t) => t.id === CANVAS_TARGET_ID)
    ? baseCatalog.targets
    : [
        ...baseCatalog.targets,
        {
          id: CANVAS_TARGET_ID,
          kind: "inline",
          description: CANVAS_TARGET_DESCRIPTION,
        },
      ],
  components: {
    ...baseCatalog.components,
    ...EXPANDED_CATALOG_COMPONENTS,
  },
};

export const RENDER_UI_TOOL = "render_ui";
export const READ_UI_GUIDE_TOOL = "read_ui_guide";

export const GENERATIVE_UI_GUIDE_CONTEXT_DESCRIPTION =
  "Generative UI guide — call render_ui according to these instructions to render rich UI in the host app.";

/**
 * The short guide on `render_ui`. The full component and function schemas stay behind
 * `read_ui_guide` so a turn that never draws does not pay ~24k input tokens for the catalog.
 */
export const RENDER_UI_DESCRIPTION = [
  "Draw or update an A2UI 1.0 interface in this conversation.",
  "Call read_ui_guide first when you decide to draw so you have the full component schemas and function signatures.",
  'Pass target: "chat" for a quick inline card or target: "canvas" for a side-by-side analysis/page, and operations: an array of A2UI operations, applied in order.',
  `Start with { version: "1.0", createSurface: { surfaceId, catalogId: "${PRODUCT_UI_CATALOG_ID}", dataModel: { ... } } }, then { version: "1.0", updateComponents: { surfaceId, components: [ ... ] } }.`,
  "Use Form/PageForm for a form, Table for a table, Timeline for dated events, Board for read-only columns/cards, Calculator for inputs with safe formulas, ProgressGoals for goal bars, TextField for an input, and Text/Title/Column/Row/Card for layout.",
  "Table takes columns (a string or { label }) and rows (arrays of cells).",
  'A Chart takes data, xKey and series, where each series is { key, label } — the label is what the legend and the tooltip read, so name it in the person\'s words ("Receita"), never leave it as the field key.',
  'A field value that reads the data model is { "@path": "/field" }. A Button inside a Form with submit: true sends the form: bind the Form\'s onSubmit to { event: { name: "submit", context: { nome: { "@path": "/nome" } } } }, so the answers come back to you as the next message.',
  "Only the catalog components are accepted; an unknown component is refused by the server. Never ask for passwords or secrets: an obscured TextField may not be sent through a form event, and the server refuses a form that refers to one.",
].join(" ");

export const READ_UI_GUIDE_DESCRIPTION = [
  "Read the A2UI 1.0 generative UI guide and component catalog before calling render_ui.",
  'Pass components (e.g. ["Table", "Form"]) or functions (e.g. ["calc", "formatNumber"]) to inspect specific schemas, or call with {} to read the complete guide.',
].join(" ");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Extract the catalog advertised on `forwardedProps.copilotkit.ui` when the client sent an inline
 * catalog, falling back to `A2UI_CATALOG`.
 */
export function extractGenerativeUiCatalog(
  forwardedProps: unknown,
): A2UICatalog {
  if (!isRecord(forwardedProps) || !isRecord(forwardedProps.copilotkit))
    return A2UI_CATALOG;
  const ui = forwardedProps.copilotkit.ui;
  if (!isRecord(ui) || !isRecord(ui["1.0"])) return A2UI_CATALOG;
  const inline = ui["1.0"].inlineCatalogs;
  if (!Array.isArray(inline) || !isRecord(inline[0])) return A2UI_CATALOG;
  const candidate = inline[0];
  const rawCatalogId =
    typeof candidate.catalogId === "string"
      ? candidate.catalogId
      : A2UI_CATALOG.catalogId;
  const catalogId = normalizeA2uiCatalogId(rawCatalogId);
  const components = isRecord(candidate.components)
    ? (candidate.components as A2UICatalog["components"])
    : A2UI_CATALOG.components;
  const functions = isRecord(candidate.functions)
    ? (candidate.functions as A2UICatalog["functions"])
    : {};
  const targets =
    isRecord(ui.metadata) &&
    isRecord(ui.metadata.extensions) &&
    Array.isArray(ui.metadata.extensions.copilotkit_targets)
      ? (ui.metadata.extensions.copilotkit_targets as A2UICatalog["targets"])
      : A2UI_CATALOG.targets;
  return {
    catalogId,
    catalogIds: Array.from(
      new Set([catalogId, rawCatalogId, ...LEGACY_UI_CATALOG_IDS]),
    ),
    targets,
    components,
    functions,
  };
}

/**
 * The short notice kept in the prompt/context on every turn in place of the ~96 KB (~24k token)
 * full catalog guide. It tells the model that generative UI is available, lists the catalog IDs,
 * targets, component names, and value function names, and instructs the model to call
 * `read_ui_guide` once it decides to draw.
 */
export function buildGenerativeUiGuideNotice(
  sourceCatalog: A2UICatalog = A2UI_CATALOG,
): string {
  const componentNames = Object.keys(sourceCatalog.components);
  const functionNames = Object.keys(sourceCatalog.functions);
  const targets =
    sourceCatalog.targets.length > 0
      ? sourceCatalog.targets
          .map(
            (target) =>
              `${target.id} (${target.kind}${target.description ? `: ${target.description}` : ""})`,
          )
          .join(", ")
      : "chat (chat)";
  return [
    "# Generative UI (A2UI v1.0 — guide available on demand)",
    `Catalog ID: \`${sourceCatalog.catalogId}\``,
    `Targets: ${targets}`,
    `Available components (${componentNames.length}): ${componentNames.join(", ") || "none"}.`,
    ...(functionNames.length > 0
      ? [
          `Available value functions (${functionNames.length}): ${functionNames.join(", ")}.`,
        ]
      : []),
    `When an interface is useful, call \`${READ_UI_GUIDE_TOOL}\` first to read the full A2UI 1.0 protocol and component schemas (or pass \`components\` / \`functions\` to read only the entries you need), then draw with \`${RENDER_UI_TOOL}\` and \`target: "chat"\`.`,
  ].join("\n");
}

function formatSchemaProp(
  name: string,
  schema: Record<string, unknown>,
  required: boolean,
): string {
  const type =
    typeof schema.type === "string"
      ? schema.type
      : Array.isArray(schema.anyOf)
        ? schema.anyOf
            .map((branch) =>
              isRecord(branch) && typeof branch.type === "string"
                ? branch.type
                : "value",
            )
            .join(" | ")
        : "value";
  const enumValues = Array.isArray(schema.enum)
    ? ` (${schema.enum.map((item) => JSON.stringify(item)).join(" | ")})`
    : "";
  const description =
    typeof schema.description === "string" ? ` — ${schema.description}` : "";
  return `  - \`${name}\`: ${type}${enumValues}${required ? " (required)" : ""}${description}`;
}

/**
 * Build the complete A2UI 1.0 generative UI guide, or the requested slice when `components` or
 * `functions` filters are supplied to `read_ui_guide`.
 */
export function buildGenerativeUiGuide(
  sourceCatalog: A2UICatalog = A2UI_CATALOG,
  filter?: {
    components?: readonly string[];
    functions?: readonly string[];
    fullGuideText?: string;
  },
): string {
  const requestedComponents =
    filter?.components
      ?.map((name) => name.trim())
      .filter((name) => name.length > 0) ?? [];
  const requestedFunctions =
    filter?.functions
      ?.map((name) => name.trim())
      .filter((name) => name.length > 0) ?? [];
  const hasFilter =
    requestedComponents.length > 0 || requestedFunctions.length > 0;

  if (!hasFilter && filter?.fullGuideText) {
    return filter.fullGuideText;
  }

  const componentLookup = new Map(
    Object.entries(sourceCatalog.components).map(([name, entry]) => [
      name.toLowerCase(),
      [name, entry] as const,
    ]),
  );
  const functionLookup = new Map(
    Object.entries(sourceCatalog.functions).map(([name, entry]) => [
      name.toLowerCase(),
      [name, entry] as const,
    ]),
  );

  const selectedComponents =
    requestedComponents.length > 0
      ? requestedComponents.flatMap((wanted) => {
          const match = componentLookup.get(wanted.toLowerCase());
          return match ? [match] : [];
        })
      : requestedFunctions.length > 0
        ? []
        : Object.entries(sourceCatalog.components);

  const selectedFunctions =
    requestedFunctions.length > 0
      ? requestedFunctions.flatMap((wanted) => {
          const match = functionLookup.get(wanted.toLowerCase());
          return match ? [match] : [];
        })
      : requestedComponents.length > 0
        ? []
        : Object.entries(sourceCatalog.functions);

  const unknownComponents = requestedComponents.filter(
    (wanted) => !componentLookup.has(wanted.toLowerCase()),
  );
  const unknownFunctions = requestedFunctions.filter(
    (wanted) => !functionLookup.has(wanted.toLowerCase()),
  );

  const lines: string[] = [
    "# Generative UI (A2UI)",
    "",
    "The host app can render rich UI surfaces from A2UI v1.0 operations.",
    `Call the \`${RENDER_UI_TOOL}\` tool with:`,
    '- `target`: `"chat"`',
    "- `operations`: an array of A2UI v1.0 operations applied in order:",
    `  1. \`{ version: "1.0", createSurface: { surfaceId: "<id>", catalogId: "${sourceCatalog.catalogId}", dataModel: { ... } } }\``,
    '  2. `{ version: "1.0", updateComponents: { surfaceId: "<id>", components: [ { id: "root", component: "Column", children: [...] }, ... ] } }`',
    '  3. `{ version: "1.0", updateDataModel: { surfaceId: "<id>", path: "/field", value: ... } }` (optional update)',
    '  4. `{ version: "1.0", deleteSurface: { surfaceId: "<id>" } }` (optional removal)',
    "",
    "## Data binding & events",
    '- Bind any prop to the surface data model with `{ "@path": "/field" }`.',
    '- Derive values with catalog functions: `{ call: "calc", args: { op: "mul", a: { "@path": "/qty" }, b: 12 } }`.',
    '- A `Button` with `submit: true` inside a `Form` triggers the `Form`\'s `onSubmit` event (`{ event: { name: "submit", context: { field: { "@path": "/field" } } } }`).',
    "- Never bind an `obscured` `TextField` path into an event context; the server rejects forms that leak secret fields.",
  ];

  if (unknownComponents.length > 0) {
    lines.push(
      "",
      `Unknown components requested: ${unknownComponents.join(", ")}. Available components: ${Object.keys(sourceCatalog.components).join(", ")}.`,
    );
  }
  if (unknownFunctions.length > 0) {
    lines.push(
      "",
      `Unknown functions requested: ${unknownFunctions.join(", ")}. Available functions: ${Object.keys(sourceCatalog.functions).join(", ")}.`,
    );
  }

  if (selectedComponents.length > 0) {
    lines.push("", `## Components (\`${sourceCatalog.catalogId}\`)`);
    for (const [name, component] of selectedComponents) {
      lines.push(
        "",
        `### ${name}`,
        ...(component.description ? [component.description] : []),
      );
      const props = isRecord(component.props) ? component.props : {};
      const properties = isRecord(props.properties) ? props.properties : {};
      const requiredSet = new Set(
        Array.isArray(props.required)
          ? props.required.filter(
              (item): item is string => typeof item === "string",
            )
          : [],
      );
      const propNames = Object.keys(properties);
      if (propNames.length > 0) {
        lines.push("Props:");
        for (const propName of propNames) {
          const propSchema = properties[propName];
          if (isRecord(propSchema)) {
            lines.push(
              formatSchemaProp(propName, propSchema, requiredSet.has(propName)),
            );
          }
        }
      }
      if (component.slots && Object.keys(component.slots).length > 0) {
        lines.push(
          `Slots: ${Object.entries(component.slots)
            .map(([slot, arity]) => `\`${slot}\` (${arity})`)
            .join(", ")}`,
        );
      }
      if (component.events && Object.keys(component.events).length > 0) {
        lines.push(
          `Events: ${Object.entries(component.events)
            .map(
              ([eventName, eventSpec]) =>
                `\`${eventName}\`${eventSpec.description ? ` (${eventSpec.description})` : ""}`,
            )
            .join(", ")}`,
        );
      }
    }
  }

  if (selectedFunctions.length > 0) {
    lines.push("", "## Value functions");
    for (const [name, fn] of selectedFunctions) {
      lines.push(
        "",
        `### ${name}`,
        ...(fn.description ? [fn.description] : []),
        `Parameters: \`${JSON.stringify(fn.parameters)}\``,
      );
    }
  }

  return lines.join("\n");
}

/**
 * Whether an AG-UI `context` entry is the runtime's generative UI guide entry.
 */
export function isGenerativeUiGuideContext(entry: {
  description?: unknown;
  value?: unknown;
}): boolean {
  return (
    typeof entry.description === "string" &&
    entry.description.startsWith("Generative UI guide")
  );
}

/**
 * Read the full generative UI guide text that `@copilotkit/runtime`'s `GenerativeUIMiddleware`
 * placed in `input.context`, when present and not yet compacted.
 */
export function readRuntimeGenerativeUiGuide(
  context: readonly { description: string; value: string }[] | undefined,
): string | undefined {
  if (!context) return undefined;
  const entry = context.find(
    (candidate) =>
      isGenerativeUiGuideContext(candidate) &&
      !candidate.value.includes("guide available on demand"),
  );
  return entry?.value;
}

/**
 * Replace any full generative UI guide entry in `context` with the short on-demand notice, and
 * optionally insert the notice when generative UI is offered on a run that did not pass through
 * `GenerativeUIMiddleware`.
 */
export function compactGenerativeUiContext<
  T extends { description: string; value: string },
>(
  context: readonly T[],
  options: {
    catalog?: A2UICatalog;
    includeWhenMissing?: boolean;
  } = {},
): T[] {
  const notice = buildGenerativeUiGuideNotice(options.catalog ?? A2UI_CATALOG);
  let seenGuide = false;
  const compacted: T[] = [];
  for (const entry of context) {
    if (!isGenerativeUiGuideContext(entry)) {
      compacted.push(entry);
      continue;
    }
    if (seenGuide) continue;
    seenGuide = true;
    compacted.push({
      ...entry,
      value: notice,
    });
  }
  if (!seenGuide && options.includeWhenMissing) {
    compacted.push({
      description: GENERATIVE_UI_GUIDE_CONTEXT_DESCRIPTION,
      value: notice,
    } as T);
  }
  return compacted;
}
