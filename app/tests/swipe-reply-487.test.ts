import { expect, test } from "bun:test";
import {
  canStartAt,
  decideDirection,
  fingerVelocity,
  followedSwipe,
  longPressMoved,
  PRESS_SHRINK,
  shouldReply,
} from "@/hooks/use-swipe-reply";

/*
 * #487, gesture v2: the pull and the hold are decided by a handful of numbers, and those numbers
 * are the whole difference between "reply" and a stolen scroll. Each rule is asked here without a
 * browser; the finger table in the e2e asks the same rules with real touch events.
 */
test("the bubble follows the finger 1:1, then elastically toward 84", () => {
  expect(followedSwipe(0)).toBe(0);
  expect(followedSwipe(-20)).toBe(0);
  expect(followedSwipe(32)).toBe(32);
  expect(followedSwipe(48)).toBe(48);
  expect(followedSwipe(100)).toBeCloseTo(75.5, 1);
  expect(followedSwipe(1_000)).toBeGreaterThan(83.9);
  expect(followedSwipe(1_000)).toBeLessThan(84);
});

test("the release responds at 32, or at 18 with a 0.35 px/ms flick", () => {
  expect(shouldReply(0, 0, false)).toBe(false);
  expect(shouldReply(17, 0.5, false)).toBe(false);
  expect(shouldReply(18, 0.34, false)).toBe(false);
  expect(shouldReply(18, 0.35, false)).toBe(true);
  expect(shouldReply(5, 0, true)).toBe(true);
});

test("the direction is decided after 8px, at 45 degrees", () => {
  expect(decideDirection(8, 0)).toBe("horizontal");
  expect(decideDirection(8, 7)).toBe("horizontal");
  expect(decideDirection(8, 8)).toBe("horizontal");
  expect(decideDirection(8, 9)).toBe("vertical");
  expect(decideDirection(0, 8)).toBe("vertical");
  expect(decideDirection(7, 0)).toBe("none");
  expect(decideDirection(7, 7)).toBe("none");
  expect(decideDirection(-8, 0)).toBe("vertical");
  expect(decideDirection(-0.6, 0)).toBe("none");
  expect(decideDirection(-1.2, 0)).toBe("none");
});

test("a left tremor does not cancel the pull", () => {
  /*
   * THE SEQUENCE FROM THE REVIEW (#487, Atlas): Safari delivers touchmove from the first pixel, and
   * a -0.6px wobble used to be read as "back gesture". The pull survives the tremor and is still
   * horizontal when the finger actually moves right.
   */
  const decisions = [-0.6, -1.2, 2, 9, 40].map((dx) =>
    decideDirection(dx, dx * 0.1),
  );
  expect(decisions).toEqual([
    "none",
    "none",
    "none",
    "horizontal",
    "horizontal",
  ]);
});

test("a hold that moves more than 10px is no longer a hold", () => {
  expect(longPressMoved(10, 0)).toBe(false);
  expect(longPressMoved(11, 0)).toBe(true);
  expect(longPressMoved(8, 8)).toBe(true);
});

test("the left edge belongs to iOS, and the press scale is the design's", () => {
  expect(canStartAt(17)).toBe(true);
  expect(canStartAt(16)).toBe(false);
  expect(canStartAt(8)).toBe(false);
  expect(PRESS_SHRINK).toBe(0.97);
});

test("velocity is the average over the last 80ms", () => {
  expect(fingerVelocity([])).toBe(0);
  expect(fingerVelocity([{ x: 0, t: 0 }])).toBe(0);
  expect(
    fingerVelocity([
      { x: 0, t: 0 },
      { x: 20, t: 50 },
      { x: 40, t: 100 },
    ]),
  ).toBeCloseTo(0.4, 5);
  expect(
    fingerVelocity(
      [
        { x: 0, t: 0 },
        { x: 40, t: 100 },
      ],
      200,
    ),
  ).toBeCloseTo(0.4, 5);
});
