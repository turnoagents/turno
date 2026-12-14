// Ported from CopilotKit/OpenBot #3117, commit a1e6dc660dacabd20fe886c6b320e39049b8e6cc (MIT).
import { normalizeA2uiOperationCatalogId } from "@openbot/shared/a2ui-catalog";
import { useGenerativeUIRuntime } from "@/lib/turno-chat/generative-ui-native";

/**
 * A SURFACE THE RUNTIME DREW EXISTS, EVEN WHEN ONE OF ITS PARTS COULD NOT BE SHOWN.
 *
 * A Bot often sends a whole answer in one `createSurface` that carries every component inline.
 * Splitting inline components into individual `updateComponents` operations lets the browser
 * reject only the offending component while keeping the surface alive so the rest renders and a
 * follow-up can fix the rejected part.
 */

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * One operation, as the operations the browser applies: a `createSurface` with inline components
 * becomes the `createSurface` without them, then one `updateComponents` per component, in order.
 */
function splitOperation(operation: unknown): unknown[] {
  const normalized = normalizeA2uiOperationCatalogId(operation);
  if (!isRecord(normalized) || !isRecord(normalized.createSurface))
    return [normalized];
  const { components, ...create } = normalized.createSurface;
  if (!Array.isArray(components) || components.length === 0)
    return [normalized];
  const surfaceId = create.surfaceId;
  return [
    { ...normalized, createSurface: create },
    ...components.map((component) => ({
      version: normalized.version,
      updateComponents: { surfaceId, components: [component] },
    })),
  ];
}

/**
 * A surface activity's content with each part of an inline `createSurface` applied on its own,
 * normalizing legacy `openbot/ui@1` catalog ids to `turno/ui@1`.
 * Content with nothing to split or normalize is returned as it came, the same object.
 */
export function withPartsAppliedApart<T>(content: T): T {
  if (!isRecord(content) || !Array.isArray(content.operations)) return content;
  const operations = content.operations as unknown[];
  const needsTransform = operations.some((operation) => {
    if (!isRecord(operation) || !isRecord(operation.createSurface))
      return false;
    if (
      Array.isArray(operation.createSurface.components) &&
      operation.createSurface.components.length > 0
    ) {
      return true;
    }
    return normalizeA2uiOperationCatalogId(operation) !== operation;
  });
  if (!needsTransform) return content;
  return { ...content, operations: operations.flatMap(splitOperation) };
}

type Manager = NonNullable<
  ReturnType<typeof useGenerativeUIRuntime>
>["manager"];

/** The managers already reading surfaces this way. */
const reading = new WeakSet<Manager>();

/** Make one manager read every surface with its parts applied apart. Once per manager. */
export function readPartsApart(manager: Manager): void {
  if (reading.has(manager)) return;
  reading.add(manager);
  const ingest = manager.ingest.bind(manager);
  manager.ingest = (...args: Parameters<Manager["ingest"]>) => {
    const [threadId, agentId, content] = args;
    return ingest(threadId, agentId, withPartsAppliedApart(content));
  };
}

/**
 * Mounted once, inside the chat provider and before everything that draws a surface: from the
 * first surface on, a drawn surface with one part that doesn't fit is still a surface. Renders nothing.
 */
export function SurfaceLifecycle(): null {
  const runtime = useGenerativeUIRuntime();
  if (runtime) readPartsApart(runtime.manager);
  return null;
}
