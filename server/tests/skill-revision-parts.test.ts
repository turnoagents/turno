import { describe, expect, test } from "bun:test";
import {
  SkillRevisionParts,
  withSkillRevisionParts,
} from "../src/plugins/skill-revision-parts";

/*
 * The `skill_revised` part a revision is announced by (`SKILL-AUTO`).
 *
 * The same property the delivered-file part is held to: a revision can be written and the line still
 * never appear, because the screen reads a part off the stored assistant message. These tests hold
 * the shape, the dedupe, and that the part lands on the assistant's own turn.
 */

const part = (overrides: Partial<{ slug: string; version: string }> = {}) => ({
  type: "skill_revised" as const,
  slug: overrides.slug ?? "review-notes",
  title: "Review notes",
  version: overrides.version ?? "a".repeat(64),
  previousVersion: "b".repeat(64),
  at: "2026-11-14T12:00:00.000Z",
});

test("delegated routine is stored on the assistant without changing its protocol text", () => {
  const routine = {
    type: "delegated_routine_created" as const,
    routineId: "r1",
    title: "Report",
    leader: "Lead",
    member: "Member",
    instruction: "Report",
    cron: "0 9 * * *",
    timezone: "UTC",
    at: "2026-11-14T12:00:00.000Z",
  };
  const original = [{ id: "m1", role: "assistant", content: "Done" }];
  const result = withSkillRevisionParts(original, [routine]);
  expect(result[0]).toEqual({ ...original[0], delegatedRoutines: [routine] });
  expect(withSkillRevisionParts(result, [routine])).toEqual(result);
});

describe("the revision registry", () => {
  test("records per thread, in the order it happened", () => {
    const parts = new SkillRevisionParts();
    parts.add("thread-a", part({ slug: "first" }));
    parts.add("thread-a", part({ slug: "second" }));
    parts.add("thread-b", part({ slug: "elsewhere" }));

    expect(parts.of("thread-a").map((recorded) => recorded.slug)).toEqual([
      "first",
      "second",
    ]);
    expect(parts.of("thread-b").map((recorded) => recorded.slug)).toEqual([
      "elsewhere",
    ]);
    expect(parts.of("thread-nobody")).toEqual([]);
  });

  test("the same revision twice is one line; a newer version is a second", () => {
    const parts = new SkillRevisionParts();
    parts.add("t", part({ slug: "notes", version: "1".repeat(64) }));
    // A retried tool call must not draw the same line twice.
    parts.add("t", part({ slug: "notes", version: "1".repeat(64) }));
    parts.add("t", part({ slug: "notes", version: "2".repeat(64) }));
    expect(parts.of("t")).toHaveLength(2);
  });

  test("a cleared thread keeps nothing for the next turn", () => {
    const parts = new SkillRevisionParts();
    parts.add("t", part());
    parts.clear("t");
    expect(parts.of("t")).toEqual([]);
  });

  test("an empty thread id records nothing rather than a nameless bucket", () => {
    const parts = new SkillRevisionParts();
    parts.add("", part());
    expect(parts.of("")).toEqual([]);
  });
});

describe("putting the part on the turn", () => {
  const message = (role: string, content: unknown, id = `${role}-1`) => ({
    id,
    role,
    content,
  });

  test("the assistant's words become an array that keeps the sentence", () => {
    const written = withSkillRevisionParts(
      [message("user", "revise it"), message("assistant", "Revisei.")],
      [part()],
    );
    expect(written[1].content).toEqual([
      { type: "text", text: "Revisei." },
      part(),
    ]);
    expect(written[0].content).toBe("revise it");
  });

  test("the LAST assistant message carries it, not an earlier answer", () => {
    const written = withSkillRevisionParts(
      [
        message("user", "olá", "u1"),
        message("assistant", "Oi!", "a1"),
        message("user", "revise?", "u2"),
        message("assistant", "Revisei.", "a2"),
      ],
      [part()],
    );
    expect(written[1].content).toBe("Oi!");
    expect(
      (written[3].content as Array<{ type: string }>).some(
        (entry) => entry.type === "skill_revised",
      ),
    ).toBe(true);
  });

  test("an empty answer still gets the line, with no invented sentence", () => {
    const written = withSkillRevisionParts(
      [message("user", "revise?"), message("assistant", "")],
      [part()],
    );
    expect(written[1].content).toEqual([part()]);
  });

  test("a second persist of the same run does not double the line", () => {
    const once = withSkillRevisionParts(
      [message("assistant", "Revisei.")],
      [part()],
    );
    const twice = withSkillRevisionParts(once, [part()]);
    expect(
      (twice[0].content as Array<{ type: string }>).filter(
        (entry) => entry.type === "skill_revised",
      ),
    ).toHaveLength(1);
  });

  test("no parts leaves the turn exactly as it was", () => {
    const turn = [message("assistant", "Revisei.")];
    expect(withSkillRevisionParts(turn, [])).toEqual(turn);
  });

  test("a turn with no assistant message is not announced on somebody else's", () => {
    // The Bot failed before answering: inventing a message would put its revision on the person's.
    const turn = [message("user", "revise?")];
    expect(withSkillRevisionParts(turn, [part()])).toEqual(turn);
  });

  test("a file's part already there is kept beside a revision", () => {
    // Both parts can arrive in one run, and each is added, never replaced.
    const withFile = [
      {
        ...message("assistant", ""),
        content: [
          {
            type: "file",
            fileId: "f",
            name: "n",
            size: 1,
            mimeType: "t",
            kind: "other",
          },
        ],
      },
    ];
    const written = withSkillRevisionParts(withFile, [part()]);
    expect(written[0].content).toHaveLength(2);
  });
});
