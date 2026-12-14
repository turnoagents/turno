import { describe, expect, test } from "bun:test";
import { newToolMessageIds } from "../src/persistence/postgres-runner";

/**
 * #649: a tool message may arrive only inside MESSAGES_SNAPSHOT. The clock already stamps events
 * that name a message; this helper names the new tool rows in a snapshot, and never the history
 * that the run already saw.
 */
describe("tool messages in a snapshot", () => {
  test("only new tool rows are clocked", () => {
    const seen = new Set(["old-tool"]);
    const ids = newToolMessageIds(
      [
        { id: "old-tool", role: "tool", content: "old" },
        { id: "new-tool", role: "tool", content: "new" },
        { id: "assistant", role: "assistant", content: "text" },
        { id: "new-tool", role: "tool", content: "duplicate" },
        { role: "tool", content: "no id" },
      ],
      seen,
    );
    expect(ids).toEqual(["new-tool"]);
  });

  test("a tool message already seen in this run is not repeated", () => {
    expect(
      newToolMessageIds(
        [{ id: "new-tool", role: "tool" }],
        new Set(["new-tool"]),
      ),
    ).toEqual([]);
  });
});
