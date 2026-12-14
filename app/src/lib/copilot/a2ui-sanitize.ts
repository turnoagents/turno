import { A2UI_CATALOG } from "@openbot/shared/a2ui-catalog";
import {
  capChartData,
  MAX_CHART_POINTS,
  MAX_DIAGRAM_NODES,
  MAX_EXPLORER_CONTROLS,
  MAX_MATH_FORMULA_CHARS,
  sanitizeMermaidSource,
} from "@openbot/shared/interactive-chat";
import i18n from "@/i18n";

/**
 * A generated interface rewritten so a component the catalog does not know cannot take it down.
 *
 * THE SDK REFUSES THE WHOLE SURFACE, NOT THE ONE PIECE. Given an operation naming a component it
 * cannot resolve, it draws "Part of this UI couldn't be shown." in English and drops everything that
 * rendered beside it — a valid table and title disappear because of one misspelt name (#107). The
 * catalog has 66 components and a model gets one wrong now and then, so the surface is rewritten
 * before the SDK sees it: the unknown component keeps its place in the tree and becomes a quiet line
 * in the person's language. Nothing valid moves.
 *
 * ONE NOTICE PER SURFACE, NOT ONE PER COMPONENT (CEO via Atlas, #107). Each replaced component used
 * to become its own warning, so a reply with three broken pieces showed three. A person reading the
 * answer does not need a count: they need to know that something is missing. So only the first
 * broken place carries the sentence, and the rest stay quiet — the place is kept, invisible, so no
 * valid parent points at a node that is gone.
 *
 * WHAT THE NOTICE IS NOT. It names no component: a name like `NaoExiste` is the model's vocabulary,
 * not the person's, and it made a small omission read like a fault they had to act on. It is not red
 * either: nothing failed on their side, and an error colour on every imperfect reply teaches people
 * to distrust good ones. The technical detail — which component, in which surface — goes to the
 * console, where whoever debugs an interface looks.
 *
 * The rewrite is narrow on purpose. Only a component name that the catalog lacks is replaced; a
 * known component with a bad prop is left exactly as it came, because the SDK's own handling of it
 * is the thing to fix next, not to paper over here.
 */
export type SanitizedSurface = {
  /** The same content when nothing was wrong: the caller can compare by identity. */
  content: unknown;
  /** One line per replaced component, for the console and for tests. */
  notices: string[];
};

const KNOWN = new Set(Object.keys(A2UI_CATALOG.components));

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The sentence a person reads, once per surface, where the first refused component was. */
function noticeText(): string {
  return i18n.t("Part of this answer couldn't be shown.");
}

/** The parts a notice is made of: a light information mark and one short line, both muted. */
function noticeParts(id: string): Record<string, unknown>[] {
  return [
    {
      id: `${id}__mark`,
      component: "Icon",
      name: "info",
      size: "sm",
      color: "tertiary",
    },
    {
      id: `${id}__text`,
      component: "Caption",
      text: noticeText(),
      color: "tertiary",
    },
  ];
}

/**
 * An unknown component's replacement: the notice when it is the first broken place, and a bare box
 * that keeps the id when it is not.
 *
 * THE SECOND AND LATER ONES KEEP THEIR PLACE AND NOTHING ELSE. A parent may still name this id, so
 * removing the node would give the SDK a second reason to refuse the surface; and a notice each
 * would put three warnings in a reply with three broken pieces.
 */
function replacementFor(
  entry: Record<string, unknown>,
  speaks: boolean,
): Record<string, unknown> {
  const id = String(entry.id ?? "notice");
  if (!speaks) return { id, component: "Box" };
  return {
    id,
    component: "Row",
    align: "center",
    gap: 2,
    role: "note",
    children: [`${id}__mark`, `${id}__text`],
  };
}

/**
 * Rewrite every unknown component in a surface activity's operations.
 *
 * The content of a `generative-ui-surface` activity is the only shape read; anything else is
 * returned untouched, and so is a surface whose components are all known.
 */
