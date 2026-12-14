import { COLOR_IDS, type ColorId } from "./bot-face-art";

/**
 * The approved Turno face family (Iris, ROSTOS): six heads, six expressions, seven details and the
 * eight colours the product already had. Everything is data so the family, the picker and the
 * first-run face draw the same pieces.
 *
 * The order of the arrays is part of the seed contract: inserting one moves every generated face.
 * That is why the arrays are frozen and read by index, never sorted.
 */
export const HEAD_IDS = [
  "circle",
  "squircle",
  "egg",
  "hexagon",
  "bean",
  "cloud",
] as const;
export type HeadId = (typeof HEAD_IDS)[number];

export const HEAD_NAMES: Record<HeadId, string> = {
  circle: "Circle",
  squircle: "Soft square",
  egg: "Egg",
  hexagon: "Soft hexagon",
  bean: "Bean",
  cloud: "Cloud",
};

export const EXPRESSION_IDS = [
  "calm",
  "bright",
  "focus",
  "smirk",
  "curious",
  "chill",
] as const;
export type ExpressionId = (typeof EXPRESSION_IDS)[number];

export const EXPRESSION_NAMES: Record<ExpressionId, string> = {
  calm: "Calm",
  bright: "Radiant",
  focus: "Focused",
  smirk: "Cheeky",
  curious: "Curious",
  chill: "Easygoing",
};

export const ACCESSORY_IDS = [
  "none",
  "glasses",
  "headset",
  "pencil",
  "clipboard",
  "envelope",
  "grid",
] as const;
export type AccessoryId = (typeof ACCESSORY_IDS)[number];

export const ACCESSORY_NAMES: Record<AccessoryId, string> = {
  none: "None",
  glasses: "Glasses",
  headset: "Headset",
  pencil: "Pencil",
  clipboard: "Clipboard",
  envelope: "Envelope",
  grid: "Grid",
};

export const FACE_COLOR_IDS = COLOR_IDS;
export type FaceColorId = ColorId;

/**
 * The expression after a state takes over. A state is not a seventh expression: it is a wrapper
 * around whatever the agent is, so the same three pieces (eye, brow, mouth) are redrawn.
 */
export type FaceState = "idle" | "working" | "waiting" | "done" | "error";

export type Expression = {
  eye: "dot" | "wide" | "happy" | "wink" | "chill" | "dazed";
  brow: "none" | "flat" | "up" | "focus" | "worry" | "half";
  foot: "smile" | "big" | "flat" | "smirk" | "o" | "wavy";
};

/** The calm mouth, shared by the face and the Platform's mark. */
export const TURNO_FACE_SMILE =
  "C19.5 42 24 46.5 31 46.5 C37.5 46.5 42 43.5 45.5 38.5";

/**
 * The approved eyes, option B: a short stem and two eyes in a row above the bar. The coordinates
 * are in the family's 64-unit drawing; `dx`/`dy` place the "t" glyph, while the eyes are already
 * absolute so the mark can draw the same face without the glyph's offset.
 *
 * The eyes sit above the bar and the bar keeps the "t" reading; the old single dot was the right
 * eye, and the seeds never named it, so every existing face gains the new eyes without migration.
 */
export const TURNO_FACE_GLYPH = {
  dx: 7,
  dy: 8,
  barY: 27.5,
  barFrom: 12,
  barTo: 27,
  stemX: 19.5,
  top: 25,
  bottom: 35,
} as const;

export const TURNO_FACE_EYES = [
  { x: 20, y: 23 },
  { x: 33, y: 23 },
] as const;

export const TURNO_FACE_EYE_RADIUS = 3.9;

/** The brows, relative to one eye's centre; the left one is mirrored so the pair reads together. */
export const BROW_PATHS: Record<Expression["brow"], string | null> = {
  none: null,
  flat: "M-4.5 -7.5 H4.5",
  up: "M-4.5 -6 Q0 -11 5 -7",
  focus: "M-4.5 -5.5 L4.5 -9",
  worry: "M-4.5 -9 L4.5 -5.5",
  half: "M-4 -6.5 Q.5 -11.5 4.5 -8",
};

export const EXPRESSIONS: Record<ExpressionId, Expression> = {
  calm: { eye: "dot", brow: "none", foot: "smile" },
  bright: { eye: "wide", brow: "up", foot: "big" },
  focus: { eye: "dot", brow: "focus", foot: "flat" },
  smirk: { eye: "wink", brow: "up", foot: "smirk" },
  curious: { eye: "wide", brow: "half", foot: "o" },
  chill: { eye: "chill", brow: "none", foot: "smile" },
};

export const STATE_EXPRESSIONS: Record<
  Exclude<FaceState, "idle">,
  Expression
> = {
  working: { eye: "dot", brow: "focus", foot: "flat" },
  waiting: { eye: "wide", brow: "up", foot: "o" },
  done: { eye: "happy", brow: "up", foot: "big" },
  error: { eye: "dazed", brow: "worry", foot: "wavy" },
};

/** The one-line state the face announces, and the key the UI translates. */
export const STATE_LABELS: Record<Exclude<FaceState, "idle">, string> = {
  working: "working",
  waiting: "waiting for you",
  done: "has finished",
  error: "with an error",
};

/** The detail a first-run area gives its agent, before the seed draws the rest. */
export function accessoryForArea(area: string | null | undefined): AccessoryId {
  switch (area) {
    case "mail":
      return "envelope";
    case "research":
      return "glasses";
    case "writing":
      return "pencil";
    case "sheets":
      return "grid";
    default:
      return "none";
  }
}

/** The three expressions with a cheek blush; only a drawn agent gets one. */
export const BLUSH_EXPRESSIONS: ReadonlySet<ExpressionId> = new Set([
  "bright",
  "smirk",
  "chill",
]);

/** The six expressions, in the order the picker lists them. */
export const EXPRESSION_ORDER = EXPRESSION_IDS;

export const HAIR_IDS = [
  "none",
  "franja",
  "topete",
  "coque",
  "cacheado",
  "laco",
  "bone",
  "chiquinhas",
  "mexas",
] as const;
export type HairId = (typeof HAIR_IDS)[number];
export const HAIR_NAMES: Record<HairId, string> = {
  none: "None",
  franja: "Bangs",
  topete: "Quiff",
  coque: "Bun",
  cacheado: "Curly",
  laco: "Bow",
  bone: "Cap",
  chiquinhas: "Pigtails",
  mexas: "Streaks",
};
export const HAIR_COLORS = {
  carvao: "#2b2140",
  castanho: "#6b4430",
  ruivo: "#c2503f",
  loiro: "#e0a33a",
  azulado: "#3b4a7a",
  rosa: "#e0608f",
  branco: "#eceef4",
} as const;
export type HairColorId = keyof typeof HAIR_COLORS;
/** What a hair color is called on screen (said in the screen's language by the picker). */
export const HAIR_COLOR_NAMES: Record<HairColorId, string> = {
  carvao: "Charcoal",
  castanho: "Brown",
  ruivo: "Red",
  loiro: "Blonde",
  azulado: "Navy",
  rosa: "Pink",
  branco: "White",
};
export const HAIR_COLOR_IDS = Object.keys(HAIR_COLORS) as HairColorId[];
