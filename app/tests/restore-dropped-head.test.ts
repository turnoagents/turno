import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  restoreDroppedHead,
  restorePersonLines,
} from "@/components/channels/channel-chat";

const row = (id: string, role: "user" | "assistant", content = id) =>
  ({ id, role, content }) as Message;

test("a replay of the last run only gets the earlier turns back, in order (06/12)", () => {
  const kept = [row("a1", "user"), row("a2", "assistant"), row("b1", "user")];
  const snapshot = [row("b1", "user"), row("b2", "assistant")];
  expect(restoreDroppedHead(snapshot, kept).map((m) => m.id)).toEqual([
    "a1",
    "a2",
    "b1",
    "b2",
  ]);
});

test("a snapshot that shares nothing with the screen is another conversation and stays", () => {
  const kept = [row("a1", "user"), row("a2", "assistant")];
  const other = [row("x1", "user"), row("x2", "assistant")];
  expect(restoreDroppedHead(other, kept)).toBe(other);
});

test("rows after the first shared one are never put back (a retry or a take-back at the end)", () => {
  const kept = [
    row("a1", "user"),
    row("a2", "assistant"),
    row("a3", "assistant"),
  ];
  const current = [row("a1", "user"), row("a2", "assistant")];
  expect(restoreDroppedHead(current, kept)).toBe(current);
});

test("a taken-back line and an internal row stay out", () => {
  const kept = [
    row("internal:x:1", "user"),
    row("gone", "user"),
    row("b1", "user"),
  ];
  const current = [row("b1", "user"), row("b2", "assistant")];
  expect(
    restoreDroppedHead(current, kept, new Set(["gone"])).map((m) => m.id),
  ).toEqual(["b1", "b2"]);
});

test("the person's line dropped in the middle comes back, unless the same words are there", () => {
  const kept = [
    row("p1", "user", "oi"),
    row("r1", "assistant"),
    row("p2", "user", "e aí"),
  ];
  const middle = [
    row("r1", "assistant"),
    row("p2", "user", "e aí"),
    row("r2", "assistant"),
  ];
  expect(restorePersonLines(middle, kept).map((m) => m.id)).toEqual([
    "p1",
    "r1",
    "p2",
    "r2",
  ]);
  const renamed = [row("p1-new", "user", "oi"), row("r1", "assistant")];
  expect(restorePersonLines(renamed, kept.slice(0, 2))).toBe(renamed);
});
