import { describe, expect, test } from "bun:test";
import type { BoardDocument } from "@openbot/shared/boards";
import { boardDocToFlowNodes } from "@/components/boards/board-canvas";

/*
 * The mini-map reads the dimensions React Flow was given, not the ones it measures afterwards
 * (#789). Passing only `style` left every node rectangle without a size and the mini-map drew an
 * empty grey box; this keeps the size on the node itself.
 */
test("a board node carries its size on the flow node, not only in its style", () => {
  const document: BoardDocument = {
    schemaVersion: 1,
    nodes: [
      {
        id: "note-1",
        kind: "note",
        x: 10,
        y: 20,
        w: 220,
        h: 120,
        data: { text: "Uma nota" },
      },
    ],
    edges: [],
  };
  const nodes = boardDocToFlowNodes(
    document,
    {
      readOnly: false,
      onTextChange: () => undefined,
      onDataChange: () => undefined,
      onOpenComment: () => undefined,
    },
    new Set(),
    "",
  );
  expect(nodes[0]).toMatchObject({
    id: "note-1",
    type: "note",
    position: { x: 10, y: 20 },
    width: 220,
    height: 120,
    style: { width: 220, height: 120 },
  });
});

describe("flow nodes keep the Figma size (#789 + #684)", () => {
  const ctx = {
    readOnly: false,
    onTextChange: () => undefined,
    onDataChange: () => undefined,
    onOpenComment: () => undefined,
  };
  const make = (data: Record<string, unknown>, kind: "trigger" | "action") =>
    boardDocToFlowNodes(
      {
        schemaVersion: 1,
        nodes: [{ id: "n1", kind, x: 0, y: 0, w: 280, h: 132, data }],
        edges: [],
      },
      ctx,
      new Set(),
      "",
    )[0];

  test("an empty trigger is the 320×141 «Adicionar gatilho» card", () => {
    const node = make({ triggerType: null }, "trigger");
    expect(node.type).toBe("trigger");
    expect([node.width, node.height]).toEqual([320, 141]);
  });

  test("a status trigger grows to fit De/Para and Projeto (Figma 320×308)", () => {
    const node = make({ triggerType: "task.status_changed" }, "trigger");
    expect([node.width, node.height]).toEqual([320, 308]);
  });

  test("an action is 320 wide whatever the stored size", () => {
    const node = make({ actionKind: "refresh_page_blocks" }, "action");
    expect([node.width, node.height]).toEqual([320, 222]);
  });
});
