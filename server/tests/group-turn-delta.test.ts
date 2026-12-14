/**
 * #743: a Space turn carries the new talk, not the last forty messages again.
 *
 * The context a Bot is given per turn used to grow with the conversation: every turn pasted up to
 * forty lines of up to 6,000 characters into its own thread. Here a turn carries only what came
 * after the Bot's cursor, plus a short summary of the earlier talk, under a character ceiling. The
 * cursor is kept on `group_bot_threads`, outside the Bot's thread, so the replay's pruning (#741)
 * does not make it see the same lines twice.
 */
import { describe, expect, test } from "bun:test";
import {
  GROUP_DELTA_LINES,
  GROUP_QUOTE_CHARS,
  groupTurnMessage,
} from "../src/channels/group";

const NAMES = new Map([
  ["ada", "Ada"],
  ["grace", "Grace"],
  ["linus", "Linus"],
]);
const SPEAKERS = ["ada", "grace", "linus"] as const;

type Line = { id: string; agentId: string | null; text: string };

/** Thirty turns of three speakers, each reply long enough to have dominated the old window. */
function thirtyTurns(): Line[] {
  const lines: Line[] = [
    { id: "call", agentId: null, text: "CALL_MARKER: plan the launch." },
  ];
  for (let turn = 0; turn < 30; turn += 1) {
    const agentId = SPEAKERS[turn % SPEAKERS.length] as string;
    lines.push({
      id: `m-${turn}`,
      agentId,
      text: `TURN_MARKER_${String(turn).padStart(2, "0")} ${"detail ".repeat(170)}`,
    });
  }
  return lines;
}

describe("a group turn carries the new talk, not the whole Space again", () => {
  test("the quoted context stays under the ceiling and does not grow with the Space", () => {
    const lines = thirtyTurns();
    const seen = new Map<string, string>();
    const sizes: number[] = [];
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] as Line;
      if (!line.agentId) continue;
      const message = groupTurnMessage(
        `turn-${index}`,
        "carry on",
        lines.slice(0, index),
        NAMES,
        new Set(),
        { since: seen.get(line.agentId) ?? null },
      );
      sizes.push(message.content.length);
      expect(message.content.length).toBeLessThanOrEqual(
        GROUP_QUOTE_CHARS + 1_000,
      );
      seen.set(line.agentId, line.id);
    }
    // Once the Space has some history, every turn is the same size, not the whole Space.
    const steady = Math.max(...sizes.slice(9, 12));
    const late = Math.max(...sizes.slice(-3));
    expect(late).toBeLessThan(steady + 1_000);
    expect(Math.max(...sizes)).toBeLessThan(GROUP_QUOTE_CHARS + 1_000);
  });

  test("the delta is what the peer said last, and the summary keeps the older talk short", () => {
    const lines = thirtyTurns();
    const message = groupTurnMessage(
      "turn",
      "Lin's question is for you",
      lines,
      NAMES,
      new Set(),
      { since: "m-18" },
    );
    // Ada last spoke at m-18, so what came after it is quoted, unedited and attributed.
    expect(message.content).toContain("TURN_MARKER_19");
    expect(message.content).toContain("TURN_MARKER_29");
    expect(message.content).toContain('"speaker":"Grace"');
    // The older talk is a short digest, not the transcript: the first turns are gone.
    expect(message.content).toContain("Earlier in this Space, in short");
    expect(message.content).not.toContain("TURN_MARKER_00");
    expect(message.content).not.toContain("CALL_MARKER");
  });

  test("a cursor whose row is gone falls back to the newest lines and a summary", () => {
    const lines = thirtyTurns();
    const message = groupTurnMessage(
      "turn",
      "continue",
      lines,
      NAMES,
      new Set(),
      { since: "pruned-by-the-replay" },
    );
    expect(message.content).toContain("TURN_MARKER_29");
    expect(message.content).toContain(`New since your last turn`);
    const fresh = JSON.parse(
      message.content.slice(
        message.content.indexOf("[", message.content.lastIndexOf("New since")),
      ),
    ) as unknown[];
    expect(fresh.length).toBeLessThanOrEqual(GROUP_DELTA_LINES);
  });

  test("the delta is only what changed, so the same text is not repeated turn after turn", () => {
    const lines = thirtyTurns();
    const first = groupTurnMessage(
      "turn-a",
      "go",
      lines.slice(0, 11),
      NAMES,
      new Set(),
      {
        since: null,
      },
    );
    const second = groupTurnMessage(
      "turn-b",
      "go",
      lines.slice(0, 12),
      NAMES,
      new Set(),
      {
        since: "m-9",
      },
    );
    expect(first.content).toContain("TURN_MARKER_09");
    expect(first.content).not.toContain("TURN_MARKER_10");
    expect(second.content).toContain("TURN_MARKER_10");
    const delta = second.content.split("New since your last turn")[1] ?? "";
    expect(delta).not.toContain("TURN_MARKER_03");
  });
});
