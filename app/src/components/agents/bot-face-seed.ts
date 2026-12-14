import {
  COLOR_IDS,
  type ColorId,
  EYES,
  SHAPE_IDS,
  type ShapeId,
} from "./bot-face-art";
import {
  ACCESSORY_IDS,
  type AccessoryId,
  accessoryForArea,
  EXPRESSION_IDS,
  type ExpressionId,
  HAIR_COLOR_IDS,
  HAIR_IDS,
  type HairColorId,
  type HairId,
  HEAD_IDS,
  type HeadId,
} from "./turno-face-art";

/**
 * Pairs a face must never have: shape + color combinations that match characters of the product
 * this one was forked from. They are removed from the draw, so no seed can produce one.
 */
export const FORBIDDEN_FACES: ReadonlyArray<readonly [ShapeId, ColorId]> = [
  ["cloud", "mint"],
  ["hexagon", "coral"],
  ["pentagon", "pink"],
];

/**
 * A seed a person chose instead of drawing one: `turno:<color>:<look>`, as the avatar picker writes
 * it (color one of `COLOR_IDS`, look 0 to 2). Every other seed is still a hash, so no existing
 * Bot's face moves. The server stores it as the Bot's `avatarSeed`, an opaque short string.
 */
const CHOSEN = /^turno:([a-z]+):([0-2])$/;

export function chosenSeed(color: ColorId, look: number): string {
  return `turno:${color}:${look}`;
}

export function parseChosenSeed(
  seed: string | null | undefined,
): { color: ColorId; look: number } | null {
  const match = seed ? CHOSEN.exec(seed) : null;
  if (!match) return null;
  const color = COLOR_IDS.find((id) => id === match[1]);
  return color ? { color, look: Number(match[2]) } : null;
}

export type FaceParts = { shape: ShapeId; color: ColorId; eyes: number };

/**
 * The approved Turno family, chosen or drawn. `turno2:<head>:<expression>:<accessory>:<color>`
 * is the picker's own seed; a hash draws the same four pieces for a Bot nobody dressed.
 */
export type TurnoFaceParts = {
  shape: HeadId;
  expression: ExpressionId;
  accessory: AccessoryId;
  color: ColorId;
  hair?: HairId;
  hairColor?: HairColorId;
};

const CHOSEN_V2 = /^turno2:([a-z]+):([a-z]+):([a-z]+):([a-z]+)$/;

export function chosenTurnoSeed(parts: TurnoFaceParts): string {
  return parts.hair !== undefined
    ? `turno3:${parts.shape}:${parts.expression}:${parts.accessory}:${parts.color}:${parts.hair}:${parts.hairColor ?? "carvao"}`
    : `turno2:${parts.shape}:${parts.expression}:${parts.accessory}:${parts.color}`;
}

export function parseChosenTurnoSeed(
  seed: string | null | undefined,
): TurnoFaceParts | null {
  const v3 = seed?.match(
    /^turno3:([a-z]+):([a-z]+):([a-z]+):([a-z]+):([a-z]+):([a-z]+)$/,
  );
  if (v3) {
    const shape = HEAD_IDS.find((id) => id === v3[1]);
    const expression = EXPRESSION_IDS.find((id) => id === v3[2]);
    const accessory = ACCESSORY_IDS.find((id) => id === v3[3]);
    const color = COLOR_IDS.find((id) => id === v3[4]);
    const hair = HAIR_IDS.find((id) => id === v3[5]);
    const hairColor = HAIR_COLOR_IDS.find((id) => id === v3[6]);
    return shape && expression && accessory && color && hair && hairColor
      ? { shape, expression, accessory, color, hair, hairColor }
      : null;
  }
  const match = seed ? CHOSEN_V2.exec(seed) : null;
  if (!match) return null;
  const shape = HEAD_IDS.find((id) => id === match[1]);
  const expression = EXPRESSION_IDS.find((id) => id === match[2]);
  const accessory = ACCESSORY_IDS.find((id) => id === match[3]);
  const color = COLOR_IDS.find((id) => id === match[4]);
  return shape && expression && accessory && color
    ? { shape, expression, accessory, color }
    : null;
}

/** The family arrays are non-empty by construction; this keeps TypeScript and lint honest. */
function at<T>(items: readonly T[], index: number): T {
  const value = items[index % items.length];
  if (value === undefined) throw new Error("The Turno face family is empty.");
  return value;
}

/** The expression each of the three first-run looks becomes in the family. */
export const GAZE_EXPRESSIONS = ["calm", "curious", "focus"] as const;

