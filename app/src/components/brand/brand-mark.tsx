import { useEffect, useState } from "react";
import {
  TURNO_FACE_EYES,
  TURNO_FACE_GLYPH,
  TURNO_FACE_SMILE,
} from "@/components/agents/turno-face-art";
import { cn } from "@/lib/utils";

/**
 * The Platform's mark, one for every deployment: the "t" with two eyes above its bar, inside a
 * ring. The "t" is the brand's letter, its foot curls into a smile, and the eyes are the presence —
 * somebody is on shift. They are the only part that ever moves (see `.brand-*` in styles.css). A
 * Bot is the same face as a filled disc (`BotTurnoFace`); the ring is only ever the Platform.
 *
 * Colour comes from the two brand tokens, `--brand-ink` and `--brand-accent`, which styles.css
 * sets for light and dark; nothing here names a colour.
 *
 * Three weights of the same drawing, because a stroke that holds at 64 px is too light at 26: `full`
 * (40 px and up), `rail` (the rail and sidebar header, 21 to 40 px) and `fav` (20 px and under,
 * where the two eyes would disappear; that drawing keeps the older single dot, and the tab itself
 * keeps `public/favicon.svg`, the "t" and dot without the ring).
 */
type Weight = "full" | "rail" | "fav";

const DRAWING: Record<Weight, { stroke: number; ring: number; dot: number }> = {
  full: { stroke: 4.2, ring: 3, dot: 4.2 },
  rail: { stroke: 5.4, ring: 3.8, dot: 4.8 },
  fav: { stroke: 8.6, ring: 6, dot: 6.2 },
};

export function weightFor(size: number): Weight {
  return size <= 20 ? "fav" : size <= 40 ? "rail" : "full";
}

/**
 * `presence` is what the dot says: "idle" is still, "working" pulses while any Bot is working.
 * `enter` plays the opening once, when the mark mounts: the face appears and the dot blinks, 560 ms.
 */
export function BrandMark({
  size = 26,
  className,
  presence = "idle",
  enter = false,
}: {
  size?: number;
  className?: string;
  presence?: "idle" | "working";
  enter?: boolean;
}) {
  const weight = weightFor(size);
  const { stroke, ring, dot } = DRAWING[weight];
  // Under 21 px the two eyes would close into one blob; the 16 px tab keeps the old single dot.
  const eyes = weight !== "fav";
  // The opening is a one-off: once it has played the attribute goes, so a Bot starting work later
  // starts the pulse and does not replay it.
  const [entering, setEntering] = useState(enter);
  useEffect(() => {
    if (!enter) return;
    const done = setTimeout(() => setEntering(false), 700);
    return () => clearTimeout(done);
  }, [enter]);
  return (
    <svg
      aria-hidden="true"
      className={cn("brand-mark shrink-0", className)}
      data-enter={entering ? "" : undefined}
      data-presence={presence}
      data-testid="brand-mark"
      fill="none"
      height={size}
      viewBox="0 0 64 64"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      <g className="brand-body">
        <circle
          cx="32"
          cy="32"
          r={32 - ring / 2}
          stroke="var(--brand-ink)"
          strokeWidth={ring}
        />
        {eyes ? (
          <path
            className="brand-t"
            d={`M${TURNO_FACE_GLYPH.barFrom} ${TURNO_FACE_GLYPH.barY} H${TURNO_FACE_GLYPH.barTo} M${TURNO_FACE_GLYPH.stemX} ${TURNO_FACE_GLYPH.top} V${TURNO_FACE_GLYPH.bottom} ${TURNO_FACE_SMILE}`}
            stroke="var(--brand-ink)"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={stroke}
            transform={`translate(${TURNO_FACE_GLYPH.dx} ${TURNO_FACE_GLYPH.dy})`}
          />
        ) : (
          <path
            className="brand-t"
            d="M12 25 H27 M19.5 17 V35 C19.5 42 24 46.5 31 46.5 C37.5 46.5 42 43.5 45.5 38.5"
            stroke="var(--brand-ink)"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={stroke}
          />
        )}
      </g>
      {eyes ? (
        <>
          {TURNO_FACE_EYES.map((eye) => (
            <circle
              className="brand-halo"
              cx={eye.x}
              cy={eye.y}
              fill="var(--brand-accent)"
              key={`halo-${eye.x}`}
              r={dot}
            />
          ))}
          {TURNO_FACE_EYES.map((eye) => (
            <circle
              className="brand-dot"
              cx={eye.x}
              cy={eye.y}
              fill="var(--brand-accent)"
              key={`dot-${eye.x}`}
              r={dot}
            />
          ))}
        </>
      ) : (
        <>
          <circle
            className="brand-halo"
            cx="41"
            cy="26"
            fill="var(--brand-accent)"
            r={dot}
          />
          <circle
            className="brand-dot"
            cx="41"
            cy="26"
            fill="var(--brand-accent)"
            r={dot}
          />
        </>
      )}
    </svg>
  );
}

/**
 * The logotype: "turno" in single-stroke letters with a solid "o". It is the Platform's name as a
 * drawing, so it reads the same on every deployment; `label` is what a screen reader hears, the
 * deployment's `productName`.
 */
export function BrandLogotype({
  height = 18,
  label,
  className,
}: {
  height?: number;
  label: string;
  className?: string;
}) {
  return (
    <svg
      aria-label={label}
      className={cn("brand-logotype shrink-0", className)}
      data-testid="brand-logotype"
      fill="none"
      height={height}
      role="img"
      viewBox="0 0 88 32"
      width={(height * 88) / 32}
      xmlns="http://www.w3.org/2000/svg"
    >
      <title>{label}</title>
      <g
        stroke="var(--brand-ink)"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="3.2"
      >
        <path d="M7 4.5 V20 q0 6 6 6 H14 M2 11 H13" />
        <path d="M21 11 V19.5 a6 6 0 0 0 12 0 V11 M33 11 V26" />
        <path d="M40 26 V11 M40 18.5 Q40 11 48 11.5" />
        <path d="M55 26 V11 M55 18 a7 7 0 0 1 14 0 V26" />
      </g>
      <circle cx="80" cy="18.5" fill="var(--brand-accent)" r="7.6" />
    </svg>
  );
}
