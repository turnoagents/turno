import { expect, test } from "bun:test";
import { readAttachmentTool } from "../src/channels/read-attachment-tool";

const file = (text: string) => ({
  name: "survey-export.txt",
  mimeType: "text/plain",
  bytes: Buffer.from(text, "utf8"),
});

const tool = (loaded = file("abc")) =>
  readAttachmentTool({
    threadId: "thread-1",
    load: async (id, threadId) =>
      id === "file-1" && threadId === "thread-1" ? loaded : null,
  });

test("reads an attached text file page by page and says where the next starts", async () => {
  const text = "x".repeat(60_000);
  const first = JSON.parse(
    await tool(file(text)).execute({ attachment_id: "file-1" }),
  );
  expect(first).toMatchObject({
    attachment_id: "file-1",
    name: "survey-export.txt",
    offset: 0,
    next_offset: 50_000,
    total_length: 60_000,
  });
  expect(first.text).toHaveLength(50_000);

  const second = JSON.parse(
    await tool(file(text)).execute({
      attachment_id: "file-1",
      offset: first.next_offset,
    }),
  );
  expect(second.offset).toBe(50_000);
  expect(second.next_offset).toBeNull();
  expect(second.text).toHaveLength(10_000);
});

test("refuses an id from another conversation or an unknown id", async () => {
  expect(await tool().execute({ attachment_id: "other" })).toStartWith(
    "Refused.",
  );
  const otherThread = readAttachmentTool({
    threadId: "thread-2",
    load: async (id, threadId) =>
      id === "file-1" && threadId === "thread-1" ? file("abc") : null,
  });
  expect(await otherThread.execute({ attachment_id: "file-1" })).toStartWith(
    "Refused.",
  );
});

test("refuses a file it cannot read as text", async () => {
  expect(
    await tool({
      name: "photo.png",
      mimeType: "image/png",
      bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    }).execute({ attachment_id: "file-1" }),
  ).toStartWith("Refused.");
});
