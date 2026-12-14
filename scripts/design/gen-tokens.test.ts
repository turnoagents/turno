/**
 * The generator's promises, as tests: same input gives the same bytes, and one token changed gives
 * one line changed. The second one is what makes the conference mode (`--check`) readable in a
 * review: a diff of one line names the token, a diff of forty hides it.
 */

import { describe, expect, test } from "bun:test";
import { diffLines, renderTokens } from "./gen-tokens";
import type { Tokens } from "./lib/tokens";

const base: Tokens = {
  colors: {
    "bg/canvas": { light: "#FFFFFF", dark: "#171717" },
    "text/strong": { light: "#1B1B1B", dark: "#F1F1F0" },
  },
  measures: {
    "radius/lg": 12,
    "space/16": 16,
  },
};

describe("renderTokens", () => {
  test("is deterministic", () => {
    expect(renderTokens(base)).toBe(renderTokens(structuredClone(base)));
  });

  test("one colour changed, one line changed", () => {
    const changed = structuredClone(base);
    changed.colors["bg/canvas"].dark = "#181818";

    const diff = diffLines(renderTokens(base), renderTokens(changed));

    expect(diff).toEqual([
      "-  --bg-canvas: #171717;",
      "+  --bg-canvas: #181818;",
    ]);
    expect(diff.filter((line) => line.startsWith("+"))).toHaveLength(1);
  });

  test("one measure changed, one line changed", () => {
    const changed = structuredClone(base);
    changed.measures["radius/lg"] = 10;

    const diff = diffLines(renderTokens(base), renderTokens(changed));

    expect(diff).toEqual([
      "-  --ds-radius-lg: 12px;",
      "+  --ds-radius-lg: 10px;",
    ]);
  });

  test("the same tokens in another order give the same bytes", () => {
    const reordered: Tokens = {
      colors: {
        "text/strong": base.colors["text/strong"],
        "bg/canvas": base.colors["bg/canvas"],
      },
      measures: { "space/16": 16, "radius/lg": 12 },
    };
    expect(renderTokens(reordered)).toBe(renderTokens(base));
  });

  test("every colour lands in both themes, every measure with px", () => {
    const css = renderTokens(base);
    const [light, dark] = css.split(".dark");
    expect(light).toContain("--bg-canvas: #ffffff;");
    expect(dark).toContain("--bg-canvas: #171717;");
    expect(css).toContain("--ds-space-16: 16px;");
  });

  test("no timestamp, so a rerun is not a diff", () => {
    expect(renderTokens(base)).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });
});
