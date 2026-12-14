import { describe, expect, test } from "bun:test";
import type { Attachment } from "@copilotkit/react-core/v2";
import {
  composerIsBusy,
  mergeStoredMessages,
  quoteOf,
  takeQuote,
  toMessageContent,
  turnAnswered,
} from "@/components/channels/channel-chat";
import { attachmentUrl } from "@/lib/channels/attachments";
import { withoutQuote, withQuote } from "@/lib/channels/quote";
import { approvalWaitEvent } from "@/lib/copilot/approval-wait";
import { readableTurns } from "@/lib/copilot/thread-messages";

test("starting a host command does not claim an approval is waiting (#670)", () => {
  // In Auto and Full nothing is waiting; the old optimistic line flashed on every command.
  expect(
    approvalWaitEvent({
      type: "TOOL_CALL_START",
      toolCallName: "host_run_command",
    }),
  ).toBeUndefined();
  expect(
    approvalWaitEvent({
      type: "TOOL_CALL_START",
      toolCallName: "host_write_file",
    }),
  ).toBeUndefined();
  // A result or the end of the run takes the line down; the server's own ask puts it up.
  expect(approvalWaitEvent({ type: "TOOL_CALL_RESULT" })).toBe("clear");
  expect(approvalWaitEvent({ type: "RUN_FINISHED" })).toBe("clear");
  expect(approvalWaitEvent({ type: "RUN_ERROR" })).toBe("clear");
});

test("a replay is not a turn in flight for the composer queue (#683)", () => {
  // The agent reports itself running for the whole history replay; the composer must not park.
  expect(
    composerIsBusy({
      agentRunning: true,
      replaying: true,
      turnsInFlight: 0,
      turnsAway: 0,
      carryingOn: false,
    }),
  ).toBe(false);
  // A run going here, a server turn, or a turn carried on still holds the queue.
  expect(
    composerIsBusy({
      agentRunning: true,
      replaying: false,
      turnsInFlight: 0,
      turnsAway: 0,
      carryingOn: false,
    }),
  ).toBe(true);
  for (const extra of [
    { turnsInFlight: 1, turnsAway: 0, carryingOn: false },
    { turnsInFlight: 0, turnsAway: 1, carryingOn: false },
    { turnsInFlight: 0, turnsAway: 0, carryingOn: true },
  ])
    expect(
      composerIsBusy({
        agentRunning: false,
        replaying: false,
        ...extra,
      }),
    ).toBe(true);
});

test("an assistant with no words is not an answer (#2782 review)", () => {
  const assistant = (content: unknown) =>
    [{ id: "a1", role: "assistant", content }] as never;
  // A content part list can be empty, or hold only empty parts: neither is words.
  expect(turnAnswered(assistant([]))).toBe(false);
  expect(turnAnswered(assistant([{ type: "text", text: "" }]))).toBe(false);
  expect(turnAnswered(assistant("Done."))).toBe(true);
  // A message with calls has not answered yet, even with words beside them.
  expect(
    turnAnswered([
      {
        id: "a1",
        role: "assistant",
        content: "Working.",
        toolCalls: [{ id: "c1", type: "function", function: {} }],
      },
    ] as never),
  ).toBe(false);
});

test("a stored delegated routine joins the streamed answer and stays readable", () => {
  const part = {
    type: "delegated_routine_created",
    routineId: "r1",
    title: "Report",
    leader: "Lead",
    member: "Member",
    instruction: "Report",
    cron: "0 9 * * *",
    timezone: "UTC",
    at: "2026-11-14T12:00:00.000Z",
  };
  const local = [{ id: "m1", role: "assistant" as const, content: "Done" }];
  const stored = [{ ...local[0], delegatedRoutines: [part] }];
  const read = readableTurns(stored);
  expect(read.unreadable).toBe(0);
  const merged = mergeStoredMessages(local, read.messages);
  expect(merged[0]).toEqual(stored[0]);
  expect(mergeStoredMessages(merged, read.messages)).toBe(merged);
});

/**
 * `toMessageContent` is the wire format every attachment message is built from — the contract
 * between the composer and everything downstream: the AG-UI schema, the server's
 * `resolveAttachmentParts`, the transcript projection. It is module-private in `channel-chat.tsx`
 * and exported there only for this test; see the comment above its definition for why a narrow
 * export was the honest call rather than standing up the whole `useAgent` runtime to reach it
 * through `say`/`deliver`.
 *
 * No DOM is registered here: `toMessageContent` is a pure function, and importing the module that
 * defines it does not touch `document`/`window` at import time (only rendering `ChannelChat` itself
 * would), so this file needs none of the `happy-dom` scaffolding a rendering test would.
 */

