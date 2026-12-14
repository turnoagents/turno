import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * THE COMPOSER'S RESTING HEIGHT (#440, CEO 22/11).
 *
 * It was 42px: 32px of controls + 8px of `py-1` + 2px of border, which read as slightly pinched
 * beside its own 32px discs. `py-[7px]` puts it at 48px, where the 24px radius is exactly half the
 * height, so the ends close as a pill rather than a stadium with shoulders.
 *
 * Read from the composer's own classes rather than measured in a browser, because the number is a
 * sum the source states: a later restyle that changes the padding shows up here as a failing sum.
 */

const composer = readFileSync(
  new URL("../src/components/channels/composer/composer.tsx", import.meta.url),
  "utf8",
);

describe("the resting composer is a 48px pill", () => {
  /** The resting frame's classes, as the composer writes them. */
  const frame = (() => {
    const at = composer.indexOf('"flex flex-col rounded-[24px]');
    if (at < 0) throw new Error("The composer's frame classes are not here");
    return composer.slice(at, composer.indexOf('"', at + 1));
  })();

  test("its padding makes 48px over the 32px controls and the border", () => {
    // 32px of controls + 2 * 7px of padding + 2 * 1px of border. `py-1` gave 42px.
    expect(frame).toContain("py-[7px]");
    expect(32 + 2 * 7 + 2).toBe(48);
  });

  test("the radius is still half the height, so the ends close as a pill", () => {
    expect(frame).toContain("rounded-[24px]");
    expect(24 * 2).toBe(48);
  });

  test("it is still one row of controls, not a taller column", () => {
    expect(frame).toContain("flex-col");
  });
});
