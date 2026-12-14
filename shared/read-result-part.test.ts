import { expect, test } from "bun:test";
import { PART_NOTE_OPENING, withoutPartNote } from "./read-result-part";

/*
 * A long answer's part as a person reads it (#2612, ported from CopilotKit/OpenBot, MIT): the
 * app's own text, without OpenBot's note to the Bot, and which part it is.
 */
const NOTE = `${PART_NOTE_OPENING}48,310 characters long, more than one result shows, so it comes in 3 parts. This is part 2 of 3: characters 17,999 to 35,896. To read part 3, call read_result_part with {"part":3}. Read every part you need before you answer.]`;

test("the note to the Bot is left out of what the person reads", () => {
  const part = withoutPartNote(`[53:08] Nina: a clear step change.${NOTE}`);
  expect(part.text).toBe("[53:08] Nina: a clear step change.");
  expect(part.part).toBe(2);
  expect(part.parts).toBe(3);
});

test("text without a note is returned as it is", () => {
  expect(withoutPartNote("[53:08] Nina: a clear step change.")).toEqual({
    text: "[53:08] Nina: a clear step change.",
  });
  // A note-shaped line that is not the note (no closing bracket) is not cut.
  const half = `[53:08] Nina: done.${PART_NOTE_OPENING}48,310 characters long. This is part 2 of 3:`;
  expect(withoutPartNote(half)).toEqual({ text: half });
});
