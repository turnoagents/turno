import { expect, test } from "bun:test";
import { hostDiff } from "@/lib/files/host-diff";

test("an appended line is one addition, not the whole file", () => {
  const diff = hostDiff("a\nb", "a\nb\nc");
  expect(diff.added).toBe(1);
  expect(diff.removed).toBe(0);
  expect(diff.rows.map((row) => row.text)).toEqual(["a", "b", "c"]);
  expect(diff.rows.filter((row) => row.kind === "add")).toHaveLength(1);
  expect(diff.rows.some((row) => row.kind === "del")).toBe(false);
});

test("a replaced line is one addition and one removal", () => {
  const diff = hostDiff("a\nb", "a\nc");
  expect(diff.added).toBe(1);
  expect(diff.removed).toBe(1);
});

test("a created file counts every line as an addition", () => {
  const diff = hostDiff("", "1\n2\n3");
  expect(diff.added).toBe(3);
  expect(diff.removed).toBe(0);
});
