import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  estimateMessagesTokens,
  fitHistoryForModel,
  messageTokens,
} from "../src/conversation/context-fit";

const message = (
  id: string,
  role: "user" | "assistant" | "tool" | "system",
  content: string,
): Message => ({ id, role, content }) as Message;

const conversation = (count: number): Message[] =>
  Array.from({ length: count }, (_, index) =>
    message(
      `m-${index}`,
      index % 2 === 0 ? "user" : "assistant",
      `Message ${index} with enough words to occupy a few tokens in the estimate.`,
    ),
  );

describe("fitting a history into the model window", () => {
  test("a conversation that already fits is returned untouched", () => {
    const messages = conversation(4);
    const result = fitHistoryForModel({
      messages,
      contextWindow: 20_000,
      maxOutputTokens: 2_000,
    });
    expect(result.compacted).toBe(false);
    expect(result.omitted).toBe(0);
    expect(result.messages).toBe(messages);
    expect(result.afterTokens).toBe(result.beforeTokens);
    expect(result.encodedMessages).toBe(0);
    expect(result.encodedTokens).toBe(0);
  });

  test("an oversized conversation keeps the recent messages and one omission line", () => {
    const messages = conversation(200);
    const result = fitHistoryForModel({
      messages,
      contextWindow: 4_096,
      maxOutputTokens: 512,
      reservedTokens: 200,
    });
    const target = Math.floor((4_096 - 512) * 0.7);
    expect(result.compacted).toBe(true);
    expect(result.omitted).toBeGreaterThan(0);
    expect(result.afterTokens).toBeLessThanOrEqual(target);
    const markers = result.messages.filter((entry) =>
      String(entry.content).startsWith("parte antiga da conversa omitida"),
    );
    expect(markers).toHaveLength(1);
    expect(markers[0]?.content).toBe(
      `parte antiga da conversa omitida (${result.omitted} mensagens)`,
    );
  });

  test("the system instructions survive the cut", () => {
    const system = message(
      "system-1",
      "system",
      "Never lose these instructions.",
    );
    const messages = [system, ...conversation(200)];
    const result = fitHistoryForModel({
      messages,
      contextWindow: 4_096,
      maxOutputTokens: 512,
    });
    expect(result.compacted).toBe(true);
    expect(result.messages).toContain(system);
    expect(result.messages[0]).toBe(system);
  });

  test("a tool result at the boundary keeps its assistant call", () => {
    const messages = [
      ...conversation(100),
      message("call-message", "assistant", "calling"),
      message("tool-result", "tool", "result"),
      message("after", "assistant", "done"),
    ];
    // Give the assistant call a tool call id, which is what the tool result names.
    (messages[100] as unknown as { toolCalls: unknown[] }).toolCalls = [
      {
        id: "call-1",
        type: "function",
        function: { name: "read", arguments: "{}" },
      },
    ];
    (messages[101] as unknown as { toolCallId: string }).toolCallId = "call-1";

    const result = fitHistoryForModel({
      messages,
      contextWindow: 4_096,
      maxOutputTokens: 512,
    });
    const keptCall = result.messages.find(
      (entry) => entry.id === "call-message",
    );
    const keptResult = result.messages.find(
      (entry) => entry.id === "tool-result",
    );
    expect(keptCall !== undefined).toBe(keptResult !== undefined);
    if (keptResult) {
      const calls = (keptCall as unknown as { toolCalls?: { id: string }[] })
        .toolCalls;
      expect(calls?.some((call) => call.id === "call-1")).toBe(true);
    }
  });

  test("a pending approval survives even when it is old", () => {
    const pending = message("pending-call", "assistant", "May I?");
    (pending as unknown as { toolCalls: unknown[] }).toolCalls = [
      {
        id: "approval-1",
        type: "function",
        function: { name: "delete", arguments: '{"id":"1"}' },
      },
    ];
    const pendingResult = message("pending-result", "tool", "waiting");
    (pendingResult as unknown as { toolCallId: string }).toolCallId =
      "approval-1";
    const messages = [pending, pendingResult, ...conversation(150)];
    const result = fitHistoryForModel({
      messages,
      contextWindow: 4_096,
      maxOutputTokens: 512,
      resumeIds: new Set(["approval-1"]),
    });
    expect(result.compacted).toBe(true);
    expect(result.messages).toContain(pending);
    expect(result.messages).toContain(pendingResult);
  });

  test("a 10 MB history encodes only around the target, not the whole history", () => {
    const filler =
      "The quick brown fox jumps over the lazy dog and writes a few words about the project. "
        .repeat(31)
        .slice(0, 2_500);
    const messages = Array.from({ length: 4_000 }, (_, index) =>
      message(
        `bulk-${index}`,
        index % 2 === 0 ? "user" : "assistant",
        `Message ${index} ${filler}`,
      ),
    );
    const target = Math.floor((128_000 - 16_384) * 0.7);
    const started = performance.now();
    const result = fitHistoryForModel({
      messages,
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
      reservedTokens: 4_000,
    });
    const elapsed = performance.now() - started;

    expect(result.compacted).toBe(true);
    expect(result.omitted).toBeGreaterThan(3_500);
    expect(result.afterTokens).toBeLessThanOrEqual(target);
    /* One target's worth of encodes, plus at most one message that crossed the line. */
    expect(result.encodedTokens).toBeLessThanOrEqual(Math.ceil(target * 1.2));
    /* On the Mac this is well under 300 ms; the ceiling here only catches an O(history) regression. */
    expect(elapsed).toBeLessThan(2_000);
  });

  test("the estimate counts tool arguments as well as prose", () => {
    const plain = message("plain", "assistant", "hello");
    const called = message("called", "assistant", "hello");
    (called as unknown as { toolCalls: unknown[] }).toolCalls = [
      {
        id: "call-1",
        type: "function",
        function: {
          name: "read_file",
          arguments: JSON.stringify({ path: "a".repeat(500) }),
        },
      },
    ];
    expect(messageTokens(called)).toBeGreaterThan(messageTokens(plain));
    expect(estimateMessagesTokens([plain, called])).toBe(
      messageTokens(plain) + messageTokens(called),
    );
  });
});
