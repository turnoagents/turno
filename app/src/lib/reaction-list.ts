/**
 * The emoji the product shows, in one place both sides can compare (#487 review).
 *
 * THE ORDER IS THE DESIGN'S: the six on the phone's pill first, then the pairs the "+" grid adds.
 * `REACTIONS` is what the server accepts; a reaction is always one of these, never free text.
 *
 * `PICKER_REACTIONS` IS THE OLD EIGHT, for the computer and the iPad, where the picker has not
 * changed. A chip carrying one of the ten new ones still draws and can be taken back there.
 *
 * `ANSWERING_REACTIONS` IS UNCHANGED: only 👍 and ✅ may continue a turn (#481). 👎 never approves,
 * refuses or cancels anything.
 */
export const REACTIONS = [
  "👍",
  "❤️",
  "😂",
  "🎉",
  "👀",
  "🔥",
  "✅",
  "🙏",
  "😮",
  "😢",
  "👏",
  "💯",
  "🤔",
  "🚀",
  "👎",
  "😅",
  "🙌",
  "⭐",
] as const;

export type Reaction = (typeof REACTIONS)[number];

/** The eight the desktop and iPad picker keeps, in today's order. */
export const PICKER_REACTIONS = REACTIONS.slice(0, 8);

/** The two that mean "carry on"; see `shouldAnswer` in `reactions.ts`. */
export const ANSWERING_REACTIONS = ["👍", "✅"] as const;
