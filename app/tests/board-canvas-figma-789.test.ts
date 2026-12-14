import { describe, expect, test } from "bun:test";
import type { BoardDocument, BoardNode } from "@openbot/shared/boards";
import {
  boardDocToFlowEdges,
  boardDocToFlowNodes,
  edgeSides,
} from "@/components/boards/board-canvas";
import { mentionedAgent } from "@/components/boards/board-thread";
import { boardVersionTitle } from "@/lib/pages/present";

const node = (
  id: string,
  kind: BoardNode["kind"],
  x: number,
  y: number,
  data: BoardNode["data"] = {},
): BoardNode => ({ id, kind, x, y, w: 200, h: 120, data });
const ctx = {
  readOnly: false,
  onTextChange: () => undefined,
  onDataChange: () => undefined,
  onOpenComment: () => undefined,
};
const agents = [
  { id: "1", name: "Ana", avatarSeed: "a" },
  { id: "2", name: "Ana Paula", avatarSeed: "b" },
  { id: "3", name: "Íris", avatarSeed: "c" },
];

describe("calling an agent in a comment", () => {
  test("the longest name wins, accents do not matter", () => {
    expect(mentionedAgent("@Ana Paula, vê isso?", agents)?.id).toBe("2");
    expect(mentionedAgent("oi @ana tudo bem", agents)?.id).toBe("1");
    expect(mentionedAgent("(@iris)", agents)?.id).toBe("3");
  });
  test("an e-mail or a longer word calls nobody", () => {
    expect(mentionedAgent("escreva para joao@ana.com", agents)).toBeUndefined();
    expect(mentionedAgent("@anabela", agents)).toBeUndefined();
  });
});

test("a connection leaves from the sides that face each other", () => {
  const a = node("a", "note", 0, 0);
  expect(edgeSides(a, node("b", "note", 10, 300), false)).toEqual({
    sourceHandle: "b",
    targetHandle: "t",
  });
  expect(edgeSides(a, node("b", "note", -400, 20), false)).toEqual({
    sourceHandle: "l",
    targetHandle: "r",
  });
  // A flow reads left to right wherever the next card is.
  expect(edgeSides(a, node("b", "action", 0, 300), true)).toEqual({
    sourceHandle: "r",
    targetHandle: "l",
  });
});

test("only the last card of a branch offers the next step", () => {
  const doc: BoardDocument = {
    schemaVersion: 1,
    nodes: [
      node("t", "trigger", 0, 0, { triggerType: "manual" }),
      node("x", "action", 400, 0, { actionKind: "notify_person" }),
      node("n", "note", 0, 400),
    ],
    edges: [
      { id: "e", from: "t", to: "x" },
      { id: "gone", from: "t", to: "missing" },
    ],
  };
  const last = boardDocToFlowNodes(doc, ctx, new Set(), "")
    .filter((each) => each.data.lastStep)
    .map((each) => each.id);
  expect(last).toEqual(["x"]);
  // A connection to a card that is gone is not drawn.
  expect(boardDocToFlowEdges(doc).map((edge) => edge.id)).toEqual(["e"]);
});

test("a version says what changed, in words", () => {
  const t = (key: string, values?: Record<string, unknown>) =>
    key.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name]));
  const at = (
    version: number,
    ids: string[],
    reason: string | null = null,
  ) => ({
    version,
    reason,
    document: { nodes: ids.map((id) => ({ id })), edges: [] },
  });
  expect(boardVersionTitle(t, at(1, ["a"]), undefined)).toBe("Board created");
  expect(boardVersionTitle(t, at(2, ["a", "b", "c"]), at(1, ["a"]))).toBe(
    "Added 2 items",
  );
  expect(boardVersionTitle(t, at(3, ["a"]), at(2, ["a", "b"]))).toBe(
    "Removed 1 item",
  );
});
