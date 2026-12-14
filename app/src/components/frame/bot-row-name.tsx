import { useLayoutEffect, useRef, useState } from "react";

/**
 * A Bot's name and its role in one sidebar row, with the name first in line (#376, D01 r2).
 *
 * THE NAME HAS PRIORITY, AND THE ROLE IS ALL OR NOTHING. Two truncating spans in a flex row split
 * the shortage between them: a 216 px sidebar cut "Turno" to "Tur…" while "· Trabalho do dia a
 * dia" kept its own ellipsis, and a long name left a lone "·" on the row. The rule the CEO's
 * sidebar follows is the other way round:
 *
 *  1. both whole, when both fit;
 *  2. otherwise the name gives up characters to the role, never below twelve of them;
 *  3. the role is drawn whole when the room left holds it, and cut only when it is long;
 *  4. and it is dropped entirely when what is left is too small to read. A role is never cut down
 *     to its separator: "·" on its own is the shape this rule exists to prevent.
 *
 * HOW IT MEASURES WITHOUT COPYING THE ROW: the name's natural width is its span's `scrollWidth`, and
 * the role's comes from one hidden copy of "· role". The twelve-character minimum is taken from
 * the name's own advance widths — no second copy of the name in the DOM, which would make every
 * screen reader and every query for the name see it twice.
 */
const GAP = 4; // `gap-1`
/** Sub-pixel slack: the widths are fractional and the browser rounds the painted box. */
const SLACK = 2;
/** Below this a role is not worth the space it takes from the name: "· RH" is about 22 px. */
const ROLE_MIN = 16;
/**
 * A role that has to be cut needs this much room, or it goes entirely. "· C…" names nothing and
 * still took the space from the name.
 */
const ROLE_CUT_MIN = 40;
/** The name is never cut below this many of its characters to make room for the role. */
export const NAME_MIN_CHARS = 12;

export type RowDecision =
  | { kind: "none" }
  /** Both whole. */
  | { kind: "whole" }
  /** The name whole; the role cut to `maxRole`, the room the name left it. */
  | { kind: "role-cut"; maxRole: number }
  /** The role whole, at its own width; the name cut to fit around it. */
  | { kind: "name-cut" }
  /** Both cut: the name down to its twelve characters, the role to the rest. */
  | { kind: "both-cut"; maxRole: number };

/** What the row does, given the natural widths in CSS pixels. Pure, so it is tested. */
export function decideRow(input: {
  /** The row's width for the name and the role together. */
  available: number;
  /** The name's width if nothing cut it. */
  name: number;
  /** "· role", separator included, at its own size. */
  role: number;
  /** The width of the name's first {@link NAME_MIN_CHARS} characters. */
  nameMin: number;
  gap?: number;
  roleMin?: number;
}): RowDecision {
  const gap = input.gap ?? GAP;
  const roleMin = input.roleMin ?? ROLE_MIN;
  if (input.role < roleMin) return { kind: "none" };
  const room = input.available - gap - SLACK;

  // 1. Both whole.
  if (input.name + input.role <= room) return { kind: "whole" };

  /*
   * 2. THE NAME GIVES UP CHARACTERS, NEVER THE ROLE ITS WHOLE WIDTH. This is the case the 390 row
   * needed: a long name and a short role ("· CFO", about 29 px) — cutting the name to twelve
   * characters leaves room for the role exactly as written, so it is not cut at all.
   */
  if (input.nameMin + input.role <= room) return { kind: "name-cut" };

  // 3. The name whole, the role cut to what is left — if that is enough to read.
  if (input.name + ROLE_CUT_MIN <= room)
    return { kind: "role-cut", maxRole: room - input.name };

  // 4. Both cut: the name down to twelve characters and the role to the rest.
  const maxRole = room - input.nameMin;
  if (maxRole >= ROLE_CUT_MIN) return { kind: "both-cut", maxRole };

  // 5. Nothing left worth showing: the name has the row.
  return { kind: "none" };
}

/**
 * The row as it is read. Kept apart from the measuring so the drawing can be tested without a
 * layout engine.
 */
