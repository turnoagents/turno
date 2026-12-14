import { animate } from "motion";
import { useEffect, useRef } from "react";

/*
 * THE CARD THE AGENT MOVED (#702). The server puts a card in another column when its task starts or
 * asks for review (`statusForTask`), and the screen used to jump it there in one frame. This hook
 * draws that change with the Figma Motion board, once, when it came from the server.
 *
 * It reads the DOM instead of a component prop on purpose: the cards and the columns are already
 * marked with `data-card-id` and `data-column` by the board, so the movement is wired once from the
 * route and works for the board and for the list. A person's own drag is not a server change: while
 * a drag is in progress (and for the frame that ends it) the hook stays still.
 *
 * The values are the ones in `tarefas-figma/motion/codigo-motion-figma.txt`: 600 ms with
 * cubic-bezier(0.2, 0, 0, 1) and a 2° tilt that returns, 450 ms for the neighbours, a 250 ms fade
 * for the state and a ring that leaves in 1.2 s. With `prefers-reduced-motion`, only the state and
 * the ring: no travel, no tilt.
 */

type CardSnapshot = {
  rect: DOMRect;
  column: string | null;
  state: string | null;
};

const CARD = "[data-card-id]";
const COLUMN = "[data-column]";
const STATE = "[data-card-state]";
const MOVE_SECONDS = 0.6;
const NEIGHBOUR_SECONDS = 0.45;
const STATE_SECONDS = 0.25;
const RING_SECONDS = 1.2;
const EASE = [0.2, 0, 0, 1] as const;

function snapshot(): Map<string, CardSnapshot> {
  const cards = new Map<string, CardSnapshot>();
  for (const element of document.querySelectorAll<HTMLElement>(CARD)) {
    const id = element.dataset.cardId;
    if (!id) continue;
    cards.set(id, {
      rect: element.getBoundingClientRect(),
      column: element.closest(COLUMN)?.getAttribute("data-column") ?? null,
      state:
        element.querySelector<HTMLElement>(STATE)?.dataset.cardState ?? null,
    });
  }
  return cards;
}

function ringColour(): string {
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue("--brand-accent")
    .trim();
  return value || "#6a54d6";
}

function reduced(): boolean {
  return (
    typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function useCardMotion() {
  const previous = useRef(new Map<string, CardSnapshot>());
  const dragging = useRef(false);

  useEffect(() => {
    previous.current = snapshot();
    let frame = 0;

    const run = () => {
      frame = 0;
      const next = snapshot();
      const before = previous.current;
      previous.current = next;
      if (dragging.current) return;
      const still = reduced();
      const accent = ringColour();

      for (const [id, card] of next) {
        const old = before.get(id);
        if (!old) continue;
        const escaped =
          typeof CSS !== "undefined" && CSS.escape
            ? CSS.escape(id)
            : id.replaceAll('"', '\\"');
        const element = document.querySelector<HTMLElement>(
          `${CARD}[data-card-id="${escaped}"]`,
        );
        if (!element) continue;
        const moved = old.column !== card.column;
        const dx = old.rect.left - card.rect.left;
        const dy = old.rect.top - card.rect.top;

        if (moved) {
          if (!still) {
            animate(
              element,
              { x: [dx, 0], y: [dy, 0], rotate: [0, 2, 0] },
              {
                duration: MOVE_SECONDS,
                ease: EASE,
                times: [0, 0.25, 1],
              },
            );
          }
          // The ring is the one part reduced motion keeps, so the change is still marked.
          animate(
            element,
            {
              boxShadow: [
                "0 0 0 0px transparent",
                `0 0 0 2px ${accent}`,
                "0 0 0 0px transparent",
              ],
            },
            { duration: RING_SECONDS, ease: "easeOut", times: [0, 0.2, 1] },
          );
        } else if (!still && (Math.abs(dx) > 1 || Math.abs(dy) > 1)) {
          // The same column, a different place: a neighbour opened or closed the gap.
          animate(
            element,
            { x: [dx, 0], y: [dy, 0] },
            { duration: NEIGHBOUR_SECONDS, ease: EASE, delay: 0.1 },
          );
        }

        if (moved && old.state !== card.state) {
          const stateElement = element.querySelector<HTMLElement>(STATE);
          if (stateElement) {
            animate(
              stateElement,
              { opacity: [1, 0, 1] },
              { duration: STATE_SECONDS, ease: "easeOut", times: [0, 0.5, 1] },
            );
          }
        }
      }
    };

    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(run);
    };

    /*
     * A person's drag is not the server's move. Native drag events are the board's own gesture, so
     * the hook is deaf between `dragstart` and the frame after `dragend` (the query updates in it).
     */
    const onDragStart = () => {
      dragging.current = true;
    };
    const onDragEnd = () => {
      setTimeout(() => {
        dragging.current = false;
        previous.current = snapshot();
      }, 50);
    };

    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("dragstart", onDragStart, true);
    document.addEventListener("dragend", onDragEnd, true);
    window.addEventListener("resize", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("dragstart", onDragStart, true);
      document.removeEventListener("dragend", onDragEnd, true);
      window.removeEventListener("resize", schedule);
    };
  }, []);
}
