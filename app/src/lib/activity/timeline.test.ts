import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { noteTimelineStart, recordTimeline, timelineFor } from "./timeline";

function message(
  id: string,
  role: "user" | "assistant" = "assistant",
): Message {
  return { id, role, content: id } as Message;
}

test("an answer that arrives while the page watches gets the hour it arrived", () => {
  const id = `timeline-arrival-${Math.random()}`;
  const asked = message("asked", "user");
  recordTimeline(id, [asked]);
  // The first read is history: no hour is invented for what was already there.
  expect(timelineFor(id).times.get(asked.id)).toBeUndefined();

  const answer = message("bot-answer:bot:run");
  recordTimeline(id, [asked, answer]);
  expect(typeof timelineFor(id).times.get(answer.id)).toBe("number");
});

test("history loaded above the conversation gets no invented hour", () => {
  const id = `timeline-history-${Math.random()}`;
  const current = message("current", "user");
  recordTimeline(id, [current]);
  const older = message("older", "user");
  recordTimeline(id, [older, current]);
  expect(timelineFor(id).times.get(older.id)).toBeUndefined();
});

test("a watched tool call keeps the hour it started", () => {
  const id = `timeline-tool-${Math.random()}`;
  noteTimelineStart(id, "call-1", 1_700_000_000_000);
  expect(timelineFor(id).times.get("call-1")).toBe(1_700_000_000_000);
});
