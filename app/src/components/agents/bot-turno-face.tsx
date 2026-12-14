import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  COLOR_IDS,
  COLORS,
  type ColorId,
} from "@/components/agents/bot-face-art";
import {
  feltFaceUrl,
  fnv1a,
  parseChosenSeed,
  parseChosenTurnoSeed,
  turnoFaceParts,
} from "@/components/agents/bot-face-seed";
import {
  type AccessoryId,
  BLUSH_EXPRESSIONS,
  BROW_PATHS,
  EXPRESSIONS,
  type Expression,
  type FaceState,
  type HeadId,
  STATE_EXPRESSIONS,
  STATE_LABELS,
  TURNO_FACE_EYE_RADIUS,
  TURNO_FACE_EYES,
  TURNO_FACE_GLYPH,
  TURNO_FACE_SMILE,
} from "@/components/agents/turno-face-art";
import { ORB_PALETTES, orbPalette } from "@/lib/orb-palette";
import { TurnoHair } from "./turno-hair";

/**
 * A Bot's face in the approved Turno family v3: six heads, six expressions, seven details, eight
 * colours. The face is the "t" with two eyes above the bar — the short stem and the bar keep the
 * letter, the foot curls into the smile — so the family is built from the symbol itself, never
 * from a character drawn beside it. The disc is flat; hair belongs to marketing, not here.
 *
 * The same component serves the agent lists, the conversation, the first-run pieces and the R5
 * picker. `turno2:` is the picker's seed; an older `turno:<color>:<look>` keeps its colour and its
 * circle and maps its look to the nearest expression. The seed contract never named the eye, so
 * every existing face gains the new pair without a migration.
 *
 * State is a wrapper over the expression, not a seventh expression: working, waiting, done and error
 * redraw the eye, brow, mouth and badge together, so the state reads without colour or movement.
 * Decorative faces are announced by the name written beside them; a face that stands alone carries
 * the name and state in its label.
 */

/** One disc colour per entry of `ORB_PALETTES`, same order. */
export const DISC_COLORS: readonly string[] = [
  "#1fbf92",
  "#4b4fb8",
  "#7480f1",
  "#5e8fd9",
  "#ffac4d",
  "#fa5f67",
  "#9aa3ff",
  "#189370",
];

const INK = "#14111f";

