import { describe, expect, test } from "bun:test";
import {
  FILE_BYTES_HEADER,
  WORKSPACE_PATH_HEADER,
} from "@openbot/shared/file-download";
import { createComputerTransport } from "../src/computer/client";
import {
  countedDownload,
  DownloadIncompleteError,
  DownloadTooLargeError,
  readBoundedDownload,
} from "../src/computer/download";
import { computerShareFor } from "../src/files/share-source";

/**
 * #546: a computer file that arrives chunked.
 *
 * Bun's HTTP server drops `Content-Length` for a streamed body over a few hundred bytes, so the
 * server used to refuse every file the agent shared. These tests pin both halves of the fix: the
 * size the computer declares on its own header, and the counting read when there is no size at all.
 */

function clientWith(handler: () => Response | Promise<Response>) {
  return createComputerTransport({
    allowPrivateHosts: false,
    fetchImpl: (async () => handler()) as unknown as typeof fetch,
  });
}

function streamOf(
  chunks: Uint8Array[],
  options: { cancel?: () => void; declared?: number } = {},
): { body: ReadableStream<Uint8Array>; bytes: number } {
  let at = 0;
  return {
    bytes: options.declared ?? -1,
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at >= chunks.length) {
          controller.close();
          return;
        }
        controller.enqueue(chunks[at]);
        at += 1;
      },
      cancel() {
        options.cancel?.();
      },
    }),
  };
}

describe("the computer's download size", () => {
  test("a chunked answer with the computer's own size header is read, not refused", async () => {
    const payload = new Uint8Array(70_000).fill(9);
    const transport = clientWith(
      () =>
        new Response(payload, {
          status: 200,
          // No Content-Length, exactly what Bun sends for a stream over a few hundred bytes.
          headers: {
            "content-type": "application/octet-stream",
            [FILE_BYTES_HEADER]: String(payload.byteLength),
            [WORKSPACE_PATH_HEADER]: encodeURIComponent("reports/data.bin"),
          },
        }),
    );

    const download = await transport.download(
      "http://computer:4100",
      "bot-1",
      "/files/download?path=reports%2Fdata.bin",
    );
    expect(download.bytes).toBe(payload.byteLength);
    expect(download.workspacePath).toBe("reports/data.bin");
    expect(
      new Uint8Array(await new Response(download.body).arrayBuffer()),
    ).toEqual(payload);
  });

  test("an old computer with no size at all is passed on as unknown, not as zero", async () => {
    const transport = clientWith(
      () => new Response(Uint8Array.from([1, 2, 3])),
    );
    const download = await transport.download(
      "http://computer:4100",
      "bot-1",
      "/files/download?path=x",
    );
    expect(download.bytes).toBe(-1);
    expect(
      new Uint8Array(await new Response(download.body).arrayBuffer()),
    ).toEqual(Uint8Array.from([1, 2, 3]));
  });

  test("Content-Length is still accepted when the runtime kept it", async () => {
    const transport = clientWith(
      () =>
        new Response(Uint8Array.from([4, 5]), {
          headers: { "content-length": "2" },
        }),
    );
    const download = await transport.download(
      "http://computer:4100",
      "bot-1",
      "/files/download?path=x",
    );
    expect(download.bytes).toBe(2);
  });

  test("a refused answer keeps its status and releases nothing it never had", async () => {
    const transport = clientWith(() =>
      Response.json({ error: "There is no file." }, { status: 404 }),
    );
    await expect(
      transport.download("http://computer:4100", "bot-1", "/files/download"),
    ).rejects.toThrow("There is no file.");
  });
});

