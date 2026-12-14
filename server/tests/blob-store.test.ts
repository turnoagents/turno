import { describe, expect, test } from "bun:test";
import {
  MAX_IMAGE_BYTES,
  MAX_OBJECT_BYTES,
  MAX_PDF_BYTES,
  maxBytesFor,
} from "@openbot/shared/attachments";
import type { S3Client } from "bun";
import { MemoryBlobStore, S3BlobStore } from "../src/files/blob-store";
import {
  attachmentObjectKey,
  deleteAttachmentObject,
  openAttachmentBody,
  putAttachmentObject,
  readAttachmentBytes,
} from "../src/files/attachment-storage";

const BYTES = new Uint8Array([0x00, 0x01, 0x02, 0xff, 0xfe, 0x0d, 0x0a]);

describe("BlobStore", () => {
  test("put, get, head and delete round-trip through the memory driver", async () => {
    const store = new MemoryBlobStore();
    await store.put("attachments/a", BYTES, "image/png");
    expect(await store.head("attachments/a")).toEqual({ size: BYTES.length });
    const object = await store.get("attachments/a");
    expect(object).not.toBeNull();
    expect(Buffer.from(await readAll(object!.stream))).toEqual(
      Buffer.from(BYTES),
    );
    await store.delete("attachments/a");
    expect(await store.get("attachments/a")).toBeNull();
    expect(await store.head("attachments/a")).toBeNull();
  });

  test("the S3 driver prefixes the key and sends the bytes unchanged", async () => {
    const sent: Array<{ path: string; bytes: Uint8Array; type?: string }> = [];
    const fake = {
      async write(
        path: string,
        bytes: Uint8Array,
        options?: { type?: string },
      ) {
        sent.push({
          path,
          bytes,
          ...(options?.type ? { type: options.type } : {}),
        });
        return bytes.byteLength;
      },
      async delete(path: string) {
        const index = sent.findIndex((entry) => entry.path === path);
        if (index >= 0) sent.splice(index, 1);
      },
      file(path: string) {
        return {
          async exists() {
            return sent.some((entry) => entry.path === path);
          },
          async stat() {
            return { size: BYTES.length };
          },
          stream() {
            return new Blob([BYTES]).stream();
          },
          async delete() {
            const index = sent.findIndex((entry) => entry.path === path);
            if (index >= 0) sent.splice(index, 1);
          },
        };
      },
    } as unknown as S3Client;
    const store = new S3BlobStore(
      {
        driver: "s3",
        bucket: "bucket",
        region: "us-east-1",
        forcePathStyle: true,
        prefix: "openbot/",
      },
      fake,
    );

    await store.put("attachments/id", BYTES, "application/octet-stream");
    expect(sent[0]).toMatchObject({
      path: "openbot/attachments/id",
      bytes: BYTES,
      type: "application/octet-stream",
    });

    expect(await store.head("attachments/id")).toEqual({
      size: BYTES.length,
    });
    const object = await store.get("attachments/id");
    expect(Buffer.from(await readAll(object!.stream))).toEqual(
      Buffer.from(BYTES),
    );
    await store.delete("attachments/id");
    expect(sent).toHaveLength(0);
  });

  test("a bucket failure is an error, not an empty file", async () => {
    const store = new MemoryBlobStore();
    store.failOn = "get";
    await expect(store.get("attachments/a")).rejects.toThrow(
      "object store is unavailable",
    );
  });
});

describe("attachment storage helper", () => {
  test("moves a row's bytes through the object driver without changing them", async () => {
    const store = new MemoryBlobStore();
    const placed = await putAttachmentObject(
      store,
      "11111111-1111-4111-8111-111111111111",
      BYTES,
      "image/png",
    );
    expect(placed).toEqual({
      storage: "s3",
      storageKey: attachmentObjectKey("11111111-1111-4111-8111-111111111111"),
    });

    const row = {
      storage: "s3" as const,
      storageKey: placed.storageKey,
      bytes: null,
      sizeBytes: BYTES.length,
    };
    expect(Buffer.from((await readAttachmentBytes(store, row)) ?? [])).toEqual(
      Buffer.from(BYTES),
    );
    const body = await openAttachmentBody(store, row);
    expect(body).not.toBeNull();
    expect(
      Buffer.from(await readAll(body as ReadableStream<Uint8Array>)),
    ).toEqual(Buffer.from(BYTES));

    await deleteAttachmentObject(store, placed.storageKey);
    expect(await readAttachmentBytes(store, row)).toBeNull();
  });

  test("a postgres row keeps reading from its bytea column", async () => {
    const store = new MemoryBlobStore();
    const bytes = await readAttachmentBytes(store, {
      storage: "postgres",
      storageKey: null,
      bytes: Buffer.from(BYTES),
      sizeBytes: BYTES.length,
    });
    expect(bytes).toEqual(Buffer.from(BYTES));
  });
});

describe("the 100 MB ceiling", () => {
  test("applies to every accepted kind only when an object store is configured", () => {
    expect(MAX_OBJECT_BYTES).toBe(100 * 1024 * 1024);
    for (const kind of ["image", "pdf", "text", "document"] as const) {
      expect(maxBytesFor(kind, { objectStore: true })).toBe(MAX_OBJECT_BYTES);
      expect(100 * 1024 * 1024 > MAX_OBJECT_BYTES).toBe(false);
      expect(100 * 1024 * 1024 + 1 > MAX_OBJECT_BYTES).toBe(true);
    }
    expect(maxBytesFor("image")).toBe(MAX_IMAGE_BYTES);
    expect(maxBytesFor("pdf")).toBe(MAX_PDF_BYTES);
    expect(maxBytesFor("unsupported", { objectStore: true })).toBeNull();
  });
});

async function readAll(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  return Buffer.concat(chunks, total);
}
