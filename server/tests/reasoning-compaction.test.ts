import { describe, expect, test } from "bun:test";
import { type BaseEvent, EventType } from "@ag-ui/client";
import { compactReasoningDeltas } from "../src/persistence/reasoning-compaction";

const ev = (type: EventType, extra: Record<string, unknown> = {}) =>
  ({ type, ...extra }) as unknown as BaseEvent;

describe("compactReasoningDeltas", () => {
  test("joins the deltas of each reasoning message into its first content event, in place", () => {
    const events = [
      ev(EventType.RUN_STARTED, { threadId: "t", runId: "r" }),
      ev(EventType.REASONING_START, { messageId: "a" }),
      ev(EventType.REASONING_MESSAGE_START, {
        messageId: "a",
        role: "reasoning",
      }),
      ev(EventType.REASONING_MESSAGE_CONTENT, { messageId: "a", delta: "Pen" }),
      ev(EventType.REASONING_MESSAGE_CONTENT, {
        messageId: "a",
        delta: "sando ",
      }),
      ev(EventType.REASONING_MESSAGE_CONTENT, {
        messageId: "a",
        delta: "aqui",
      }),
      ev(EventType.REASONING_MESSAGE_END, { messageId: "a" }),
      ev(EventType.REASONING_END, { messageId: "a" }),
      ev(EventType.TOOL_CALL_START, { toolCallId: "c", toolCallName: "ls" }),
      ev(EventType.REASONING_MESSAGE_START, {
        messageId: "b",
        role: "reasoning",
      }),
      ev(EventType.REASONING_MESSAGE_CONTENT, { messageId: "b", delta: "x" }),
      ev(EventType.REASONING_MESSAGE_CONTENT, { messageId: "b", delta: "y" }),
      ev(EventType.REASONING_MESSAGE_END, { messageId: "b" }),
      ev(EventType.RUN_FINISHED, { threadId: "t", runId: "r" }),
    ];
    const out = compactReasoningDeltas(events);
    expect(out.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.REASONING_START,
      EventType.REASONING_MESSAGE_START,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_END,
      EventType.REASONING_END,
      EventType.TOOL_CALL_START,
      EventType.REASONING_MESSAGE_START,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_END,
      EventType.RUN_FINISHED,
    ]);
    expect((out[3] as unknown as { delta: string }).delta).toBe(
      "Pensando aqui",
    );
    expect((out[8] as unknown as { delta: string }).delta).toBe("xy");
    // The input is not changed.
    expect((events[3] as unknown as { delta: string }).delta).toBe("Pen");
  });

  test("leaves a stream without repeated reasoning deltas as it is", () => {
    const events = [
      ev(EventType.TEXT_MESSAGE_CONTENT, { messageId: "m", delta: "oi" }),
      ev(EventType.REASONING_MESSAGE_CONTENT, {
        messageId: "a",
        delta: "só um",
      }),
    ];
    expect(compactReasoningDeltas(events)).toBe(events);
  });

  test("a thousand deltas become one", () => {
    const events = [
      ev(EventType.REASONING_MESSAGE_START, {
        messageId: "a",
        role: "reasoning",
      }),
      ...Array.from({ length: 1000 }, () =>
        ev(EventType.REASONING_MESSAGE_CONTENT, { messageId: "a", delta: "." }),
      ),
      ev(EventType.REASONING_MESSAGE_END, { messageId: "a" }),
    ];
    const out = compactReasoningDeltas(events);
    expect(out).toHaveLength(3);
    expect((out[1] as unknown as { delta: string }).delta).toHaveLength(1000);
  });
});
