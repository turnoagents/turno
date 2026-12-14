import type { Expression } from "@/components/agents/turno-face-art";

/**
 * HOW THE TURNO REACTS (#321). The face of first run is one element that stays through every
 * screen; a screen asks it to react to what the person just did, and it plays the reaction and goes
 * back to resting. A reaction is a look (one of the family's own expressions, or its "working" state
 * with the three dots) plus a movement of the whole body, in CSS only: `transform` and `opacity`.
 *
 *  - `think`: before it speaks. The "working" face, eyes scanning, the three dots over its head.
 *  - `wink`: "That's right". The family's cheeky face, one eye closed.
 *  - `laugh`: choosing, creating. Eyes shut in a smile, the big smile, a bounce.
 *  - `smile`: the person typed or picked something. A small warm look.
 *  - `sad`: something was taken away. Brows down, flat mouth, a small sink.
 *  - `wave`: a goodbye. The laugh face, swaying side to side from the chin, three times.
 *  - `stretch`: waking up. Squinting, the body stretching tall and then settling.
 *  - `cheer`: the team is on. Laugh and a higher bounce.
 *  - `sleepy`: asleep. Eyes shut, flat mouth.
 *  - `spin`: a full turn.
 * Nothing here loops fast: each one plays once and ends, and the face rests in between.
 */
export type Reaction =
  | "think"
  | "wink"
  | "laugh"
  | "smile"
  | "sad"
  | "wave"
  | "stretch"
  | "cheer"
  | "sleepy"
  | "spin";

export type ActiveReaction = { kind: Reaction; id: number };

/** How long each plays before the face goes back to resting. `think` holds until it is released. */
export const REACTION_MS: Record<Reaction, number | null> = {
  think: null,
  wink: 950,
  laugh: 1100,
  smile: 1300,
  sad: 1500,
  wave: 1800,
  stretch: 1500,
  cheer: 1700,
  sleepy: null,
  spin: 900,
};

const LAUGH: Expression = { eye: "happy", brow: "up", foot: "big" };

/** The expression a reaction draws, or null where it keeps the face's own (think uses a state). */
export const REACTION_EXPRESSION: Record<Reaction, Expression | null> = {
  think: null,
  wink: { eye: "wink", brow: "up", foot: "smirk" },
  laugh: LAUGH,
  smile: { eye: "dot", brow: "up", foot: "big" },
  sad: { eye: "dot", brow: "worry", foot: "flat" },
  wave: LAUGH,
  stretch: { eye: "chill", brow: "up", foot: "big" },
  cheer: LAUGH,
  sleepy: { eye: "chill", brow: "none", foot: "flat" },
  spin: LAUGH,
};

/** Where to look, as -1..1 on each axis from the face's centre; null follows the cursor. */
export type LookAt = { x: number; y: number } | null;