/** A minimal but complete SDK `Attachment`, overridable per test. */
function attachment(
  overrides: Partial<Attachment> & { id: string },
): Attachment {
  return {
    type: "image",
    source: { type: "url", value: "https://example.test/placeholder" },
    status: "ready",
    metadata: { attachmentId: overrides.id },
    ...overrides,
  };
}

describe("toMessageContent", () => {
  test("text only is sent as a plain string, not a wrapped array", () => {
    const content = toMessageContent("hello there", []);

    // `typeof` rather than `toEqual("hello there")`: the whole point is that this is a string and
    // not a one-element array that happens to stringify the same way in some assertions.
    expect(typeof content).toBe("string");
    expect(content).toBe("hello there");
  });

  test("text plus one image is [text, ref], in that order", () => {
    const image = attachment({
      id: "att_img_1",
      type: "image",
      metadata: { attachmentId: "att_img_1", filename: "photo.png" },
    });

    const content = toMessageContent("check this out", [image]);

    expect(Array.isArray(content)).toBe(true);
    const parts = content as unknown[];
    expect(parts).toHaveLength(2);
    expect(parts[0]).toEqual({ type: "text", text: "check this out" });
    expect(parts[1]).toEqual({
      type: "image",
      source: { type: "url", value: attachmentUrl("att_img_1") },
      metadata: { attachmentId: "att_img_1", filename: "photo.png" },
    });
  });

  test("one image with no text has no leading empty text part", () => {
    const image = attachment({
      id: "att_img_2",
      type: "image",
      metadata: { attachmentId: "att_img_2" },
    });

    const content = toMessageContent("", [image]);

    expect(Array.isArray(content)).toBe(true);
    const parts = content as unknown[];
    // Just the ref: an empty leading text part would be noise the model has to read past.
    expect(parts).toHaveLength(1);
    expect(parts[0]).toEqual({
      type: "image",
      source: { type: "url", value: attachmentUrl("att_img_2") },
      metadata: { attachmentId: "att_img_2" },
    });
  });

  test("a document attachment carries type: document", () => {
    const document = attachment({
      id: "att_doc_1",
      type: "document",
      metadata: { attachmentId: "att_doc_1", filename: "report.pdf" },
    });

    const content = toMessageContent("", [document]);

    const parts = content as { type: string }[];
    expect(parts).toHaveLength(1);
    expect(parts[0]?.type).toBe("document");
  });

  /*
   * WHAT IS WRITTEN HERE IS WHAT EVERY LATER RENDER READS, so a modality decided from the browser's
   * claim is wrong for ever rather than until the next reload.
   *
   * `attachment.type` is fixed before the upload and never reconciled with what the file turned out
   * to be. The server already refuses to trust it — `resolvePart` classifies on its own sniffed
   * `mimeType` — but that correction stays on the server and never comes back to the stored message.
   * A screenshot the browser mislabelled therefore drew a grey file card over the picture.
   */
  test("a mislabelled image is stored as an image, because the bytes say so", () => {
    const mislabelled = attachment({
      id: "att_mislabelled",
      // What the browser claimed.
      type: "document",
      // What the server sniffed, which is the only one of the two that saw the bytes.
      source: {
        type: "url",
        value: "https://example.test/placeholder",
        mimeType: "image/png",
      },
      metadata: { attachmentId: "att_mislabelled", filename: "screenshot" },
    });

    const content = toMessageContent("", [mislabelled]);

    const parts = content as { type: string }[];
    expect(parts[0]?.type).toBe("image");
  });

  /*
   * The other direction, which is what keeps the rule honest rather than merely image-favouring: a
   * corroborated text type overrides a browser claim of `image` just as readily.
   */
  test("a mislabelled document is stored as a document, for the same reason", () => {
    const mislabelled = attachment({
      id: "att_doc_sniffed",
      type: "image",
      source: {
        type: "url",
        value: "https://example.test/placeholder",
        mimeType: "text/csv",
      },
      metadata: { attachmentId: "att_doc_sniffed", filename: "rows" },
    });

    const content = toMessageContent("", [mislabelled]);

    const parts = content as { type: string }[];
    expect(parts[0]?.type).toBe("document");
  });

  /*
   * AND WHEN NOTHING CORROBORATED IT, THE CLAIM STANDS. A `data` source's `mimeType` is `file.type`
   * — the same claim, wearing the field name of an answer — so only a `url` source, which has been
   * past the server, is read. An attachment that somehow reaches here unuploaded is written exactly
   * as it always was.
   */
  test("with no corroborated type, the declared one is kept", () => {
    const unsniffed = attachment({
      id: "att_unsniffed",
      type: "document",
      source: { type: "url", value: "https://example.test/placeholder" },
      metadata: { attachmentId: "att_unsniffed" },
    });

    const content = toMessageContent("", [unsniffed]);

    const parts = content as { type: string }[];
    expect(parts[0]?.type).toBe("document");
  });

  test("the ref's id comes from metadata.attachmentId, not attachment.id", () => {
    const image = attachment({
      // The SDK's own client-side upload placeholder — must never reach the wire.
      id: "client-placeholder-xyz",
      type: "image",
      // The id this deployment actually stored the file under.
      metadata: { attachmentId: "server-stored-id-123" },
    });

    const content = toMessageContent("", [image]);

    const [ref] = content as { source: { value: string } }[];
    expect(ref?.source.value).toContain("server-stored-id-123");
    expect(ref?.source.value).not.toContain("client-placeholder-xyz");
  });

  test("the ref's url is built by attachmentUrl, matching /api/attachments/<id> exactly", () => {
    const image = attachment({
      id: "ignored-client-id",
      type: "image",
      metadata: { attachmentId: "att_url_check" },
    });

    const content = toMessageContent("", [image]);

    const [ref] = content as { source: { value: string } }[];
    expect(ref?.source.value).toBe(attachmentUrl("att_url_check"));
    expect(ref?.source.value).toBe("/api/attachments/att_url_check");
  });
});

