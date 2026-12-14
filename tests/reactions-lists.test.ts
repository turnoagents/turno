import { expect, test } from "bun:test";
import {
  ANSWERING_REACTIONS,
  REACTIONS as APP_REACTIONS,
  PICKER_REACTIONS,
} from "../app/src/lib/reaction-list";
import { REACTIONS as SERVER_REACTIONS } from "../server/src/channels/reactions";

/*
 * #487 review: one list, two sides. The design's 18 must be accepted by the server; the desktop and
 * iPad picker keep the old eight. If either list drifts, this fails before a reaction is refused in
 * front of a person.
 */
test("the app and the server accept the same 18 reactions, in the same order", () => {
  expect(APP_REACTIONS).toEqual([...SERVER_REACTIONS]);
  expect(APP_REACTIONS).toHaveLength(18);
  expect(PICKER_REACTIONS).toEqual(APP_REACTIONS.slice(0, 8));
  expect(ANSWERING_REACTIONS).toEqual(["👍", "✅"]);
});

test("the variation selectors are the exact ones", () => {
  // U+2764 U+FE0F, and U+2B50 with no U+FE0F: the design's glyphs, not their look-alikes.
  expect(APP_REACTIONS).toContain("❤️");
  expect(APP_REACTIONS).not.toContain("❤");
  expect(APP_REACTIONS).toContain("⭐");
  expect(APP_REACTIONS).not.toContain("⭐️");
});

test("only 👍 and ✅ may continue a turn; 👎 never does", () => {
  for (const emoji of APP_REACTIONS) {
    const answers = (ANSWERING_REACTIONS as readonly string[]).includes(emoji);
    expect(answers).toBe(emoji === "👍" || emoji === "✅");
  }
  expect((ANSWERING_REACTIONS as readonly string[]).includes("👎")).toBe(false);
});
