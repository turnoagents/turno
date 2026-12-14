// Adapted from CopilotKit/OpenBot PR #2965, commit 4b3cb9f88dd425076108975fcb47140b2d53f4fd (MIT).
import {
  getOperationKind,
  getOperationSurfaceId,
  validateOperation,
} from "@copilotkit/shared";
import {
  A2UI_CATALOG,
  type A2UICatalog,
  buildGenerativeUiGuide,
  normalizeA2uiOperationCatalogId,
  READ_UI_GUIDE_DESCRIPTION,
  READ_UI_GUIDE_TOOL,
  RENDER_UI_DESCRIPTION,
  RENDER_UI_TOOL,
} from "@openbot/shared/a2ui-catalog";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";

export { READ_UI_GUIDE_TOOL, RENDER_UI_TOOL };

const parameters = z.object({
  target: z.string().min(1).max(64),
  operations: z.array(z.record(z.string(), z.unknown())).min(1).max(64),
});

const readUiGuideParameters = z.object({
  components: z
    .array(z.string().min(1).max(64))
    .max(64)
    .optional()
    .describe(
      'Optional component names to read (e.g. ["Table", "Form"]). Omit to read the full guide.',
    ),
  functions: z
    .array(z.string().min(1).max(64))
    .max(64)
    .optional()
    .describe(
      'Optional value function names to read (e.g. ["calc", "formatNumber"]). Omit to read the full guide.',
    ),
});

type RenderUiResult = {
  status: "rendered" | "rejected";
  applied: number;
  calls: number;
  rejected: { index: number; reason: string }[];
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function pathOf(value: unknown): string | undefined {
  const bound = record(value);
  return typeof bound?.["@path"] === "string" ? bound["@path"] : undefined;
}

/** Every component an operation adds, inline or in an update. */
function componentsOf(
  operation: Record<string, unknown>,
): Record<string, unknown>[] {
  const create = record(operation.createSurface);
  const update = record(operation.updateComponents);
  const components = create?.components ?? update?.components;
  return Array.isArray(components)
    ? components.map(record).filter((entry) => entry !== undefined)
    : [];
}

/**
 * An event that would send an obscured field's value to the agent.
 *
 * The model chooses the event's context, and a `{ "@path": "/x" }` entry there is copied into the
 * form action, which becomes a user message. An `obscured` TextField is a password box; its path
 * must never be one of them. The server refuses the whole call instead of drawing a form that would
 * leak what the person typed. A path bound in an earlier call is caught by the action sanitizer's
 * key rule, which strips password-named fields at any depth.
 */
function obscuredFieldProblem(
  operation: Record<string, unknown>,
): string | undefined {
  const components = componentsOf(operation);
  const obscured = new Set<string>();
  for (const component of components) {
    if (component.component !== "TextField" || component.variant !== "obscured")
      continue;
    const path = pathOf(component.value);
    if (path) obscured.add(path);
  }
  if (obscured.size === 0) return undefined;
  for (const component of components) {
    for (const [key, value] of Object.entries(component)) {
      if (!key.startsWith("on")) continue;
      const binding = record(value);
      const event = record(binding?.event);
      const context = record(event?.context);
      if (!context) continue;
      for (const [name, entry] of Object.entries(context)) {
        const path = pathOf(entry);
        if (path && obscured.has(path))
          return `${key}.${name} sends the obscured field ${path}`;
      }
    }
  }
  return undefined;
}

/**
 * The `read_ui_guide` tool a Bot calls on demand once it decides to draw an A2UI interface.
 *
 * Instead of injecting the full ~96 KB (~24k token) generative UI guide into every turn's prompt,
 * the prompt carries only a short notice and index. Calling `read_ui_guide` returns either the
 * full guide or the schemas of the requested `components` / `functions`.
 */
export function createReadUiGuideTool(
  options: { catalog?: A2UICatalog; fullGuideText?: string } = {},
): GrantedTool {
  const sourceCatalog = options.catalog ?? A2UI_CATALOG;
  return {
    name: READ_UI_GUIDE_TOOL,
    ref: "generative-ui/read_ui_guide",
    description: READ_UI_GUIDE_DESCRIPTION,
    parameters: readUiGuideParameters,
    reads: true,
    concurrent: true,
    audience: "customer",
    async execute(raw): Promise<string> {
      const parsed = readUiGuideParameters.safeParse(raw ?? {});
      if (!parsed.success) {
        return buildGenerativeUiGuide(sourceCatalog, {
          fullGuideText: options.fullGuideText,
        });
      }
      return buildGenerativeUiGuide(sourceCatalog, {
        components: parsed.data.components,
        functions: parsed.data.functions,
        fullGuideText: options.fullGuideText,
      });
    },
  };
}

/**
 * The `render_ui` tool a Hermes Bot calls through the Platform MCP.
 *
 * The browser's catalog is the same one the runtime draws with; this tool checks every A2UI
 * operation against it before the bridge is allowed to emit the AG-UI call. A component outside the
 * catalog is refused here, on the server, not only in the middleware that sees the browser stream.
 */
export function createRenderUiTool(): GrantedTool {
  return {
    name: RENDER_UI_TOOL,
    ref: "generative-ui/render_ui",
    description: RENDER_UI_DESCRIPTION,
    parameters,
    audience: "customer",
    async execute(raw): Promise<string> {
      const parsed = parameters.safeParse(raw);
      if (!parsed.success)
        return JSON.stringify({
          status: "rejected",
          applied: 0,
          calls: 0,
          rejected: [
            {
              index: 0,
              reason: (() => {
                const issue = parsed.error.issues[0];
                if (!issue) return "invalid render_ui arguments";
                const path = issue.path.join(".");
                return path ? `${path}: ${issue.message}` : issue.message;
              })(),
            },
          ],
        } satisfies RenderUiResult);

      const { target, operations } = parsed.data;
      if (!A2UI_CATALOG.targets.some((candidate) => candidate.id === target))
        return JSON.stringify({
          status: "rejected",
          applied: 0,
          calls: 0,
          rejected: [{ index: 0, reason: `unknown target "${target}"` }],
        } satisfies RenderUiResult);

      const known = new Set<string>();
      const rejected: { index: number; reason: string }[] = [];
      let applied = 0;
      let calls = 0;
      for (const [index, rawOperation] of operations.entries()) {
        const operation = normalizeA2uiOperationCatalogId(rawOperation);
        const surfaceId = getOperationSurfaceId(operation) ?? undefined;
        const verdict = validateOperation(operation, {
          manifest: A2UI_CATALOG,
          knownSurfaces: known,
          createdSurfaces: known,
          functions: A2UI_CATALOG.functions,
        });
        if (!verdict.ok) {
          rejected.push({ index, reason: verdict.reason });
          continue;
        }
        const secret = obscuredFieldProblem(operation);
        if (secret) {
          rejected.push({ index, reason: secret });
          continue;
        }
        if (getOperationKind(operation) === "createSurface" && surfaceId)
          known.add(surfaceId);
        if (getOperationKind(operation) === "callRendererFunction") calls++;
        applied++;
      }

      return JSON.stringify({
        status: rejected.length === 0 ? "rendered" : "rejected",
        applied,
        calls,
        rejected,
      } satisfies RenderUiResult);
    },
  };
}
