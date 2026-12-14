import { describe, expect, test } from "bun:test";
import { parseBusyInput } from "../src/channels/routes";

/**
 * The turn id the browser may name on `POST /:channelId/busy` (#454).
 *
 * It is optional, so an older tab that knows nothing about turns keeps announcing a boolean. When it
 * is there it is opaque to the server but bounded and restricted: it travels to every member's
 * socket, so it is not a place to put text.
 */
describe("parsing a busy announcement", () => {
  test("a bare boolean is still a busy announcement", () => {
    expect(parseBusyInput({ busy: true })).toEqual({
      ok: true,
      value: { busy: true },
    });
  });

  test("a turn id travels with the flag", () => {
    expect(parseBusyInput({ busy: false, turnId: "turn-a_1" })).toEqual({
      ok: true,
      value: { busy: false, turnId: "turn-a_1" },
    });
  });

  test("a flag that is not a boolean is refused", () => {
    expect(parseBusyInput({ busy: "yes" })).toEqual({
      ok: false,
      error: "busy must be true or false",
    });
    expect(parseBusyInput(null)).toEqual({
      ok: false,
      error: "busy must be true or false",
    });
  });

  test("an id with a character outside the shape is refused", () => {
    for (const turnId of ["turn a", "turn/a", "turn.a", "ação", ""]) {
      const parsed = parseBusyInput({ busy: true, turnId });
      expect(parsed.ok).toBe(false);
    }
  });

  test("an id longer than 64 is refused, one of exactly 64 is not", () => {
    expect(parseBusyInput({ busy: true, turnId: "a".repeat(65) }).ok).toBe(
      false,
    );
    expect(parseBusyInput({ busy: true, turnId: "a".repeat(64) }).ok).toBe(
      true,
    );
  });

  test("a non-string id is refused", () => {
    expect(parseBusyInput({ busy: true, turnId: 7 }).ok).toBe(false);
  });
});
