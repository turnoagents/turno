import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import { journaledMessages } from "../src/persistence/postgres-runner";
import { SkillRevisionParts } from "../src/plugins/skill-revision-parts";

/*
 * The part reaches the turn the journal writes (`SKILL-AUTO`).
 *
 * The registry is the in-memory half; this is the other half, and it is the one that decides whether
 * the line is still there after a reload. `journaledMessages` is the runner's own function rather
 * than a copy of its logic, so this holds what the next run actually reads.
 *
 * Plain, no database: the journal's arithmetic is about messages, not rows.
 */

const part = (slug = "review-notes", version = "a".repeat(64)) => ({
  type: "skill_revised" as const,
  slug,
  title: "Review notes",
  version,
  previousVersion: "b".repeat(64),
  at: "2026-11-14T12:00:00.000Z",
});

const turn = (): Message[] => [
  { id: "u1", role: "user", content: "revise a skill minha" },
  { id: "a1", role: "assistant", content: "Revisei." },
];

describe("the journal writes the revised part", () => {
  test("on the assistant turn, keeping the sentence", () => {
    const written = journaledMessages({
      snapshot: turn(),
      input: [],
      delivered: [],
      revised: [part()],
    });
    const content = written[1].content as Array<{
      type: string;
      text?: string;
    }>;
    expect(content[0]).toEqual({ type: "text", text: "Revisei." });
    expect(content.some((entry) => entry.type === "skill_revised")).toBe(true);
    expect(written[0].content).toBe("revise a skill minha");
  });

  test("a run that revised nothing is written exactly as before", () => {
    const written = journaledMessages({
      snapshot: turn(),
      input: [],
      delivered: [],
    });
    expect(written).toEqual(turn());
  });

  test("a file and a revision in one run both survive", () => {
    // The two registries append; neither may replace the other's part.
    const written = journaledMessages({
      snapshot: turn(),
      input: [],
      delivered: [
        {
          type: "file",
          fileId: "f",
          name: "n",
          size: 1,
          mimeType: "text/plain",
          kind: "markdown",
        },
      ],
      revised: [part()],
    });
    const types = (written[1].content as Array<{ type: string }>).map(
      (entry) => entry.type,
    );
    expect(types).toEqual(["text", "file", "skill_revised"]);
  });

  test("the registry is cleared once written, so the next turn does not inherit it", () => {
    /*
     * The runner's own sequence: it reads, writes, then clears only on success. Held here as the
     * contract the runner follows, because a registry that keeps a part announces it twice.
     */
    const parts = new SkillRevisionParts();
    parts.add("thread-a", part());
    const first = journaledMessages({
      snapshot: turn(),
      input: [],
      delivered: [],
      revised: parts.of("thread-a"),
    });
    parts.clear("thread-a");
    const second = journaledMessages({
      snapshot: turn(),
      input: [],
      delivered: [],
      revised: parts.of("thread-a"),
    });
    expect(
      (first[1].content as Array<{ type: string }>).some(
        (entry) => entry.type === "skill_revised",
      ),
    ).toBe(true);
    expect(second).toEqual(turn());
  });
});
