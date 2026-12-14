/**
 * Reading a file the computer is streaming, with a ceiling that is enforced as it arrives (#546).
 *
 * WHY THIS EXISTS. The computer sets `Content-Length` from `fstat`, but Bun's HTTP server drops that
 * header when the body is a stream of more than a few hundred bytes and answers
 * `Transfer-Encoding: chunked` instead. Before this, the server treated the missing length as an
 * unreadable file and every `share_file` failed. The declared length is still used when it is there
 * (either header), and when it is not the bytes are counted here: the read stops at the ceiling and
 * the body is cancelled, so a 100 MB file is never held whole and a lying length cannot smuggle more
 * through.
 *
 * A TRUNCATED ANSWER IS A FAILURE, NOT A SHORTER FILE. When the computer declared a size and the
 * stream ends before it, the caller gets an error rather than a file the person would open and find
 * cut in half.
 */

/** The computer's own download ceiling (`DEFAULT_WORKSPACE_LIMITS.downloadBytes`). */
export const MAX_COMPUTER_DOWNLOAD_BYTES = 100 * 1024 * 1024;

export class DownloadTooLargeError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "DownloadTooLargeError";
  }
}

export class DownloadIncompleteError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "DownloadIncompleteError";
  }
}

export function tooLarge(name: string, limit: number): DownloadTooLargeError {
  const shown =
    limit >= 1024 * 1024
      ? `${Math.round(limit / (1024 * 1024))}MB`
      : `${Math.max(1, Math.round(limit / 1024))}KB`;
  return new DownloadTooLargeError(
    `'${name}' is larger than the ${shown} limit for a file.`,
  );
}

function join(chunks: Uint8Array[], total: number): Uint8Array {
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/**
 * The whole file as bytes, refusing to hold more than `limit`.
 *
 * `bytes` is the size the computer declared, or -1 when it declared none. A declared size over the
 * ceiling is refused before a byte is read; an undeclared one is discovered while reading.
 */
export async function readBoundedDownload(input: {
  body: ReadableStream<Uint8Array>;
  bytes: number;
  limit: number;
  name: string;
}): Promise<Uint8Array> {
  const { body, limit, name } = input;
  if (Number.isSafeInteger(input.bytes) && input.bytes > limit) {
    await body.cancel().catch(() => undefined);
    throw tooLarge(name, limit);
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > limit) throw tooLarge(name, limit);
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (
    Number.isSafeInteger(input.bytes) &&
    input.bytes >= 0 &&
    total !== input.bytes
  )
    throw new DownloadIncompleteError(
      `'${name}' came back incomplete (${total} of ${input.bytes} bytes).`,
    );
  return join(chunks, total);
}

/**
 * The same body, for a caller that forwards it (a person downloading from the chat).
 *
 * Nothing is buffered: each chunk travels as it arrives, the total is counted against the ceiling,
 * and the stream errors past it so the answer is cut rather than silently truncated. A stream that
 * ends before its declared size errors for the same reason as above.
 */
export function countedDownload(input: {
  body: ReadableStream<Uint8Array>;
  bytes: number;
  limit: number;
  name: string;
}): ReadableStream<Uint8Array> {
  const { body, limit, name } = input;
  if (Number.isSafeInteger(input.bytes) && input.bytes > limit) {
    void body.cancel().catch(() => undefined);
    throw tooLarge(name, limit);
  }
  const reader = body.getReader();
  let total = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        if (
          Number.isSafeInteger(input.bytes) &&
          input.bytes >= 0 &&
          total !== input.bytes
        ) {
          controller.error(
            new DownloadIncompleteError(
              `'${name}' came back incomplete (${total} of ${input.bytes} bytes).`,
            ),
          );
          return;
        }
        controller.close();
        return;
      }
      if (!value || value.byteLength === 0) return;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        controller.error(tooLarge(name, limit));
        return;
      }
      controller.enqueue(value);
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}