/**
 * The seed of an agent made from a first-run area: the name draws the head, the area gives the
 * detail, and the person's colour and expression finish it. Kept in one place so the picker, the
 * "ready" screen and the agent's own face later all draw the same Bot.
 */
export function firstRunTurnoSeed({
  name,
  area,
  expression,
  color,
}: {
  name: string;
  area: string | null | undefined;
  expression: ExpressionId;
  color: ColorId;
}): string {
  return chosenTurnoSeed({
    shape: at(HEAD_IDS, fnv1a(name || "agent")),
    expression,
    accessory: accessoryForArea(area),
    color,
  });
}

/**
 * A Bot's place in the approved family. A v2 chosen seed is itself. An older `turno:<color>:<look>`
 * keeps its colour and its circle, and its look becomes the nearest expression: ahead is Calm, up is
 * Curious, toward the t is Focused. The detail of a first-run area, when there is one, is the
 * agent's job; the hash draws the rest.
 */
export function turnoFaceParts(
  seed: string,
  area?: string | null,
): TurnoFaceParts {
  const chosenV2 = parseChosenTurnoSeed(seed);
  if (chosenV2) return chosenV2;
  const older = parseChosenSeed(seed);
  if (older)
    return {
      shape: "circle",
      expression:
        older.look === 1 ? "curious" : older.look === 2 ? "focus" : "calm",
      accessory: "none",
      color: older.color,
    };
  const h = fnv1a(seed || "default");
  const role = area ? accessoryForArea(area) : "none";
  return {
    shape: at(HEAD_IDS, h),
    expression: at(EXPRESSION_IDS, h >>> 3),
    accessory: role !== "none" ? role : at(ACCESSORY_IDS, h >>> 6),
    color: at(COLOR_IDS, h >>> 9),
  };
}

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

export function fnv1a(text: string): number {
  let h = FNV_OFFSET;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME) >>> 0;
  }
  return h >>> 0;
}

const isForbidden = (shape: ShapeId, color: ColorId) =>
  FORBIDDEN_FACES.some(([s, c]) => s === shape && c === color);

/**
 * A Bot's face from its seed (`avatarSeed`, the Bot's id unless set): never from its name, so
 * renaming keeps the face. Shape, color and eyes read different bits of one 32-bit FNV-1a hash.
 * A forbidden pair moves to the next color in order, which is never forbidden for the same shape
 * (each shape has one forbidden color). 8 x 8 - 3 = 61 pairs, times 3 eyes = 183 faces.
 * The order of SHAPE_IDS, COLOR_IDS and EYES is part of the contract: inserting one changes every face.
 */
export function faceParts(seed: string): FaceParts {
  const chosen = parseChosenSeed(seed);
  if (chosen) {
    return { shape: SHAPE_IDS[0], color: chosen.color, eyes: chosen.look };
  }
  const h = fnv1a(seed || "default");
  const shape = SHAPE_IDS[h % SHAPE_IDS.length];
  let ci = (h >>> 3) % COLOR_IDS.length;
  if (isForbidden(shape, COLOR_IDS[ci])) ci = (ci + 1) % COLOR_IDS.length;
  return { shape, color: COLOR_IDS[ci], eyes: (h >>> 6) % EYES.length };
}

/** The felt characters (CEO, 12/12): 100 pictures in `public/rostos`, picked by number. */
export const FELT_FACE_COUNT = 100;
const FELT_SEED = /^feltro:(\d{3})$/;

export function feltSeed(n: number): string {
  return `feltro:${String(n).padStart(3, "0")}`;
}

/** The character's number, or null when the seed is not a felt character. */
export function feltFaceNumber(seed: string | null | undefined): number | null {
  const match = seed ? FELT_SEED.exec(seed) : null;
  if (!match) return null;
  const n = Number(match[1]);
  return n >= 1 && n <= FELT_FACE_COUNT ? n : null;
}

/** The seed the Turno agent carries in every package's `agents.yaml`. */
export const TURNO_SEED = "personal-assistant";

/**
 * The character's picture. The whole body by default (nothing cut, CEO 12/12); below 24 px the body
 * is too thin to read, so the head alone, centred on the eyes.
 */
export function feltFaceUrl(
  seed: string | null | undefined,
  size = 32,
): string | null {
  // The Turno itself is drawn as its own felt character, the one on the tour and in the approved
  // first-conversation frames (v4), not as a generated face from its seed.
  if (seed === TURNO_SEED) return "/onboarding/turno.webp";
  const n = feltFaceNumber(seed);
  if (n === null) return null;
  const file = `feltro-${String(n).padStart(3, "0")}.webp`;
  return size < 24 ? `/rostos/cabeca/${file}` : `/rostos/${file}`;
}