export function NameAndRole({
  decision,
  name,
  title,
}: {
  name: string;
  decision: RowDecision;
  title?: string;
}) {
  /*
   * THE LAYOUT FOLLOWS THE DECISION, so flexbox cannot undo it. The name keeps its own width
   * whenever it is whole; as `flex-1` with a zero base, a sub-pixel overflow shaved its last
   * letter even when the decision said it fits, and the capture read "Tur…" beside a role.
   */
  /*
   * THE NAME NEVER OVERFLOWS, WHATEVER THE MEASURE SAID. The first version gave the name
   * `shrink-0` whenever the decision said "whole", and in the mounted app the row's content box was
   * narrower than the width the decision had read: an 80-character name went back to painting
   * 493 px across the sidebar — the D01 defect itself. So the name always takes the room that is
   * left (`flex-1`, truncating); the role is the one that holds its width when the decision says
   * it is whole, and gives way when the decision says it is cut.
   */
  /*
   * THE ROLE ALWAYS GIVES WAY FIRST (CEO 14/12: "I… · Frontend & UI/UX"). When the row is narrower
   * than the measure said (a time or a badge arriving after it, a font still loading), a role held
   * at its width took the whole shortage out of the name. It shrinks a hundred times faster than
   * the name, so the name is the last thing cut, whatever the decision read. The one exception is
   * "name-cut": a long name already measured down to its twelve characters beside a short role.
   */
  return (
    <span
      className="flex min-w-0 flex-1 items-baseline gap-1"
      data-testid="ws-bot-line"
    >
      {/*
       * The full name is the row's own tooltip (the <a> carries "Brook — CTO"), so this span does
       * not repeat it: a `title` here would be a second copy of the same text on screen.
       */}
      <span
        className={"min-w-0 max-w-fit flex-1 truncate"}
        data-testid="ws-bot-name"
      >
        {name}
      </span>
      {title && decision.kind !== "none" ? (
        <span
          className={
            decision.kind === "name-cut"
              ? "min-w-0 shrink-0 truncate text-[12px] font-normal text-(--text-faint)"
              : "min-w-0 shrink-[100] truncate text-[12px] font-normal text-(--text-faint)"
          }
          data-testid="ws-bot-role"
          style={
            decision.kind === "role-cut" || decision.kind === "both-cut"
              ? { maxWidth: decision.maxRole }
              : undefined
          }
          title={title}
        >
          · {title}
        </span>
      ) : null}
    </span>
  );
}

