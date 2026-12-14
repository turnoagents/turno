import { expect, test } from "bun:test";
import { folderPathDisplay } from "@/lib/folders/path";

test("a long host path keeps its root and its last folder, with the middle cut", () => {
  const path = "/private/tmp/turno-dogfood-repo/reports/2026/august.csv";
  const shown = folderPathDisplay(path);
  expect(shown.head).toBe("/private/tmp/turno-dogfood-repo/repor");
  expect(shown.tail).toBe("ts/2026/august.csv");
  expect(`${shown.head}…${shown.tail}`).toContain("turno-dogfood-repo");
  expect(`${shown.head}…${shown.tail}`).toContain("august.csv");
});

test("a short path is shown whole", () => {
  expect(folderPathDisplay("/Users/me/Project")).toEqual({
    head: "/Users/me/Project",
    tail: null,
  });
});
