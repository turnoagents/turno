// Ported and adapted from CopilotKit/OpenBot #3117, commit a1e6dc660dacabd20fe886c6b320e39049b8e6cc (MIT).
import type { PageBlock, PageDocument } from "@openbot/shared/pages";

type SurfaceComponent = Record<string, unknown> & {
  id?: unknown;
  component?: unknown;
};

function tidy(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.replace(/\s+/g, " ").trim();
  return clean ? clean : undefined;
}

/**
 * The components an A2UI surface shows now, in the order the Bot first wrote them: those a
 * `createSurface` carried inline and those `updateComponents` sent, each as its latest version, so a
 * follow-up that renamed the heading is read by its new name.
 */
export function surfaceComponents(content: unknown): SurfaceComponent[] {
  const operations = (content as { operations?: unknown } | null)?.operations;
  if (!Array.isArray(operations)) return [];
  const byId = new Map<unknown, SurfaceComponent>();
  const unnamed: SurfaceComponent[] = [];
  for (const operation of operations) {
    const part = operation as {
      createSurface?: { components?: unknown };
      updateComponents?: { components?: unknown };
    } | null;
    const components =
      part?.updateComponents?.components ?? part?.createSurface?.components;
    if (!Array.isArray(components)) continue;
    for (const component of components as SurfaceComponent[]) {
      if (!component || typeof component !== "object") continue;
      if (typeof component.id !== "string") unnamed.push(component);
      // A Map keeps the place a key was first set; setting it again only changes its value.
      else byId.set(component.id, component);
    }
  }
  return [...byId.values(), ...unnamed];
}

/** The canvas's target id, as the run names it to the model (canvas.tsx). */
export const CANVAS_TARGET = "canvas";

/**
 * Whether an activity is a canvas surface that has nothing to show yet: its `createSurface` arrived
 * with no components and no root has followed. It has no row in the conversation until its root
 * arrives (`toVisibleChatItems`); a card for it would open an empty canvas.
 */
export function isEmptyCanvasSurface(message: {
  role?: unknown;
  activityType?: unknown;
  content?: unknown;
}): boolean {
  if (message.role !== "activity") return false;
  if (message.activityType !== "generative-ui-surface") return false;
  const content = message.content as { target?: unknown } | null | undefined;
  return content?.target === CANVAS_TARGET && !surfaceHasRoot(content);
}

/**
 * Whether an A2UI surface has anything to show: a component with id "root", inline in its
 * `createSurface` or sent by `updateComponents`.
 */
export function surfaceHasRoot(content: unknown): boolean {
  return surfaceComponents(content).some(
    (component) => component.id === "root",
  );
}

const HEADING_SIZES = new Set(["lg", "xl", "2xl", "3xl", "4xl"]);

/**
 * An A2UI surface's heading: a Card's title, or its first heading line of text (a Title, a heading
 * variant, a strong or large line, or a Markdown heading).
 */
export function surfaceTitle(content: unknown): string | undefined {
  const components = surfaceComponents(content);
  for (const component of components)
    if (component.component === "Card") {
      const title = tidy(component.title);
      if (title) return title;
    }
  for (const component of components) {
    if (component.component === "Title") {
      const title = tidy(component.text);
      if (title) return title;
    }
    if (component.component !== "Text") continue;
    const markdownHeading =
      typeof component.text === "string" && /^\s*#{1,3}\s/.test(component.text);
    const heading =
      markdownHeading ||
      component.strong === true ||
      (typeof component.size === "string" &&
        HEADING_SIZES.has(component.size)) ||
      (typeof component.variant === "string" &&
        /^h[1-3]$/.test(component.variant));
    if (!heading) continue;
    const title = tidy(
      markdownHeading
        ? String(component.text)
            .trim()
            .split("\n")[0]
            ?.replace(/^#{1,3}\s+/, "")
            .replace(/\*\*/g, "")
        : component.text,
    );
    if (title) return title;
  }
  return undefined;
}

/**
 * Converts a live A2UI canvas surface's operations into a declarative `PageDocument` (v1) that
 * passes `server/src/pages/sanitize.ts` when saved via "Salvar no projeto".
 */
export function surfaceToPageDocument(content: unknown): PageDocument {
  const components = surfaceComponents(content);
  const blocks: PageBlock[] = [];
  const usedIds = new Set<string>();
  let seq = 1;

  for (const entry of components) {
    const componentName =
      typeof entry.component === "string" ? entry.component.trim() : "";
    if (!componentName) continue;
    // Skip pure layout wrapper root when extracting flat blocks.
    if (
      entry.id === "root" &&
      (componentName === "Column" || componentName === "Box") &&
      components.length > 1
    ) {
      continue;
    }
    const rawId =
      typeof entry.id === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(entry.id)
        ? entry.id
        : `block_${seq++}`;
    let id = rawId;
    while (usedIds.has(id)) {
      id = `${rawId}_${seq++}`;
    }
    usedIds.add(id);

    const {
      id: _id,
      component: _comp,
      children: _children,
      title,
      ...rest
    } = entry;
    blocks.push({
      id,
      component: componentName,
      props: rest,
      ...(typeof title === "string" && title.trim()
        ? { title: title.trim() }
        : {}),
    });
  }

  return {
    schemaVersion: 1,
    layout: "stack",
    blocks,
  };
}
