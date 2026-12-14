import { expect, test } from "bun:test";
import { decideRow, NAME_MIN_CHARS } from "@/components/frame/bot-row-name";

/*
 * #376 D01 r2: the sidebar row's name has priority, and the role is never a lone separator.
 *
 * From the capture where "Turno" read "Tur…" beside "· Trabalho do dia a dia", and where "Pedro
 * Henri…" left just "·". The rule:
 *  - the name is not cut before the role has had its chance;
 *  - the name gives up characters for the role, never below twelve;
 *  - the role is drawn whole when it fits in that room, and cut only when it is long;
 *  - the separator never shows on its own.
 */

const ROW = 144; // the name-and-role slot of the 216 px sidebar.
const GAP = 4;
const SLACK = 2;

test("both fit: the whole name and the whole role", () => {
  expect(
    decideRow({ available: ROW, name: 36, role: 92, nameMin: 60 }),
  ).toEqual({ kind: "whole" });
});

test("a long name and a short role: the name gives way and the role is whole", () => {
  // "Pedro Henri…" leaves room for "· CFO" exactly as written, so it is not cut.
  expect(
    decideRow({ available: 190, name: 440, role: 29, nameMin: 96 }),
  ).toEqual({ kind: "name-cut" });
});

test("a short name and a long role: the name stays whole and the role is cut", () => {
  // 144 − 4 − 2 − 36 = 102 px for the role, which is where the cut is capped.
  expect(
    decideRow({ available: ROW, name: 36, role: 200, nameMin: 40 }),
  ).toEqual({ kind: "role-cut", maxRole: ROW - GAP - SLACK - 36 });
});

test("both long: the name down to twelve characters, the role to the rest", () => {
  const out = decideRow({ available: ROW, name: 300, role: 300, nameMin: 60 });
  expect(out).toEqual({
    kind: "both-cut",
    maxRole: ROW - GAP - SLACK - 60,
  });
});

test("the name is never cut below twelve of its characters", () => {
  // Even the first twelve characters leave less than a readable role.
  expect(
    decideRow({ available: ROW, name: 300, role: 200, nameMin: 140 }),
  ).toEqual({ kind: "none" });
});

test("a role too small to read is dropped, and the name keeps the row", () => {
  expect(
    decideRow({ available: ROW, name: 100, role: 10, nameMin: 40 }),
  ).toEqual({ kind: "none" });
});

test("a role that would be cut to a sliver is refused", () => {
  // Room for the name and a couple of pixels: "· …" is not a role.
  expect(
    decideRow({ available: ROW, name: 100, role: 60, nameMin: ROW - 10 }),
  ).toEqual({ kind: "none" });
});

test("the gap and the rounding slack both count", () => {
  expect(
    decideRow({ available: 146, name: 60, role: 80, nameMin: 30 }),
  ).toEqual({ kind: "whole" });
  expect(
    decideRow({ available: 145, name: 60, role: 80, nameMin: 30 }),
  ).not.toEqual({ kind: "whole" });
});

test("the minimum the name keeps is twelve characters", () => {
  expect(NAME_MIN_CHARS).toBe(12);
});