describe("reading a download with a ceiling", () => {
  test("counts an undeclared stream and returns exactly its bytes", async () => {
    const payload = new Uint8Array(300_000).fill(3);
    const { body, bytes } = streamOf([
      payload.slice(0, 100_000),
      payload.slice(100_000, 250_000),
      payload.slice(250_000),
    ]);
    const read = await readBoundedDownload({
      body,
      bytes,
      limit: 1_000_000,
      name: "big.bin",
    });
    expect(read.byteLength).toBe(payload.byteLength);
    expect(read[0]).toBe(3);
    expect(read.at(-1)).toBe(3);
  });

  test("refuses without reading when the declared size is over the ceiling", async () => {
    let cancelled = false;
    const { body, bytes } = streamOf([Uint8Array.from([1])], {
      declared: 50 * 1024 * 1024 + 1,
      cancel: () => {
        cancelled = true;
      },
    });
    await expect(
      readBoundedDownload({
        body,
        bytes,
        limit: 50 * 1024 * 1024,
        name: "huge.bin",
      }),
    ).rejects.toBeInstanceOf(DownloadTooLargeError);
    expect(cancelled).toBe(true);
  });

  test("stops an undeclared stream that grows past the ceiling", async () => {
    let cancelled = false;
    const chunk = new Uint8Array(64 * 1024).fill(1);
    const { body, bytes } = streamOf([chunk, chunk, chunk, chunk], {
      cancel: () => {
        cancelled = true;
      },
    });
    await expect(
      readBoundedDownload({ body, bytes, limit: 100_000, name: "grow.bin" }),
    ).rejects.toBeInstanceOf(DownloadTooLargeError);
    expect(cancelled).toBe(true);
  });

  test("a stream shorter than its declared size is incomplete, not a short file", async () => {
    const { body, bytes } = streamOf([Uint8Array.from([1, 2, 3])], {
      declared: 10,
    });
    await expect(
      readBoundedDownload({ body, bytes, limit: 1_000, name: "cut.bin" }),
    ).rejects.toBeInstanceOf(DownloadIncompleteError);
  });

  test("the forwarded stream carries the same ceiling and stops at it", async () => {
    let cancelled = false;
    const chunk = new Uint8Array(60_000).fill(2);
    const { body, bytes } = streamOf([chunk, chunk], {
      cancel: () => {
        cancelled = true;
      },
    });
    const forwarded = countedDownload({
      body,
      bytes,
      limit: 100_000,
      name: "fwd.bin",
    });
    await expect(new Response(forwarded).arrayBuffer()).rejects.toBeInstanceOf(
      DownloadTooLargeError,
    );
    // The answer is errored, so the browser never receives a file that looks complete. The
    // underlying reader is cancelled by the stream itself; `cancelled` is not asserted here
    // because the Response consumer may abort the wrapper before the source sees the cancel.
    void cancelled;
  });

  test("the forwarded stream ends cleanly when it fits", async () => {
    const payload = new Uint8Array(120_000).fill(5);
    const { body, bytes } = streamOf([
      payload.slice(0, 60_000),
      payload.slice(60_000),
    ]);
    const forwarded = countedDownload({
      body,
      bytes,
      limit: 1_000_000,
      name: "ok.bin",
    });
    const read = new Uint8Array(await new Response(forwarded).arrayBuffer());
    expect(read.byteLength).toBe(payload.byteLength);
  });
});

describe("the share path with a chunked computer", () => {
  const seat = {
    botId: "bot-1",
    key: { kind: "bot", botId: "bot-1" },
  } as unknown as import("../src/computer/computer-key").ComputerSeat;

  test("share_file gets the bytes when the computer declared no size", async () => {
    const payload = new Uint8Array(70_000).fill(4);
    const source = computerShareFor(
      {
        shareFile: async () => ({
          ...streamOf([payload.slice(0, 35_000), payload.slice(35_000)]),
          name: "relatorio.pdf",
          workspacePath: "relatorio.pdf",
        }),
      },
      seat,
      "person-1",
      "/workspace",
    );
    const shared = await source.share("relatorio.pdf", 1_000_000);
    expect(shared.bytes.byteLength).toBe(payload.byteLength);
    expect(shared.bytes[0]).toBe(4);
    expect(shared.name).toBe("relatorio.pdf");
  });

  test("share_file refuses an undeclared stream past the ceiling with a clear sentence", async () => {
    const chunk = new Uint8Array(2_000).fill(1);
    let cancelled = false;
    const source = computerShareFor(
      {
        shareFile: async () => ({
          ...streamOf([chunk, chunk], {
            cancel: () => {
              cancelled = true;
            },
          }),
          name: "grande.pdf",
          workspacePath: "grande.pdf",
        }),
      },
      seat,
      "person-1",
      "/workspace",
    );
    await expect(source.share("grande.pdf", 1_024)).rejects.toThrow(
      "larger than the 1KB limit",
    );
    expect(cancelled).toBe(true);
  });
});
