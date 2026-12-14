import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { mergeStoredMessages } from "../src/components/channels/channel-chat";

const call = (id: string) => ({
  id,
  type: "function" as const,
  function: {
    name: "mcp__composio-airtable__AIRTABLE_LIST_BASES",
    arguments: "{}",
  },
});

const question: Message = {
  id: "user-1",
  role: "user",
  content: "What bases do I have?",
};
const result: Message = {
  id: "result-1",
  role: "tool",
  toolCallId: "call_1",
  content: "Refused. Connect Airtable.",
};
const answer: Message = {
  id: "answer-1",
  role: "assistant",
  content: "Airtable is not connected.",
};

describe("mergeStoredMessages", () => {
  test("a stored tool call the live turn already holds under another id is not added again", () => {
    const local: Message[] = [
      question,
      { id: "call_1", role: "assistant", toolCalls: [call("call_1")] },
      result,
      answer,
    ];
    const stored: Message[] = [
      question,
      {
        id: "assistant-call_1",
        role: "assistant",
        toolCalls: [call("call_1")],
      },
      result,
      answer,
    ];
    expect(mergeStoredMessages(local, stored)).toBe(local);
  });

  test("a missing stored message still lands before the live message holding the same call", () => {
    const local: Message[] = [
      { id: "call_1", role: "assistant", toolCalls: [call("call_1")] },
      result,
    ];
    const stored: Message[] = [
      question,
      {
        id: "assistant-call_1",
        role: "assistant",
        toolCalls: [call("call_1")],
      },
      result,
    ];
    expect(mergeStoredMessages(local, stored).map((m) => m.id)).toEqual([
      "user-1",
      "call_1",
      "result-1",
    ]);
  });

  test("a stored tool call the live turn does not hold is still added", () => {
    const local: Message[] = [question];
    const stored: Message[] = [
      question,
      {
        id: "assistant-call_2",
        role: "assistant",
        toolCalls: [call("call_2")],
      },
    ];
    expect(mergeStoredMessages(local, stored).map((m) => m.id)).toEqual([
      "user-1",
      "assistant-call_2",
    ]);
  });
});

/*
 * A10: the send gate can open before the history read. The message this tab just added must survive
 * the read, in the right place: older stored rows go before it, and a stored copy of it never
 * duplicates it.
 */
describe("mergeStoredMessages when a message was sent before the history read", () => {
  const sent: Message = {
    id: "sent-1",
    role: "user",
    content: "Diga oi",
  };

  test("the stored history lands before the sent message", () => {
    expect(
      mergeStoredMessages([sent], [question, answer], {
        before: "sent-1",
      }).map((message) => message.id),
    ).toEqual(["user-1", "answer-1", "sent-1"]);
  });

  test("a stored copy of the sent message is not duplicated", () => {
    expect(
      mergeStoredMessages([sent], [question, answer, sent], {
        before: "sent-1",
      }).map((message) => message.id),
    ).toEqual(["user-1", "answer-1", "sent-1"]);
  });

  test("a local history plus the sent message keeps their order", () => {
    expect(
      mergeStoredMessages([question, sent], [question], {
        before: "sent-1",
      }).map((message) => message.id),
    ).toEqual(["user-1", "sent-1"]);
  });

  test("a stored reply after the sent message stays after it", () => {
    const reply: Message = {
      id: "reply-1",
      role: "assistant",
      content: "Oi!",
    };
    expect(
      mergeStoredMessages([sent], [question, answer, sent, reply], {
        before: "sent-1",
      }).map((message) => message.id),
    ).toEqual(["user-1", "answer-1", "sent-1", "reply-1"]);
  });
});

/*
 * #489: the carried roster line stays in the list when the store's row arrives. The render decides
 * between them, on the exact visible list, so the carried row is still there if the real one leaves
 * in a replay. The merge must not destroy that fallback.
 */
describe("mergeStoredMessages with a carried roster line", () => {
  const carried: Message = {
    id: "following-1",
    role: "user",
    content: "Demore 10 segundos.",
  };
  const storedLine: Message = {
    id: "stored-user-1",
    role: "user",
    content: "Demore 10 segundos.",
  };

  test("the carried row is kept beside the store's copy for the render to decide", () => {
    const merged = mergeStoredMessages([carried], [storedLine]);
    expect(merged.map((message) => message.id)).toEqual([
      "following-1",
      "stored-user-1",
    ]);
  });

  test("a carried row already beside its real copy is left in place", () => {
    const merged = mergeStoredMessages([carried, storedLine], [storedLine]);
    expect(merged.map((message) => message.id)).toEqual([
      "following-1",
      "stored-user-1",
    ]);
  });
});

/*
 * #695: the server pages meet without overlapping — the cursor is the first message of the newer
 * page, so an earlier page shares no id with what is on screen. Without `before`, the merge appended
 * the older page after the newest messages and the conversation drew out of order.
 */
test("an earlier page with no shared anchor goes above the oldest message on screen", () => {
  const message = (number: number) =>
    ({
      id: `m${number}`,
      role: number % 2 === 0 ? "user" : "assistant",
      content: `message ${number}`,
    }) as Message;
  const local = [message(50), message(51)];
  const older = [message(48), message(49)];

  expect(
    mergeStoredMessages(local, older, { before: local[0]!.id }).map(
      (entry) => entry.id,
    ),
  ).toEqual(["m48", "m49", "m50", "m51"]);
});
