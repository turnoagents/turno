import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import { withEarlierHistory } from "../src/persistence/thread-history-fill";

const m = (id: string, role: Message["role"] = "user") =>
  ({ id, role, content: id }) as Message;

describe("withEarlierHistory", () => {
  const stored = [m("a"), m("b", "assistant"), m("c"), m("d", "assistant")];

  test("puts back the stored messages before the screen's first one", () => {
    const sent = [m("c"), m("d", "assistant"), m("e")];
    expect(withEarlierHistory(stored, sent).map((x) => x.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
  });

  test("keeps the screen's versions and order", () => {
    const edited = { ...m("c"), content: "editada" } as Message;
    const out = withEarlierHistory(stored, [edited, m("e")]);
    expect(out[2]).toBe(edited);
  });

  test("a screen that already has everything is left as sent", () => {
    const sent = [...stored, m("e")];
    expect(withEarlierHistory(stored, sent)).toBe(sent);
  });

  test("a first message the snapshot does not know leaves the turn as sent", () => {
    const sent = [m("x")];
    expect(withEarlierHistory(stored, sent)).toBe(sent);
    expect(withEarlierHistory([], sent)).toBe(sent);
  });

  test("does not repeat a message the screen sent later", () => {
    const sent = [m("c"), m("a"), m("e")];
    expect(withEarlierHistory(stored, sent).map((x) => x.id)).toEqual([
      "b",
      "c",
      "a",
      "e",
    ]);
  });
});