export function BotRowName({ name, title }: { name: string; title?: string }) {
  const holder = useRef<HTMLSpanElement>(null);
  const roleMirror = useRef<HTMLSpanElement>(null);
  const nameMirror = useRef<HTMLSpanElement>(null);
  const minMirror = useRef<HTMLSpanElement>(null);
  /*
   * BOTH WHOLE UNTIL MEASURED is the safe first answer: a layout effect runs before the frame is
   * painted, so the corrected decision is what a person sees. A row whose width cannot be read (a
   * collapsed sidebar, or a page drawn without a layout engine) keeps the readable version instead
   * of an empty line.
   */
  const [decision, setDecision] = useState<RowDecision>(
    title ? { kind: "whole" } : { kind: "none" },
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `name` and `title` are the trigger — new text is measured again; the nodes are refs.
  useLayoutEffect(() => {
    const contents = holder.current;
    const nameNode = nameMirror.current;
    const roleNode = roleMirror.current;
    const minNode = minMirror.current;
    if (!contents || !nameNode || !roleNode || !minNode) return;
    /*
     * THE ROOM IS THE LINE'S OWN, NOT THE ROW'S. Reading the row's <a> counted the face and the
     * hour as if they were the name's room, and the decision then said "both fit" for a name that
     * had 19 px: the line's `<span>` is what the name and the role actually share.
     */
    const row = contents.querySelector<HTMLElement>(
      '[data-testid="ws-bot-line"]',
    );
    if (!row) return;
    /*
     * The copies are emptied once measured, so their text is not a second copy of the row in the
     * page. The numbers are kept here: a later resize only has to redo the arithmetic.
     */
    let nameWidth: number | null = null;
    let roleWidth: number | null = null;
    let nameMinWidth: number | null = null;
    /** Reads a copy's width and empties it in the same pass, so its text never lingers. */
    const measure = (
      node: HTMLSpanElement,
      fill: () => void,
      read: (node: HTMLSpanElement) => number,
    ): number => {
      fill();
      const width = read(node);
      node.textContent = "";
      return width;
    };
    const decide = () => {
      if (nameWidth === null)
        nameWidth = measure(
          nameNode,
          () => {
            nameNode.textContent = name;
          },
          // Fractional and rounded up: `scrollWidth` rounds down, and two such reads cost the
          // sub-pixel that turned a whole "Turno" into "Tur…" on a 2x screen (#843).
          (node) =>
            Math.ceil(node.getBoundingClientRect().width) || node.scrollWidth,
        );
      if (roleWidth === null)
        roleWidth = measure(
          roleNode,
          () => {
            // As drawn: "· role". The copy without the separator read 6 px short, and the row
            // said "both whole" for a name that then lost its last letters (#843).
            roleNode.textContent = `· ${roleText}`;
          },
          // Fractional and rounded up: `scrollWidth` rounds down, and two such reads cost the
          // sub-pixel that turned a whole "Turno" into "Tur…" on a 2x screen (#843).
          (node) =>
            Math.ceil(node.getBoundingClientRect().width) || node.scrollWidth,
        );
      if (nameMinWidth === null)
        nameMinWidth = measure(
          minNode,
          () => {
            minNode.textContent = name.slice(0, NAME_MIN_CHARS);
          },
          (node) =>
            Math.ceil(node.getBoundingClientRect().width) || node.scrollWidth,
        );
      const available = row.clientWidth;
      if (available <= 0) return;
      const next = decideRow({
        available,
        // The copy carries the whole name at the row's own type, so this is its natural width.
        name: nameWidth,
        role: roleWidth,
        nameMin: nameMinWidth,
      });
      setDecision((current) =>
        current.kind === next.kind &&
        (current.kind === "whole" ||
          current.kind === "none" ||
          (next.kind === current.kind &&
            "maxRole" in current &&
            "maxRole" in next &&
            current.maxRole === next.maxRole))
          ? current
          : next,
      );
    };
    decide();
    /*
     * THE FIRST PASS CAN ARRIVE BEFORE THE TEXT HAS A WIDTH. In the mounted app the effect runs
     * before the font is applied, so the hidden copy measured 0 px and the role stayed hidden for
     * ever — the observer only fired on a resize of the row, which never happened. The next frame
     * measures again, and the copies are observed too, so a role whose width changes is re-decided.
     */
    const frame = requestAnimationFrame(decide);
    const observer = new ResizeObserver(decide);
    observer.observe(row);
    observer.observe(roleNode);
    observer.observe(minNode);
    /*
     * THE NAME'S WIDTH IS KEPT FROM THE FIRST READ, so a read taken in the fallback font stayed:
     * Inter is wider, the decision said "both whole" and the name painted "Tur…" beside a whole
     * role (#843). Once the fonts are in, every width is read again.
     */
    let live = true;
    document.fonts?.ready.then(() => {
      if (!live) return;
      nameWidth = null;
      roleWidth = null;
      nameMinWidth = null;
      decide();
    });
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [name, title]);

  const roleText = title ?? "";

  return (
    <>
      {/*
       * The row's own line, as before: the name and the role are children of the row's <a>, so the
       * link's accessible name stays "Brook — CTO" and no extra box changes the row's layout. The
       * measuring wrapper is `display: contents`, which keeps its children in the row's flow while
       * still giving the effect a box to read.
       */}
      <span
        className="contents"
        data-measure="bot-row"
        data-role-shown={decision.kind}
        ref={holder}
      >
        <NameAndRole decision={decision} name={name} title={title} />
      </span>
      {/*
       * The role's own width, measured once and then emptied. It is written by the effect, never
       * by JSX: a text child of this node would be put back by every render and stay in the page as
       * a second copy of the role.
       */}
      <span
        aria-hidden="true"
        className="pointer-events-none invisible absolute whitespace-nowrap"
        ref={nameMirror}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none invisible absolute text-[12px] font-normal whitespace-nowrap"
        ref={roleMirror}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none invisible absolute whitespace-nowrap"
        ref={minMirror}
      />
      {/*
       * The twelve characters the name may not go below, for the mounted test to read — and only
       * when the name is longer than that, so a short name is not written twice in the DOM.
       */}
      {name.length > NAME_MIN_CHARS ? (
        <span className="hidden" data-testid="ws-bot-name-min">
          {name.slice(0, NAME_MIN_CHARS)}
        </span>
      ) : null}
    </>
  );
}
