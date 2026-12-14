import { afterAll, describe, expect, test } from "bun:test";
import { S3BlobStore } from "../src/files/blob-store";

const objects = new Map<string, Uint8Array>();
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    const key = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    if (request.method === "PUT") {
      objects.set(key, new Uint8Array(await request.arrayBuffer()));
      return new Response(null, { status: 200, headers: { etag: '"test"' } });
    }
    if (request.method === "HEAD") {
      const bytes = objects.get(key);
      if (!bytes) return new Response(null, { status: 404 });
      return new Response(null, {
        status: 200,
        headers: {
          "content-length": String(bytes.byteLength),
          etag: '"test"',
          "last-modified": new Date().toUTCString(),
        },
      });
    }
    if (request.method === "GET") {
      const bytes = objects.get(key);
      if (!bytes) return new Response("not found", { status: 404 });
      return new Response(bytes, {
        status: 200,
        headers: { "content-length": String(bytes.byteLength) },
      });
    }
    if (request.method === "DELETE") {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    return new Response("method not allowed", { status: 405 });
  },
});

afterAll(() => {
  server.stop(true);
});

describe("Bun's native S3 client through the driver", () => {
  test("put, head, get and delete reach a real HTTP endpoint", async () => {
    const store = new S3BlobStore({
      driver: "s3",
      bucket: "bucket",
      region: "us-east-1",
      endpoint: `http://127.0.0.1:${server.port}`,
      forcePathStyle: true,
      prefix: "openbot/",
      accessKeyId: "test",
      secretAccessKey: "test",
    });
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    await store.put("attachments/native", bytes, "image/png");
    expect(objects.has("bucket/openbot/attachments/native")).toBe(true);
    expect(await store.head("attachments/native")).toEqual({ size: 5 });

    const object = await store.get("attachments/native");
    expect(object).not.toBeNull();
    expect(object?.size).toBe(5);
    const read = await new Response(object?.stream).arrayBuffer();
    expect(new Uint8Array(read)).toEqual(bytes);

    await store.delete("attachments/native");
    expect(await store.get("attachments/native")).toBeNull();
  });
});
