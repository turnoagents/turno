/**
 * `fetch`, over the channel.
 *
 * Every request the page makes to the Mac goes through here: the same `Request`/`Response` shapes,
 * the same streaming body, the same `AbortSignal` — the difference is underneath, in a stream of the
 * mux instead of a socket. Keeping the real `Response` matters: the app reads `response.ok`,
 * `response.clone()` and `response.body` in dozens of places, and a home-grown answer object would
 * have to be argued with at every one of them.
 *
 * Three rules, and each has a test:
 *
 * - an absolute URL is refused rather than fetched. A path that escaped would leave the Mac behind
 *   and reach the network from the phone, which is the one thing the remote mode exists to avoid.
 * - nothing is buffered whole. A 10 MB attachment is pulled through a `ReadableStream`, and the
 *   mux's credit is what applies the brakes.
 * - a cancelled request resets its stream, so the Mac stops working on an answer nobody is waiting
 *   for. That is the same promise "Parar" makes on the computer.
 */
import type { Mux, RemoteStream } from "./mux";
import { decodeJson, encodeJson, LIMITS, type OpenFrame } from "./protocol";

/** The signature every call site already uses; `typeof fetch` carries Bun-only members. */
export type MacFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export type MacFetchOptions = {
  /** The mux, once the channel is up. `undefined` while it is not. */
  mux: () => Mux | undefined;
  /**
   * The device credential, from `auth-ok`.
   *
   * Kept for re-authenticating a new channel, and deliberately **not** put on requests: the bridge
   * discards every identity header the page sends and writes the identity it proved at `auth-ok`
   * (Vértice, 27/11). A header here would be dropped, and pretending otherwise would suggest a
   * boundary that is not the one holding.
   */
  credential: () => string | undefined;
  /** The origin the page is served from: absolute URLs on it are turned into paths, others refused. */
  origin?: string;
};

/** A URL that is not a path on the Mac: the caller gets a refusal, not a network request. */
export class RemoteUrlError extends Error {
  constructor(url: string) {
    super(`The remote connection only reaches the computer, not ${url}.`);
    this.name = "RemoteUrlError";
  }
}

/** A request body larger than the remote channel contract permits (`LIMITS.BODY`). */
class RemoteBodyTooLargeError extends Error {
  constructor() {
    super("The file is too large to send over the remote connection.");
    this.name = "RemoteBodyTooLargeError";
  }
}

/** The path and headers of a request, or the refusal that stops it. */
export function toRemoteRequest(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  origin: string,
): {
  path: string;
  host: string;
  method: string;
  headers: Record<string, string>;
  body?: BodyInit | null;
} {
  const raw =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  const url = new URL(raw, origin);
  if (url.origin !== origin) throw new RemoteUrlError(url.href);
  const headers: Record<string, string> = {};
  const source =
    init?.headers ??
    (typeof input === "object" && "headers" in input
      ? input.headers
      : undefined);
  new Headers(source).forEach((value, key) => {
    headers[key] = value;
  });
  // The Mac sets its own transport headers; a page that sent them would be describing a socket it
  // does not own.
  delete headers.host;
  delete headers["content-length"];
  delete headers.connection;
  delete headers["transfer-encoding"];
  const method =
    init?.method ??
    (typeof input === "object" && "method" in input ? input.method : "GET") ??
    "GET";
  return {
    path: `${url.pathname}${url.search}`,
    host: url.host,
    method: method.toUpperCase(),
    headers,
    body: init?.body ?? null,
  };
}