export function sanitizeSurface(content: unknown): SanitizedSurface {
  const surface = record(content);
  const operations = surface?.operations;
  if (!surface || !Array.isArray(operations)) return { content, notices: [] };

  const notices: string[] = [];
  /** How many broken components this whole surface has, across its operations. */
  let broken = 0;

  const sanitized = operations.map((operation) => {
    const op = record(operation);
    if (!op) return operation;
    for (const key of ["createSurface", "updateComponents"] as const) {
      const body = record(op[key]);
      const components = body?.components;
      if (!Array.isArray(components)) continue;
      const added: Record<string, unknown>[] = [];
      let touched = false;
      const next = components.map((entry) => {
        const piece = record(entry);
        // A component named by `{ component: "..." }` and one that names nothing: the catalog is
        // what decides, and a node with no name is the SDK's to refuse.
        if (!piece || typeof piece.component !== "string") return entry;
        if (!KNOWN.has(piece.component)) {
          touched = true;
          const id = String(piece.id ?? `notice-${broken + 1}`);
          notices.push(`${id}: ${piece.component}`);
          // ONE SENTENCE PER SURFACE: the first broken place speaks, the others keep only their place.
          const speaks = broken === 0;
          broken += 1;
          if (speaks) added.push(...noticeParts(id));
          return replacementFor(piece, speaks);
        }
        // Enforce limits & strip unsafe directives on interactive components without crashing.
        if (
          piece.component === "Chart" &&
          Array.isArray(piece.data) &&
          piece.data.length > MAX_CHART_POINTS
        ) {
          touched = true;
          const capped = capChartData(piece.data, MAX_CHART_POINTS);
          notices.push(
            `${String(piece.id ?? "chart")}: truncated ${capped.originalCount} points to ${capped.maxPoints}`,
          );
          return { ...piece, data: capped.data };
        }
        if (
          piece.component === "Explorer" &&
          Array.isArray(piece.controls) &&
          piece.controls.length > MAX_EXPLORER_CONTROLS
        ) {
          touched = true;
          notices.push(
            `${String(piece.id ?? "explorer")}: truncated ${piece.controls.length} controls to ${MAX_EXPLORER_CONTROLS}`,
          );
          return {
            ...piece,
            controls: piece.controls.slice(0, MAX_EXPLORER_CONTROLS),
          };
        }
        if (piece.component === "Diagram" && typeof piece.code === "string") {
          const check = sanitizeMermaidSource(piece.code, MAX_DIAGRAM_NODES);
          if (check.strippedDirectives > 0 || check.truncated) {
            touched = true;
            notices.push(
              `${String(piece.id ?? "diagram")}: sanitized diagram source`,
            );
            return { ...piece, code: check.source };
          }
        }
        if (piece.component === "Math") {
          const nextPiece: Record<string, unknown> = { ...piece };
          let mathTruncated = false;
          if (
            typeof piece.value === "string" &&
            piece.value.length > MAX_MATH_FORMULA_CHARS
          ) {
            nextPiece.value = `${piece.value.slice(0, MAX_MATH_FORMULA_CHARS)}…`;
            mathTruncated = true;
          }
          if (
            typeof piece.formula === "string" &&
            piece.formula.length > MAX_MATH_FORMULA_CHARS
          ) {
            // The ellipsis keeps the value one character over the limit, so `A2UIMath` takes its
            // raw-text fallback and shows the translated warning instead of silently rendering a
            // truncated formula as if it were complete.
            nextPiece.formula = `${piece.formula.slice(0, MAX_MATH_FORMULA_CHARS)}…`;
            mathTruncated = true;
          }
          if (
            typeof piece.text === "string" &&
            piece.text.length > MAX_MATH_FORMULA_CHARS
          ) {
            nextPiece.text = `${piece.text.slice(0, MAX_MATH_FORMULA_CHARS)}…`;
            mathTruncated = true;
          }
          if (mathTruncated) {
            touched = true;
            notices.push(
              `${String(piece.id ?? "math")}: truncated formula to ${MAX_MATH_FORMULA_CHARS} chars`,
            );
            return nextPiece;
          }
        }
        return entry;
      });
      if (!touched) continue;
      // The notice's own pieces follow the component they replace, in the same list.
      return {
        ...op,
        [key]: { ...body, components: [...next, ...added] },
      };
    }
    return operation;
  });

  if (notices.length === 0) return { content, notices: [] };
  /*
   * A WHOLE SURFACE THAT IS INVALID needs nothing extra: the first broken node is the root, so the
   * notice takes the surface's own place and no card is drawn around it. A card with only a line of
   * small text in it would read as empty.
   */
  return { content: { ...surface, operations: sanitized }, notices };
}
