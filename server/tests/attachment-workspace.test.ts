import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import type { StoredAttachment } from "../src/channels/attachment-parts";
import { inlineAttachments } from "../src/copilot";

/**
 * #546: the person's attachment is also a file in the Bot's workspace.
 *
 * The text extraction is what the model reads; the original bytes and the path are what let the Bot
 * open a CSV or a binary with its own tools. The save is for the message being asked about only —
 * history is replayed on every turn and must not rewrite the same file on each one.
 */
const attachmentPart = (id: string) => ({
  type: "document",
  source: { type: "url", value: `/api/attachments/${id}` },
  metadata: { attachmentId: id, filename: `${id}.csv` },
});

function userMessage(id: string, attachmentId: string): Message {
  return {
    id,
    role: "user",
    content: [attachmentPart(attachmentId), { type: "text", text: "read it" }],
  } as unknown as Message;
}

describe("saving the asked message's attachments to the workspace", () => {
  test("writes the asked file and tells the model the path", async () => {
    const stored: Record<string, StoredAttachment> = {
      old: {
        mimeType: "text/csv",
        name: "old.csv",
        bytes: Buffer.from("old\n"),
      },
      new: {
        mimeType: "text/csv",
        name: "qa.csv",
        bytes: Buffer.from("a,b\n1,2\n"),
      },
    };
    const saved: Array<{ id: string; name: string; bytes: string }> = [];
    const threads: string[] = [];
    const messages = [
      userMessage("u-old", "old"),
      { id: "a1", role: "assistant", content: "ok" } as Message,
      userMessage("u-new", "new"),
    ];

    const result = await inlineAttachments(
      messages,
      async (id, threadId) => {
        threads.push(threadId);
        return stored[id] ?? null;
      },
      "thread-1",
      undefined,
      async (file) => {
        saved.push({
          id: file.id,
          name: file.name,
          bytes: file.bytes.toString(),
        });
        return `attachments/${file.id}/${file.name}`;
      },
    );

    // The asked message is the last user turn; only its file is written.
    expect(saved).toEqual([{ id: "new", name: "qa.csv", bytes: "a,b\n1,2\n" }]);
    expect(new Set(threads)).toEqual(new Set(["thread-1"]));
    const content = result[2]?.content;
    expect(JSON.stringify(content)).toContain("Attached file");
    expect(JSON.stringify(content)).toContain("attachments/new/qa.csv");
    // The older message is still inlined for the model, but no path note is added for it.
    expect(JSON.stringify(result[0]?.content)).not.toContain(
      "also saved in your workspace",
    );
  });

  test("says so when the file could not be written", async () => {
    const result = await inlineAttachments(
      [userMessage("u-new", "new")],
      async () => ({
        mimeType: "text/csv",
        name: "qa.csv",
        bytes: Buffer.from("a,b\n"),
      }),
      "thread-1",
      undefined,
      async () => {
        throw new Error("computer is starting");
      },
    );
    expect(JSON.stringify(result[0]?.content)).toContain(
      "could not be saved in your workspace",
    );
  });
});