/*
 * THE QUOTE LEAVES WITH THE MESSAGE, AND ONLY WITH IT (#474 review).
 *
 * The first version kept it in a ref reassigned from the composer's state on every render, so
 * clearing it inside `deliver` was undone by the next render and every message after a reply went
 * out answering the same one. And because `deliver` runs after the gates and a queued drain, a
 * message queued under one quote could leave with whatever the composer held by then.
 *
 * These two functions are the rule the fix follows: the quote is taken at submit, and what `deliver`
 * sends is what was taken — never state read later.
 */
describe("takeQuote", () => {
  test("a submission carries the quote that was showing, and clears it", () => {
    const quote = { messageId: "m1", text: "Queres que eu envie o resumo?" };
    const taken = takeQuote(quote);
    expect(taken.quoted).toBe(quote);
    // Always: a second send must not inherit the first one's quote.
    expect(taken.clear).toBe(true);
  });

  test("a submission with nothing showing carries nothing, and still clears", () => {
    const taken = takeQuote(undefined);
    expect(taken.quoted).toBeUndefined();
    expect(taken.clear).toBe(true);
  });

  test("what deliver sends is the captured quote, not whatever is on screen now", () => {
    const captured = takeQuote({ messageId: "a", text: "Pergunta A" }).quoted;
    // The composer moves on while the message waits in the queue.
    const onScreenNow = { messageId: "b", text: "Pergunta B" };
    expect(quoteOf(captured)).toBe("Pergunta A");
    expect(quoteOf(captured)).not.toBe(onScreenNow.text);
    // And the message that answers nothing says nothing.
    expect(quoteOf(takeQuote(undefined).quoted)).toBeUndefined();
  });

  test("the quoted text reaches the content the Bot reads, and never the bubble's words", () => {
    const { quoted } = takeQuote({ messageId: "m1", text: "Pergunta A" });
    const content = withQuote("E o de abril?", quoteOf(quoted));
    expect(content).toContain('In reply to: "Pergunta A"');
    expect(withoutQuote(content)).toBe("E o de abril?");
  });
});

test("an answer that is only a component is still an answer (#2782 review)", () => {
  const component = [{ type: "a2ui", id: "card-1", data: { title: "Plan" } }];
  expect(
    turnAnswered([
      { id: "a1", role: "assistant", content: component },
    ] as never),
  ).toBe(true);
});