function luminance(hex: string): number {
  const channel = (at: number) => {
    const v = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** White or ink, whichever has the higher contrast on `disc`. */
export function onDisc(disc: string): string {
  const contrast = (other: string) => {
    const [hi, lo] = [luminance(disc), luminance(other)].sort((a, b) => b - a);
    return (hi + 0.05) / (lo + 0.05);
  };
  return contrast("#ffffff") >= contrast(INK) ? "#ffffff" : INK;
}

/** One disc colour per face colour: each colour's base stop, as the generated face draws it. */
export const FACE_DISC_COLORS: Record<ColorId, string> = Object.fromEntries(
  COLOR_IDS.map((id) => [id, COLORS[id][1]]),
) as Record<ColorId, string>;

export type DiscPalette = "orb" | "face";

export function discColor(seed: string, palette: DiscPalette = "face"): string {
  const chosen =
    parseChosenSeed(seed) !== null || parseChosenTurnoSeed(seed) !== null;
  if (palette === "face" || chosen) {
    return FACE_DISC_COLORS[turnoFaceParts(seed).color];
  }
  const index = ORB_PALETTES.indexOf(orbPalette(seed));
  return DISC_COLORS[index < 0 ? 0 : index];
}

/**
 * 24 px is where the full family reads comfortably. Below it the same drawing is scaled down; only
 * the parts that turn into noise at 14 px are left out (hair, brows, blush and the state badge).
 * The head shape, the eyes and the accessory stay, because they are what tell one Bot from another.
 */
export const TURNO_FACE_MIN_SIZE = 24;

const FOOT: Record<Expression["foot"], string> = {
  smile: TURNO_FACE_SMILE,
  big: "C19.5 43 24 48 32 48 C40 48 45 43 47.5 35",
  flat: "C19.5 42 23 46.5 29 46.5 H42",
  smirk: "C19.5 42 24 46.5 31 46.5 C37 46.5 40.5 44.5 43.5 41",
  o: "C19.5 42 23 46.5 28 46.5 H31",
  wavy: "C19.5 42 22 46 26 46 C29 46 29 43.5 32 43.5 C35 43.5 35 46 38.5 46 C41 46 43 45 45 43",
};

function head(shape: HeadId, fill: string): ReactNode {
  switch (shape) {
    case "circle":
      return <circle cx="32" cy="32" fill={fill} r="32" />;
    case "squircle":
      return <rect fill={fill} height="60" rx="23" width="62" x="1" y="2" />;
    case "egg":
      return (
        <path
          d="M32 0C49 0 62 15 62 34c0 16-13 30-30 30S2 50 2 34C2 15 15 0 32 0z"
          fill={fill}
        />
      );
    case "hexagon":
      return (
        <path
          d="M32 4l24.5 14v28L32 60 7.5 46V18z"
          fill={fill}
          stroke={fill}
          strokeLinejoin="round"
          strokeWidth="9"
        />
      );
    case "bean":
      return (
        <path
          d="M20 10c9-5 24-5 32 4 7 8 5 22-3 30-6 6-13 12-23 12C14 56 7 47 8 36c1-9 3-20 12-26z"
          fill={fill}
          stroke={fill}
          strokeLinejoin="round"
          strokeWidth="7"
          transform="translate(-1 0)"
        />
      );
    case "cloud":
      return (
        <path
          d="M20 50c-7 0-12-5-12-11 0-4 2-7 5-9-1-8 5-14 13-14 3 0 6 1 8 3 2-2 5-3 8-3 8 0 14 6 13 14 3 2 5 5 5 9 0 6-5 11-12 11z"
          fill={fill}
          stroke={fill}
          strokeLinejoin="round"
          strokeWidth="5"
          transform="translate(-6.4 -4) scale(1.2)"
        />
      );
  }
}

function eye(
  kind: Expression["eye"],
  ink: string,
  paper: string,
  strokeScale = 1,
): ReactNode {
  const k = TURNO_FACE_EYE_RADIUS / 4.4;
  const s = (value: number) => +(value * k).toFixed(2);
  const sw = (value: number) => +(value * strokeScale).toFixed(2);
  switch (kind) {
    case "dot":
      return (
        <circle
          className="turno-face-eye"
          cx="0"
          cy="0"
          fill={ink}
          r={TURNO_FACE_EYE_RADIUS}
        />
      );
    case "wide":
      return (
        <>
          <circle
            className="turno-face-eye"
            cx="0"
            cy="0"
            fill={ink}
            r={s(5.4)}
          />
          <circle
            className="fine"
            cx={s(1.7)}
            cy={s(-1.7)}
            fill={paper}
            r={s(1.4)}
          />
        </>
      );
    case "happy":
      return (
        <path
          className="turno-face-eye"
          d={`M${s(-4.5)} ${s(2.5)} Q0 ${s(-5)} ${s(4.5)} ${s(2.5)}`}
          fill="none"
          stroke={ink}
          strokeLinecap="round"
          strokeWidth={sw(3.4)}
        />
      );
    case "wink":
      return (
        <path
          className="turno-face-eye"
          d={`M${s(-4.5)} 0 H${s(4.5)}`}
          stroke={ink}
          strokeLinecap="round"
          strokeWidth={sw(3.6)}
        />
      );
    case "chill":
      return (
        <path
          className="turno-face-eye"
          d={`M${s(-4.5)} ${s(-1.5)} Q0 ${s(4)} ${s(4.5)} ${s(-1.5)}`}
          fill="none"
          stroke={ink}
          strokeLinecap="round"
          strokeWidth={sw(3.4)}
        />
      );
    case "dazed":
      return (
        <path
          className="turno-face-eye"
          d={`M${s(-4.5)} ${s(2)} L${s(4.5)} ${s(-2)}`}
          stroke={ink}
          strokeLinecap="round"
          strokeWidth={sw(3.6)}
        />
      );
  }
}

function accessory(
  kind: AccessoryId,
  ink: string,
  edge: string,
  paper: string,
  strokeScale = 1,
): ReactNode {
  const sw = (value: number) => +(value * strokeScale).toFixed(2);
  switch (kind) {
    case "none":
      return null;
    case "glasses":
      /*
       * One lens around each eye. The pair overlaps at the bridge, so the two eyes read as one
       * pair of glasses and the t below keeps its bar and stem.
       */
      return (
        <g fill="none" stroke={ink} strokeLinecap="round" strokeWidth={sw(2.6)}>
          {TURNO_FACE_EYES.map((eye) => (
            <circle
              cx={eye.x}
              cy={eye.y}
              key={`${eye.x}-${eye.y}`}
              r={TURNO_FACE_EYE_RADIUS + 4.2}
            />
          ))}
        </g>
      );
    case "headset":
      return (
        <g>
          <path
            d="M9 31 C9 14 19 6 32 6 C45 6 55 14 55 31"
            fill="none"
            stroke={ink}
            strokeLinecap="round"
            strokeWidth={sw(3.6)}
          />
          <rect fill={edge} height="13" rx="4" width="8" x="4" y="27" />
          <rect fill={edge} height="13" rx="4" width="8" x="52" y="27" />
          <path
            d="M56 39 C56 47 50 50 44 50"
            fill="none"
            stroke={edge}
            strokeLinecap="round"
            strokeWidth={sw(3)}
          />
          <circle cx="42.5" cy="50" fill={edge} r="2.8" />
        </g>
      );
    case "pencil":
      return (
        <g transform="translate(9 9) rotate(-40)">
          <rect
            fill={paper}
            height="20"
            rx="1.6"
            stroke={edge}
            strokeWidth={sw(2.2)}
            width="6.8"
            x="-3.4"
            y="-12"
          />
          <path d="M-3.4 8 L0 15 L3.4 8z" fill={edge} />
          <rect fill={edge} height="5" rx="1.6" width="6.8" x="-3.4" y="-12" />
        </g>
      );
    case "clipboard":
      return (
        <g>
          <rect
            fill={paper}
            height="18"
            rx="3"
            stroke={edge}
            strokeWidth={sw(2.2)}
            width="14.5"
            x="47"
            y="42"
          />
          <rect fill={edge} height="5" rx="1.6" width="6.5" x="51" y="39.5" />
          <path
            className="fine"
            d="M50.5 50 H58 M50.5 54.5 H58"
            stroke={edge}
            strokeLinecap="round"
            strokeWidth={sw(1.8)}
          />
        </g>
      );
    case "envelope":
      return (
        <g>
          <rect
            fill={paper}
            height="14"
            rx="3.2"
            stroke={edge}
            strokeWidth={sw(2.2)}
            width="19"
            x="44.5"
            y="45"
          />
          <path
            d="M45.8 47 L54 53.7 L62.2 47"
            fill="none"
            stroke={edge}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={sw(2)}
          />
        </g>
      );
    case "grid":
      return (
        <g>
          <rect
            fill={paper}
            height="16"
            rx="3"
            stroke={edge}
            strokeWidth={sw(2.2)}
            width="16"
            x="46"
            y="43"
          />
          <path
            className="fine"
            d="M46 51 H62 M54 43 V59"
            stroke={edge}
            strokeWidth={sw(1.6)}
          />
        </g>
      );
  }
}

function badge(state: Exclude<FaceState, "idle">): ReactNode {
  switch (state) {
    case "working":
      return (
        <g>
          <rect
            fill="var(--turno-face-paper)"
            height="14"
            rx="7"
            stroke="var(--turno-face-edge)"
            strokeWidth="2"
            width="21"
            x="42"
            y="1"
          />
          <g className="turno-face-dots" fill="var(--turno-face-edge)">
            <circle cx="47.5" cy="8" r="1.9" />
            <circle cx="52.5" cy="8" r="1.9" />
            <circle cx="57.5" cy="8" r="1.9" />
          </g>
        </g>
      );
    case "waiting":
      return (
        <g>
          <circle
            className="turno-face-ring fine"
            cx="53"
            cy="10"
            fill="#f2b84b"
            opacity="0"
            r="8.5"
          />
          <circle
            cx="53"
            cy="10"
            fill="#f2b84b"
            r="8.5"
            stroke="var(--turno-face-paper)"
            strokeWidth="2.2"
          />
          <path
            className="fine"
            d="M50.6 7.4 Q50.8 4.6 53.2 4.6 Q56 4.8 55.9 7.4 Q55.8 9 53.8 10 V11.6"
            fill="none"
            stroke="#3b2a05"
            strokeLinecap="round"
            strokeWidth="1.9"
          />
          <circle className="fine" cx="53.6" cy="14.4" fill="#3b2a05" r="1.2" />
        </g>
      );
    case "done":
      return (
        <g>
          <circle
            cx="53"
            cy="10"
            fill="#2fae6b"
            r="8.5"
            stroke="var(--turno-face-paper)"
            strokeWidth="2.2"
          />
          <path
            d="M48.8 10.4 L51.9 13.5 L57.4 7.2"
            fill="none"
            stroke="#fff"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2.4"
          />
        </g>
      );
    case "error":
      return (
        <g>
          <path
            d="M53 1.2 L62 17 H44 Z"
            fill="#e05a4b"
            stroke="var(--turno-face-paper)"
            strokeLinejoin="round"
            strokeWidth="2.4"
          />
          <path
            className="fine"
            d="M53 6.4 V11.2"
            stroke="#fff"
            strokeLinecap="round"
            strokeWidth="2.2"
          />
          <circle className="fine" cx="53" cy="14" fill="#fff" r="1.2" />
        </g>
      );
  }
}

export function BotTurnoFace({
  seed,
  name,
  size = 32,
  state = "idle",
  palette = "face",
  decorative = false,
  area,
  ink: inkOverride,
  expression: expressionOverride,
}: {
  seed: string;
  name: string;
  size?: number;
  state?: FaceState;
  /** Which of the Bot's two colourings to use; see the note above. */
  palette?: DiscPalette;
  /** The row beside it names the Bot: draw it for the eye only, with no role and no label. */
  decorative?: boolean;
  /** A first-run area gives the agent its job's detail. */
  area?: string | null;
  /**
   * The ink to draw the face with, when the caller owns the surface. First run uses it while the
   * agent is still the brand's ring and has no coloured disc to read the contrast from.
   */
  ink?: string;
  /**
   * A look to draw in place of the seed's own, for a face that reacts (first run's Turno, a card's
   * face that sulks when it is unticked). The seed still decides the head, colour and detail.
   */
  expression?: Expression;
}) {
  const { t } = useTranslation();
  const felt = feltFaceUrl(seed, size);
  if (felt) {
    return (
      <img
        alt={
          decorative
            ? ""
            : state === "idle"
              ? name
              : `${name}, ${t(STATE_LABELS[state])}`
        }
        aria-hidden={decorative ? true : undefined}
        className="turno-face shrink-0 object-contain"
        data-face="feltro"
        data-state={state}
        data-testid="bot-turno-face"
        decoding="async"
        draggable={false}
        height={size}
        src={felt}
        width={size}
      />
    );
  }
  const tiny = size < TURNO_FACE_MIN_SIZE;
  /* At 16 px a 2.6-unit accessory stroke is 0.6 px: thicken the strokes, not the geometry. */
  const tinyStroke = tiny ? 1.5 : 1;
  const parts = turnoFaceParts(seed, area);
  const disc = discColor(seed, palette);
  const ink = inkOverride ?? onDisc(disc);
  const stateExpression =
    state === "idle" ? undefined : STATE_EXPRESSIONS[state];
  const expression =
    expressionOverride ?? stateExpression ?? EXPRESSIONS[parts.expression];
  const blinkHash = fnv1a(
    `${parts.shape}${parts.expression}${parts.accessory}${parts.color}`,
  );
  const blink = `${(3 + (blinkHash % 28) / 10).toFixed(1)}s`;
  const blinkDelay = `${(((blinkHash >>> 5) % 40) / 10).toFixed(1)}s`;
  const glanceDelay = `${(((blinkHash >>> 9) % 40) / 10).toFixed(1)}s`;
  const paper = "var(--turno-face-paper)";
  const edge = "var(--turno-face-edge)";
  const small = size <= 28;
  const label = state === "idle" ? name : `${name}, ${t(STATE_LABELS[state])}`;
  const tilt = state === "error" ? "rotate(-4 32 32)" : undefined;
  const blush = expressionOverride
    ? expressionOverride.eye === "happy" ||
      expressionOverride.eye === "chill" ||
      expressionOverride.eye === "wink"
    : (!stateExpression && BLUSH_EXPRESSIONS.has(parts.expression)) ||
      state === "done";
  const brow = BROW_PATHS[expression.brow];

  return (
    <svg
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : label}
      className="turno-face shrink-0"
      data-face="turno"
      data-family="turno2"
      data-motion={
        size < 32
          ? state === "working"
            ? "pulse"
            : undefined
          : state === "working"
            ? "look"
            : state === "idle"
              ? "idle"
              : undefined
      }
      data-size={tiny ? "tiny" : small ? "small" : undefined}
      data-state={state}
      data-testid="bot-turno-face"
      fill="none"
      height={size}
      role={decorative ? undefined : "img"}
      style={
        {
          "--turno-face-ink": ink,
          "--turno-face-paper": "var(--card)",
          "--turno-face-edge": "var(--foreground)",
          "--turno-face-blink": blink,
          "--turno-face-blink-delay": blinkDelay,
          "--turno-face-glance-delay": glanceDelay,
        } as CSSProperties
      }
      viewBox="-4 -4 72 72"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      <g className="turno-face-body" transform={tilt}>
        {parts.accessory === "pencil" ? (
          <g className="turno-face-accessory">
            {accessory("pencil", ink, edge, paper, tinyStroke)}
          </g>
        ) : null}
        {size >= 24 && parts.hair && (
          <TurnoHair
            hair={parts.hair}
            color={parts.hairColor ?? "carvao"}
            head={parts.shape}
            front={false}
          />
        )}
        <g className="turno-face-disc">{head(parts.shape, disc)}</g>
        {size >= 24 && parts.hair && (
          <TurnoHair
            hair={parts.hair}
            color={parts.hairColor ?? "carvao"}
            head={parts.shape}
            front
          />
        )}
        {!tiny && blush
          ? TURNO_FACE_EYES.map((point, index) => (
              <ellipse
                className="fine"
                cx={point.x + (index === 0 ? -1.5 : 1.5)}
                cy={point.y + 8.6}
                fill="#fff"
                key={`blush-${point.x}`}
                opacity=".34"
                rx="3.1"
                ry="1.9"
              />
            ))
          : null}
        <g
          transform={`translate(${TURNO_FACE_GLYPH.dx} ${TURNO_FACE_GLYPH.dy})`}
        >
          <path
            d={`M${TURNO_FACE_GLYPH.barFrom} ${TURNO_FACE_GLYPH.barY} H${TURNO_FACE_GLYPH.barTo} M${TURNO_FACE_GLYPH.stemX} ${TURNO_FACE_GLYPH.top} V${TURNO_FACE_GLYPH.bottom} ${FOOT[expression.foot]}`}
            fill="none"
            stroke={ink}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={4.2 * tinyStroke}
          />
          {expression.foot === "o" ? (
            <circle
              cx="36.5"
              cy="46.5"
              fill="none"
              r="3.4"
              stroke={ink}
              strokeWidth={3 * tinyStroke}
            />
          ) : null}
        </g>
        {!tiny && brow
          ? TURNO_FACE_EYES.map((point, index) => (
              <g
                key={`brow-${point.x}`}
                transform={`translate(${point.x} ${point.y}) ${index === 0 ? "scale(-1 1)" : ""}`}
              >
                <path
                  className="turno-face-brow"
                  d={brow}
                  fill="none"
                  stroke={ink}
                  strokeLinecap="round"
                  strokeWidth="2.6"
                  transform={`scale(${TURNO_FACE_EYE_RADIUS / 4.4})`}
                />
              </g>
            ))
          : null}
        <g className="turno-face-eyeg">
          <g className="turno-face-blink">
            {TURNO_FACE_EYES.map((point, index) => {
              const kind =
                expression.eye === "wink"
                  ? index === 0
                    ? "dot"
                    : "wink"
                  : expression.eye;
              return (
                <g
                  key={`eye-${point.x}`}
                  transform={`translate(${point.x} ${point.y})`}
                >
                  {eye(kind, ink, paper, tinyStroke)}
                </g>
              );
            })}
          </g>
        </g>
        {parts.accessory !== "none" && parts.accessory !== "pencil" ? (
          <g className="turno-face-accessory">
            {accessory(parts.accessory, ink, edge, paper, tinyStroke)}
          </g>
        ) : null}
      </g>
      {!tiny && state === "done" ? (
        <path
          className="turno-face-spark fine"
          d="M10 14 l1.6 4 4 1.6 -4 1.6 -1.6 4 -1.6 -4 -4 -1.6 4 -1.6z"
          fill={ink}
        />
      ) : null}
      {!tiny && state !== "idle" ? badge(state) : null}
    </svg>
  );
}
