import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import type { DeliveredFilePart } from "@openbot/shared/delivered-file";
import { toVisibleChatItems } from "@/components/channels/chat-messages";

/**
 * A file a Bot delivered reaches the transcript as its own row, and nothing else does.
 *
 * The part is `{ type: "file", fileId, name, size, mimeType, kind }` — the contract in
 * `shared/delivered-file.ts`. It arrives on the assistant message, above its words, and a part that
 * does not hold together is dropped rather than drawn as a card whose buttons would point nowhere.
 */

const filePart = (over: Record<string, unknown> = {}) => ({
  type: "file",
  fileId: "file-1",
  name: "relatorio.pdf",
  size: 2048,
  mimeType: "application/pdf",
  kind: "pdf",
  ...over,
});

const assistant = (content: unknown): Message =>
  ({
    id: "m1",
    role: "assistant",
    content,
  }) as unknown as Message;

test("a delivered file is one row above the agent's words", () => {
  const items = toVisibleChatItems([
    assistant([
      { type: "text", text: "Pronto, segue o relatório." },
      filePart(),
    ]),
  ]);
  expect(items.map((item) => item.kind)).toEqual(["delivered", "text"]);
  const delivered = items[0];
  if (delivered?.kind !== "delivered")
    throw new Error("esperava a linha de arquivo");
  expect(delivered.id).toBe("m1:delivered");
  expect(delivered.files.map((file) => [file.fileId, file.kind])).toEqual([
    ["file-1", "pdf"],
  ]);
});

test("two files on one turn are one row with both, in order", () => {
  const items = toVisibleChatItems([
    assistant([
      filePart(),
      filePart({ fileId: "file-2", name: "dados.xlsx", kind: "spreadsheet" }),
    ]),
  ]);
  const delivered = items[0];
  if (delivered?.kind !== "delivered")
    throw new Error("esperava a linha de arquivo");
  expect(delivered.files.map((file) => file.name)).toEqual([
    "relatorio.pdf",
    "dados.xlsx",
  ]);
});

test("a part that does not hold together is dropped, not drawn", () => {
  const cases: Record<string, unknown>[] = [
    filePart({ fileId: "" }),
    filePart({ fileId: 42 }),
    filePart({ name: "" }),
    filePart({ size: -1 }),
    filePart({ size: Number.NaN }),
    filePart({ size: "2048" }),
    filePart({ kind: "executable" }),
    filePart({ kind: undefined }),
  ];
  for (const broken of cases) {
    const items = toVisibleChatItems([assistant([broken])]);
    expect(items).toEqual([]);
  }
});

test("an empty file is a real file, not a malformed part", () => {
  const items = toVisibleChatItems([assistant([filePart({ size: 0 })])]);
  expect(items.map((item) => item.kind)).toEqual(["delivered"]);
});

test("a user's own attachment is not read as a delivered file", () => {
  const items = toVisibleChatItems([
    {
      id: "u1",
      role: "user",
      content: [
        {
          type: "document",
          source: { type: "url", value: "/api/attachments/abc" },
        },
      ],
    } as unknown as Message,
  ]);
  expect(items.map((item) => item.kind)).toEqual(["attachments"]);
});

/*
 * THE JOIN, ACROSS THE TWO HALVES (`F1c`): the part the server writes is the part this projection
 * draws. Each side has its own tests and both can be right about a shape the other does not send,
 * which is how the card stayed dark with a stored file and a rendered contract.
 */
test("the part the server writes is the one this transcript reads", () => {
  // Exactly what `toDeliveredFilePart` puts on the journaled message.
  const written: DeliveredFilePart = {
    type: "file",
    fileId: "f1c-1",
    name: "relatorio final.pdf",
    size: 14,
    mimeType: "application/pdf",
    kind: "pdf",
  };
  const items = toVisibleChatItems([
    assistant([{ type: "text", text: "Segue." }, written]),
  ]);
  expect(items.map((item) => item.kind)).toEqual(["delivered", "text"]);
  const delivered = items[0];
  if (delivered?.kind !== "delivered") throw new Error("esperava a linha");
  expect(delivered.files).toEqual([written]);
});
