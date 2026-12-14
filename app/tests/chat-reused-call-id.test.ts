import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { toVisibleChatItems } from "../src/components/channels/chat-messages";

/*
 * A model can reuse a tool call id in a later run of one conversation. Found on the test stack with a
 * model that answers every run with call_1: the second send_email drew no approval card until a
 * reload. The results were gathered by call id for the whole history, so the second call took the
 * answer to the first, and two rows shared one React key. A result answers the oldest call with its id
 * still waiting for one; the rows of reused ids are keyed by their message.
 */

const call = (id: string, name = "mcp__qamail__send_email") => ({
  id,
  type: "function" as const,
  function: { name, arguments: "{}" },
});

const first: Message[] = [
  { id: "ask-1", role: "user", content: "ENVIAR um email de teste" },
  {
    id: "run-1",
    role: "assistant",
    content: "",
    toolCalls: [call("call_1")],
  },
  {
    id: "answer-1",
    role: "tool",
    toolCallId: "call_1",
    content: "The person declined this action.",
  },
  { id: "reply-1", role: "assistant", content: "Blocked: Send email." },
];

const second: Message[] = [
  { id: "ask-2", role: "user", content: "ENVIAR outro email de teste" },
  {
    id: "run-2",
    role: "assistant",
    content: "",
    toolCalls: [call("call_1")],
  },
];

describe("a tool call id that a later run reuses", () => {
  test("each call gets its own result: the answered one keeps it, the waiting one has none", () => {
    const items = toVisibleChatItems([...first, ...second]);
    const tools = items.filter((item) => item.kind === "tool");
    expect(tools).toHaveLength(2);
    expect(tools[0]).toMatchObject({
      result: "The person declined this action.",
    });
    expect(tools[1]).not.toHaveProperty("result");
  });

  test("the two rows never share a key", () => {
    const items = toVisibleChatItems([...first, ...second]);
    const keys = items.map((item) => item.id);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("a call whose id is used once keeps its id and its result, as before", () => {
    const items = toVisibleChatItems(first);
    expect(items.find((item) => item.kind === "tool")).toMatchObject({
      id: "call_1",
      result: "The person declined this action.",
    });
  });
});
