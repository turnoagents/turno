import { expect, test } from "bun:test";
import {
  REACTION_EXPRESSION,
  REACTION_MS,
  type Reaction,
} from "../src/components/first-run/mascot";

/*
 * #321: the Turno's reactions. Each has a look and a duration, and the ones that hold (thinking,
 * asleep) are the ones with no duration, so nothing but a screen's own release ends them.
 */
const ALL: Reaction[] = [
  "think",
  "wink",
  "laugh",
  "smile",
  "sad",
  "wave",
  "stretch",
  "cheer",
  "sleepy",
  "spin",
];

test("every reaction has a duration entry and a look entry", () => {
  for (const kind of ALL) {
    expect(kind in REACTION_MS, kind).toBe(true);
    expect(kind in REACTION_EXPRESSION, kind).toBe(true);
  }
  expect(Object.keys(REACTION_MS).sort()).toEqual([...ALL].sort());
});

test("only thinking and sleeping hold; everything else ends by itself, none for long", () => {
  const holds = ALL.filter((kind) => REACTION_MS[kind] === null);
  expect(holds.sort()).toEqual(["sleepy", "think"]);
  for (const kind of ALL.filter((k) => !holds.includes(k)))
    expect(REACTION_MS[kind] as number, kind).toBeLessThanOrEqual(1800);
});

test("the looks are the family's own: laughing is happy eyes, winking is a wink, sad has worried brows", () => {
  expect(REACTION_EXPRESSION.laugh?.eye).toBe("happy");
  expect(REACTION_EXPRESSION.cheer?.eye).toBe("happy");
  expect(REACTION_EXPRESSION.wink?.eye).toBe("wink");
  expect(REACTION_EXPRESSION.sad?.brow).toBe("worry");
  expect(REACTION_EXPRESSION.sleepy?.eye).toBe("chill");
  // Thinking is the "working" state of the face (the dots), not an expression of its own.
  expect(REACTION_EXPRESSION.think).toBeNull();
});
