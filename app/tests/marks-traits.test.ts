import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  svgDrawsOwnGround,
  svgIsMonochrome,
} from "@/components/marks/brand-mark";
import {
  MONOCHROME_MARKS,
  markFileId,
  OWN_GROUND_MARKS,
} from "@/lib/marks-traits";

/*
 * #401: the marks are files the browser fetches, so how each one is drawn (a one-colour mask, or a
 * disc that takes no tile) is a table, not a reading of the drawing. This is what keeps the table
 * true: it recomputes both lists from `shared/marks` and fails, printing the arrays, on any drift.
 */
const dir = join(import.meta.dir, "../../shared/marks");
const ids = readdirSync(dir)
  .filter((file) => file.endsWith(".svg"))
  .map((file) => file.slice(0, -4));
const read = (id: string) => readFileSync(join(dir, `${id}.svg`), "utf8");

describe("the marks' traits table", () => {
  test("the one-colour marks are exactly the files that draw in currentColor alone", () => {
    const expected = ids.filter((id) => svgIsMonochrome(read(id))).sort();
    expect([...MONOCHROME_MARKS].sort()).toEqual(expected);
  });

  test("the marks that fill their own square are exactly the discs and tiles", () => {
    const expected = ids.filter((id) => svgDrawsOwnGround(read(id))).sort();
    expect([...OWN_GROUND_MARKS].sort()).toEqual(expected);
  });

  test("the two alias ids read the file of the mark they stand for", () => {
    expect(markFileId("github-mcp")).toBe("github");
    expect(markFileId("gmail-mcp")).toBe("gmail");
    expect(markFileId("slack")).toBe("slack");
  });

  test("every id in the table is a file", () => {
    for (const id of [...MONOCHROME_MARKS, ...OWN_GROUND_MARKS])
      expect(ids).toContain(id);
  });
});
