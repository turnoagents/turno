import { productName } from "./product-name";

/**
 * The tool a Bot calls to read the next part of an app's answer that was too long to show at once.
 *
 * Ported from CopilotKit/OpenBot, #2612 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
 */
export const READ_RESULT_PART = "read_result_part";

/**
 * Legacy prefix written by earlier runs before dynamic branding. Kept for reading stored messages.
 */
export const PART_NOTE_OPENING = "[OpenBot: this answer is ";

/**
 * How the note after one part of a long answer begins, using the current product name.
 */
export function partNoteOpening(): string {
  return `[${productName()}: this answer is `;
}

/**
 * A long answer's part as a person reads it: the app's own text, without the note to the Bot.
 *
 * The note is written for the model ("To read part 2, call read_result_part with {…}. Read every
 * part you need before you answer…"), and it is stored with the part, so a step opened in the
 * conversation showed it to the person, the tool's name and its arguments in JSON included. The
 * note is read here once: which part this is, of how many, and the text before it.
 */
export function withoutPartNote(text: string): {
  text: string;
  part?: number;
  parts?: number;
} {
  const currentOpening = partNoteOpening();
  const atCurrent = text.lastIndexOf(currentOpening);
  const atLegacy = text.lastIndexOf(PART_NOTE_OPENING);
  const at = Math.max(atCurrent, atLegacy);
  if (at < 0) return { text };
  const note = text.slice(at).trimEnd();
  const where =
    /^\[[^\]\n]+: this answer is [\d,]+ characters long\b[\s\S]*?This is part (\d+) of (\d+):/.exec(
      note,
    );
  if (!where || !note.endsWith("]")) return { text };
  return {
    text: text.slice(0, at).trimEnd(),
    part: Number(where[1]),
    parts: Number(where[2]),
  };
}
