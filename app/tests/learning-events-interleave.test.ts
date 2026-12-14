import { expect, test } from "bun:test";
import type { VisibleChatItem } from "@/components/channels/chat-messages";
import type { LearningEvent } from "@/lib/learning/events";
import { interleaveLearningEvents } from "@/lib/learning/interleave";

function event(
  seq: number,
  type: LearningEvent["type"],
  afterMessageId: string | null,
  payload: Record<string, unknown>,
): LearningEvent {
  return {
    seq,
    eventId: `e${seq}`,
    threadId: "t1",
    runId: "r1",
    afterMessageId,
    type,
    version: 1,
    createdAt: "2026-11-18T12:00:00.000Z",
    payload,
  };
}

const user = (id: string): VisibleChatItem => ({
  kind: "text",
  id,
  role: "user",
  text: id,
});
const bot = (id: string): VisibleChatItem => ({
  kind: "text",
  id,
  role: "assistant",
  text: id,
});

test("a turn's memories and skill go after the agent's answer, not after the question", () => {
  const items = [user("u1"), bot("a1"), user("u2"), bot("a2")];
  const out = interleaveLearningEvents(items, [
    event(1, "memory.saved", "u1", { text: "gosta de café" }),
    event(2, "memory.updated", "u1", { previous: "azul", text: "verde" }),
    event(3, "skill.created", "u2", { skillId: "coisas", name: "coisas" }),
    event(4, "skill.proposed", "u2", { key: "coisas", hash: "x" }),
  ]);

  expect(out.map((item) => item.kind)).toEqual([
    "text",
    "text",
    "learning",
    "text",
    "text",
    "learning",
  ]);
  expect(out[2]?.kind === "learning" && out[2].events).toHaveLength(2);
  expect(out[5]?.kind === "learning" && out[5].events).toHaveLength(1);
});

test("memories of one run are one block, even when another run answers in the same turn", () => {
  const out = interleaveLearningEvents(
    [user("u1"), bot("a1")],
    [
      event(1, "memory.saved", "u1", { text: "a" }),
      event(2, "memory.saved", "u1", { text: "b" }),
      event(3, "memory.updated", "u1", { previous: "c", text: "d" }),
    ],
  );
  const learning = out.find((item) => item.kind === "learning");
  expect(learning?.kind === "learning" && learning.events).toHaveLength(3);
});

test("an event whose message is gone goes after the last turn", () => {
  const out = interleaveLearningEvents(
    [user("u1"), bot("a1")],
    [event(1, "memory.saved", "missing", { text: "a" })],
  );
  expect(out.at(-1)?.kind).toBe("learning");
});
