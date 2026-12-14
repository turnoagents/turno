import { describe, expect, test } from "bun:test";
import {
  BOARD_CURSOR_THROTTLE_MS,
  BOARD_TEMPLATES,
  MAX_BOARD_NODES,
  MAX_BOARD_NOTE_CHARS,
} from "@openbot/shared/boards";
import { shouldBroadcastCursor } from "../src/boards/collab";
import { BoardValidationError } from "../src/boards/errors";
import {
  sanitizeBoardDocument,
  sanitizeBoardTitle,
} from "../src/boards/sanitize";

describe("server/boards sanitizer & collab guards (#789)", () => {
  test("every built-in template in pt-BR and en passes sanitizeBoardDocument", () => {
    for (const template of BOARD_TEMPLATES) {
      for (const locale of ["pt-BR", "en"] as const) {
        const doc = template.build(locale);
        const sanitized = sanitizeBoardDocument(doc);
        expect(sanitized.nodes.length).toBe(doc.nodes.length);
        expect(sanitized.edges.length).toBe(doc.edges.length);
      }
    }
  });

  test("rejects HTML/script injection in notes and titles", () => {
    expect(() => sanitizeBoardTitle("<script>alert(1)</script>")).toThrow(
      BoardValidationError,
    );
    expect(() =>
      sanitizeBoardDocument({
        schemaVersion: 1,
        nodes: [
          {
            id: "n1",
            kind: "note",
            x: 0,
            y: 0,
            w: 200,
            h: 100,
            data: { text: '<img src=x onerror="alert(1)">' },
          },
        ],
        edges: [],
      }),
    ).toThrow(BoardValidationError);
  });

  test("enforces caps: max 5,000 chars per note and max 2,000 nodes", () => {
    expect(() =>
      sanitizeBoardDocument({
        schemaVersion: 1,
        nodes: [
          {
            id: "n1",
            kind: "note",
            x: 0,
            y: 0,
            w: 200,
            h: 100,
            data: { text: "a".repeat(MAX_BOARD_NOTE_CHARS + 1) },
          },
        ],
        edges: [],
      }),
    ).toThrow(BoardValidationError);

    const tooMany = Array.from({ length: MAX_BOARD_NODES + 1 }, (_, i) => ({
      id: `n-${i}`,
      kind: "note",
      x: 0,
      y: 0,
      w: 100,
      h: 80,
      data: { text: "ok" },
    }));
    expect(() =>
      sanitizeBoardDocument({ schemaVersion: 1, nodes: tooMany, edges: [] }),
    ).toThrow(BoardValidationError);
  });

  test("live nodes strip extra fields and persist only ref", () => {
    const sanitized = sanitizeBoardDocument({
      schemaVersion: 1,
      nodes: [
        {
          id: "live-1",
          kind: "routine",
          x: 10,
          y: 20,
          w: 260,
          h: 130,
          data: {
            ref: "rtn_123",
            text: "should-be-stripped",
            title: "ignored",
          },
        },
      ],
      edges: [],
    });
    expect(sanitized.nodes[0]?.data).toEqual({ ref: "rtn_123" });
  });

  test("shouldBroadcastCursor enforces <= 20 Hz (>= 50 ms)", () => {
    expect(shouldBroadcastCursor(1000, 1020)).toBe(false);
    expect(shouldBroadcastCursor(1000, 1049)).toBe(false);
    expect(shouldBroadcastCursor(1000, 1000 + BOARD_CURSOR_THROTTLE_MS)).toBe(
      true,
    );
  });
});
