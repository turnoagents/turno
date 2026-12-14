import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { transcriptForCache } from "../src/lib/copilot/transcript-cache";

/**
 * What the browser keeps for the next opening (#610 r2).
 *
 * Twenty lines of the tail, never a turn written for a model (#622), and the clock map cut to the
 * same ids. The cache paints before the server answers, so everything in it is something the
 * person already saw.
 */

const user: Message = { id: "u1", role: "user", content: "oi" };
const assistant: Message = { id: "a1", role: "assistant", content: "olá" };
const internal: Message = {
  id: "internal:handoff:run-1",
  role: "user",
  content: "You asked another Bot…",
};

const many = (count: number): Message[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `m-${index + 1}`,
    role: index % 2 === 0 ? "user" : "assistant",
    content: `linha ${index + 1}`,
  }));

describe("the transcript cache", () => {
  test("keeps the last twenty lines", () => {
    const kept = transcriptForCache(many(25));
    expect(kept.messages).toHaveLength(20);
    expect(kept.messages[0]?.id).toBe("m-6");
    expect(kept.messages.at(-1)?.id).toBe("m-25");
  });

  test("drops a turn written for a model, even at the end", () => {
    const kept = transcriptForCache([user, internal, assistant]);
    expect(kept.messages.map((message) => message.id)).toEqual(["u1", "a1"]);
  });

  test("keeps a clock only for what it kept", () => {
    const kept = transcriptForCache(many(25), {
      "m-1": "2026-12-01T09:00:00.000Z",
      "m-25": "2026-12-01T10:00:00.000Z",
      "internal:handoff:run-1": "2026-12-01T09:30:00.000Z",
    });
    expect(Object.keys(kept.messageTimes)).toEqual(["m-25"]);
  });

  test("empty stays empty", () => {
    expect(transcriptForCache([], {})).toEqual({
      messages: [],
      messageTimes: {},
    });
  });
});
