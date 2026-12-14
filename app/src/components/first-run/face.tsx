import { useEffect, useRef, useState } from "react";
import type { ColorId } from "@/components/agents/bot-face-art";
import {
  firstRunTurnoSeed,
  GAZE_EXPRESSIONS,
} from "@/components/agents/bot-face-seed";
import {
  BotTurnoFace,
  FACE_DISC_COLORS,
  onDisc,
} from "@/components/agents/bot-turno-face";
import { cn } from "@/lib/utils";
import {
  type ActiveReaction,
  type LookAt,
  REACTION_EXPRESSION,
  REACTION_MS,
} from "./mascot";

export type FaceAnim = "enter" | "pulse" | "pop" | undefined;

/**
 * The Turno face of first run. It is `BrandMark` (the ring) and the approved family
 * (`BotTurnoFace`) in one drawing, because first run is where a ring becomes somebody's agent:
 * `mode="agent"` fades the ring out while the family's disc grows in, and the "t" and the dot turn
 * from ink to the disc's contrast colour, all as CSS transitions on the same elements. Nothing is
 * redrawn between steps, so the change is continuous.
 *
 * The three first-run looks are the family's nearest expressions (ahead is Calm, up is Curious,
 * toward the t is Focused), and a first-run area gives the agent its detail (e-mail, glasses,
 * pencil, grid). The one-shot animations (`enter`, `pop`) play when asked for and then let go, so
 * asking again later plays them again, and a pulse keeps going until it is told to stop.
 */
export function FirstRunFace({
  mode,
  color = "coral",
  gaze = 0,
  anim,
  label,
  area,
  seed,
  className,
  reaction,
  lookAt = null,
}: {
  mode: "ring" | "agent";
  color?: ColorId;
  gaze?: 0 | 1 | 2;
  anim?: FaceAnim;
  /** The agent's name when this is its face; the ring is decorative. */
  label?: string;
  /** The first-run area, which gives the agent its job's detail. */
  area?: string | null;
  /** The exact seed of an agent already made, so the ready screen matches the list. */
  seed?: string;
  className?: string;
  /** What the face is reacting to now (see `mascot.ts`); it plays and lets go by itself. */
  reaction?: ActiveReaction | null;
  /** Where to look while a field has the attention; null follows the cursor. */
  lookAt?: LookAt;
}) {
  const disc = FACE_DISC_COLORS[color];
  const faceSeed =
    seed ??
    firstRunTurnoSeed({
      name: label ?? "agent",
      area: mode === "agent" ? area : null,
      expression: GAZE_EXPRESSIONS[gaze],
      color,
    });
  // A one-shot is released after it has played, so a later `pop` is a new animation.
  const [playing, setPlaying] = useState<FaceAnim>(anim);
  useEffect(() => {
    setPlaying(anim);
    if (anim !== "enter" && anim !== "pop") return;
    const done = setTimeout(() => setPlaying(undefined), 700);
    return () => clearTimeout(done);
  }, [anim]);

  /*
   * A REACTION PLAYS ONCE AND LETS GO. `think` and `sleepy` hold until the screen releases them; the
   * others end by themselves after their time. Asking for the same one again plays it again, because
   * the request carries its own id.
   */
  const [active, setActive] = useState<ActiveReaction | null>(null);
  useEffect(() => {
    setActive(reaction ?? null);
    const ms = reaction ? REACTION_MS[reaction.kind] : null;
    if (!reaction || ms === null) return;
    const done = setTimeout(() => setActive(null), ms);
    return () => clearTimeout(done);
  }, [reaction]);

  /*
   * THE EYES FOLLOW THE CURSOR, as the faces on the site do (`emp-v10.js`): the pointer's direction
   * from the face's centre, as -1..1, written into two CSS variables the stylesheet turns into a
   * small shift of the eyes and of the head. A screen can fix the look on a field instead
   * (`lookAt`). One animation frame at most per move, and nothing at all under reduced motion.
   */
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const node = svg.current;
    if (!node) return;
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    const point = (x: number, y: number) => {
      node.style.setProperty("--look-x", x.toFixed(3));
      node.style.setProperty("--look-y", y.toFixed(3));
    };
    if (lookAt) {
      point(lookAt.x, lookAt.y);
      return;
    }
    let frame = 0;
    const onMove = (event: PointerEvent) => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const box = node.getBoundingClientRect();
        if (box.width === 0) return;
        const dx = (event.clientX - (box.left + box.width / 2)) / 420;
        const dy = (event.clientY - (box.top + box.height / 2)) / 320;
        point(Math.max(-1, Math.min(1, dx)), Math.max(-1, Math.min(1, dy)));
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [lookAt]);

  return (
    <svg
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn("fr-face", className)}
      data-anim={playing}
      data-look=""
      data-react={active?.kind}
      ref={svg}
      data-mode={mode}
      data-testid="first-run-face"
      role={label ? "img" : undefined}
      viewBox="0 0 64 64"
      xmlns="http://www.w3.org/2000/svg"
    >
      <g className="fr-body">
        <circle className="fr-ring" cx="32" cy="32" r="30.5" />
      </g>
      <g className="fr-agent">
        {/* The family draws in a 72-box starting at -4; this puts it back on the 64-box. */}
        <g transform="translate(-4 -4)">
          <BotTurnoFace
            decorative
            expression={
              active
                ? (REACTION_EXPRESSION[active.kind] ?? undefined)
                : undefined
            }
            ink={mode === "agent" ? onDisc(disc) : "var(--brand-ink)"}
            name={label ?? ""}
            seed={faceSeed}
            size={72}
            state={active?.kind === "think" ? "working" : "idle"}
          />
        </g>
      </g>
    </svg>
  );
}
