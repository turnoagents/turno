import { describe, expect, test } from "bun:test";
import type { DeliveredFilePart } from "@openbot/shared/delivered-file";
import type { DeliveredFile } from "../src/files/deliver";
import {
  DeliveredParts,
  toDeliveredFilePart,
  withDeliveredParts,
} from "../src/files/parts";

/*
 * The `file` part a delivered file is announced by (`F1c`).
 *
 * Two things can be right and still leave the card dark: the file stored, and the part never put on
 * the message the screen draws. These tests hold the shape the screen reads and the one property a
 * second persist of the same run would otherwise break.
 */

const file = (overrides: Partial<DeliveredFile> = {}): DeliveredFile => ({
  id: "11111111-1111-1111-1111-111111111111",
  name: "relatório.pdf",
  size: 14,
  mimeType: "application/pdf",
  kind: "pdf",
  ...overrides,
});

describe("the delivered part", () => {
  test("carries the contract fields the screen narrows on", () => {
    expect(toDeliveredFilePart(file())).toEqual({
      type: "file",
      fileId: "11111111-1111-1111-1111-111111111111",
      name: "relatório.pdf",
      size: 14,
      mimeType: "application/pdf",
      kind: "pdf",
    } satisfies DeliveredFilePart);
  });

  test("records per thread, in delivery order, once per file", () => {
    const parts = new DeliveredParts();
    parts.add("thread-a", file({ id: "a", name: "a.pdf" }));
    parts.add("thread-a", file({ id: "b", name: "b.pdf" }));
    // The same file twice is one card: a tool retried by the model must not double it.
    parts.add("thread-a", file({ id: "a", name: "a.pdf" }));
    parts.add("thread-b", file({ id: "c", name: "c.pdf" }));

    expect(parts.of("thread-a").map((part) => part.fileId)).toEqual(["a", "b"]);
    expect(parts.of("thread-b").map((part) => part.fileId)).toEqual(["c"]);
    expect(parts.of("thread-nobody")).toEqual([]);
  });

  test("a thread cleared keeps nothing for the next turn", () => {
    const parts = new DeliveredParts();
    parts.add("thread-a", file());
    parts.clear("thread-a");
    expect(parts.of("thread-a")).toEqual([]);
  });

  test("an empty thread id records nothing rather than a nameless bucket", () => {
    const parts = new DeliveredParts();
    parts.add("", file());
    expect(parts.of("")).toEqual([]);
  });
});

describe("putting the parts on the turn", () => {
  const message = (role: string, content: unknown, id = `${role}-1`) => ({
    id,
    role,
    content,
  });

  test("the assistant's words become an array that keeps the sentence", () => {
    const parts = new DeliveredParts();
    parts.add("t", file());
    const written = withDeliveredParts(
      [message("user", "me manda o relatório"), message("assistant", "Segue.")],
      parts.of("t"),
    );
    expect(written[1].content).toEqual([
      { type: "text", text: "Segue." },
      toDeliveredFilePart(file()),
    ]);
    // The person's own turn is untouched.
    expect(written[0].content).toBe("me manda o relatório");
  });

  test("an empty answer still gets the card, with no invented sentence", () => {
    const parts = new DeliveredParts();
    parts.add("t", file());
    const written = withDeliveredParts(
      [message("user", "relatório?"), message("assistant", "")],
      parts.of("t"),
    );
    expect(written[1].content).toEqual([toDeliveredFilePart(file())]);
  });

  test("the LAST assistant message carries it, not an earlier answer", () => {
    const parts = new DeliveredParts();
    parts.add("t", file());
    const written = withDeliveredParts(
      [
        message("user", "olá", "u1"),
        message("assistant", "Oi!", "a1"),
        message("user", "relatório?", "u2"),
        message("assistant", "Segue.", "a2"),
      ],
      parts.of("t"),
    );
    expect(written[1].content).toBe("Oi!");
    expect(
      (written[3].content as Array<{ type: string }>).some(
        (part) => part.type === "file",
      ),
    ).toBe(true);
  });

  test("a second persist of the same run does not double the card", () => {
    const parts = new DeliveredParts();
    parts.add("t", file());
    const once = withDeliveredParts(
      [message("assistant", "Segue.")],
      parts.of("t"),
    );
    const twice = withDeliveredParts(once, parts.of("t"));
    const cards = (twice[0].content as Array<{ type: string }>).filter(
      (part) => part.type === "file",
    );
    expect(cards).toHaveLength(1);
  });

  test("no parts leaves the turn exactly as it was", () => {
    const turn = [message("assistant", "Segue.")];
    expect(withDeliveredParts(turn, [])).toEqual(turn);
  });

  test("a turn that said nothing before failing is not announced on somebody else's message", () => {
    // No assistant message at all: nothing to point the card at, and inventing one would put the
    // Bot's file on the person's own turn.
    const turn = [message("user", "relatório?")];
    expect(withDeliveredParts(turn, [toDeliveredFilePart(file())])).toEqual(
      turn,
    );
  });
});