/** The `fetch` a remote page uses. Same signature, same promises. */
export function createMacFetch(options: MacFetchOptions): MacFetch {
  // A page always has an origin; a test environment may not. The fallback is a placeholder that
  // makes relative paths resolve and keeps the refusal for anything else.
  const origin =
    options.origin || globalThis.location?.origin || "http://localhost";
  return async (input, init) => {
    const mux = options.mux();
    if (!mux || mux.closed)
      throw new TypeError("The computer is not connected.");
    const request = toRemoteRequest(input, init, origin);
    const signal = init?.signal ?? undefined;
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

    const body = prepareRequestBody(request.body, request.headers);
    const opened = Promise.withResolvers<Response>();
    // Handlers can only run once a frame arrives, which is after `mux.open` has returned; the
    // variable is assigned right below and read through this guard so neither side needs a `!`.
    let openedStream: RemoteStream | undefined;
    const active = () => openedStream;
    openedStream = mux.open(
      {
        method: request.method,
        path: request.path,
        host: request.host,
        headers: request.headers,
      } satisfies OpenFrame,
      {
        onOpen: (frame) => {
          const status = frame.status ?? 502;
          const responseHeaders = new Headers(frame.headers ?? {});
          // A status with no body (204, 304) must not get a stream that never closes: HEAD and 204
          // answers end immediately by definition.
          const bodyless =
            request.method === "HEAD" ||
            status === 204 ||
            status === 304 ||
            status === 101;
          if (bodyless) {
            opened.resolve(
              new Response(null, { status, headers: responseHeaders }),
            );
            return;
          }
          const answer = new ReadableStream<Uint8Array>({
            start(controller) {
              const remote = active();
              if (!remote) {
                controller.close();
                return;
              }
              remote.handlers.onData = (bytes) => {
                controller.enqueue(bytes);
              };
              remote.handlers.onEnd = () => {
                try {
                  controller.close();
                } catch {
                  // Already closed by a reset: the response is done either way.
                }
              };
              remote.handlers.onReset = (payload) => {
                const code = readResetCode(payload);
                controller.error(
                  new DOMException(
                    code === "cancelled"
                      ? "Aborted"
                      : "The computer stopped the answer.",
                    code === "cancelled" ? "AbortError" : "NetworkError",
                  ),
                );
              };
            },
            cancel() {
              active()?.reset("cancelled");
            },
          });
          opened.resolve(
            new Response(answer, { status, headers: responseHeaders }),
          );
        },
        onReset: (payload) => {
          const code = readResetCode(payload);
          opened.reject(
            new DOMException(
              code === "cancelled"
                ? "Aborted"
                : "The computer stopped the answer.",
              code === "cancelled" ? "AbortError" : "NetworkError",
            ),
          );
        },
        onEnd: () => {
          // A HEAD or 204 answer with no OPEN would be a broken Mac; opening with an empty body
          // still resolves, so the caller reads the status rather than hanging.
          opened.resolve(new Response(null, { status: 200 }));
        },
      },
    );

    const abort = () => {
      active()?.reset("cancelled");
      opened.reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", abort, { once: true });

    // The body goes after the OPEN, and the writer is not awaited here: `fetch` resolves when the
    // answer's headers arrive, which is exactly what the browser does for a streaming upload. If
    // the upload fails locally (for instance because the body exceeds `LIMITS.BODY`), reset the
    // stream and reject `opened` so the caller never hangs waiting for a response.
    if (body)
      void pumpBody(openedStream, body).catch((error) => {
        active()?.reset("error");
        opened.reject(error);
      });
    else openedStream.end();

    try {
      return await opened.promise;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  };
}

/**
 * Prepares the request body as a stream and updates headers when multipart encoding generates a
 * boundary. Rejects bodies whose known size already exceeds `LIMITS.BODY` before opening a stream.
 */
function prepareRequestBody(
  body: BodyInit | null | undefined,
  headers: Record<string, string>,
): ReadableStream<Uint8Array> | undefined {
  if (body === null || body === undefined) return undefined;
  if (body instanceof FormData) {
    let knownBytes = 0;
    for (const [, value] of body.entries()) {
      knownBytes +=
        typeof value === "string"
          ? new TextEncoder().encode(value).byteLength
          : (value as Blob).size;
      if (knownBytes > LIMITS.BODY) throw new RemoteBodyTooLargeError();
    }
    // Let the runtime's own multipart encoder generate the boundary and stream the bytes without
    // buffering the whole upload in memory. Any caller-supplied Content-Type is replaced so it
    // cannot override the generated boundary.
    const encoded = new Response(body);
    const contentType = encoded.headers.get("content-type");
    if (contentType) {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === "content-type") delete headers[key];
      }
      headers["content-type"] = contentType;
    }
    return encoded.body ?? undefined;
  }
  if (typeof body === "string") {
    const encoded = new TextEncoder().encode(body);
    if (encoded.byteLength > LIMITS.BODY) throw new RemoteBodyTooLargeError();
    return bytesStream(encoded);
  }
  if (body instanceof Uint8Array) {
    if (body.byteLength > LIMITS.BODY) throw new RemoteBodyTooLargeError();
    return bytesStream(body);
  }
  if (body instanceof ArrayBuffer) {
    if (body.byteLength > LIMITS.BODY) throw new RemoteBodyTooLargeError();
    return bytesStream(new Uint8Array(body));
  }
  if (body instanceof Blob) {
    if (body.size > LIMITS.BODY) throw new RemoteBodyTooLargeError();
    return body.stream() as unknown as ReadableStream<Uint8Array>;
  }
  if (body instanceof ReadableStream) return body as ReadableStream<Uint8Array>;
  if (body instanceof URLSearchParams) {
    const encoded = new TextEncoder().encode(body.toString());
    if (encoded.byteLength > LIMITS.BODY) throw new RemoteBodyTooLargeError();
    return bytesStream(encoded);
  }
  throw new TypeError(
    "This body type does not travel the remote connection yet.",
  );
}

function bytesStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/** Reads the body and writes it, one window at a time. */
async function pumpBody(
  stream: RemoteStream,
  body: ReadableStream<Uint8Array>,
): Promise<void> {
  const reader = body.getReader();
  let sent = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      sent += value.byteLength;
      if (sent > LIMITS.BODY) throw new RemoteBodyTooLargeError();
      await stream.write(value);
    }
    stream.end();
  } finally {
    reader.releaseLock();
  }
}

function readResetCode(payload: Uint8Array): string {
  try {
    const parsed = decodeJson<{ code?: string }>(payload);
    return typeof parsed.code === "string" ? parsed.code : "error";
  } catch {
    return "error";
  }
}

/**
 * Sends a small JSON request and reads the whole answer.
 *
 * For the calls where the app already reads a small object; `createMacFetch` stays the general one.
 */
export async function macJson<T>(
  macFetch: MacFetch,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await macFetch(path, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as
      | { error?: string }
      | undefined;
    throw new Error(body?.error ?? `The computer answered ${response.status}.`);
  }
  return (await response.json()) as T;
}

/** Kept so a caller can log what it sent without re-encoding. */
export function describeOpen(open: OpenFrame): Uint8Array {
  return encodeJson(open);
}
