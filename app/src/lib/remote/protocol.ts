/**
 * The wire of the remote DataChannel: a 9-byte header and seven kinds.
 *
 * This is the client's copy of the contract in `entregas/2026-11-27/302-vertice/CONTRATO-WEBRTC.md`
 * (§5) and `302-nexus` (§3), and the only place the layout is written here. A frame is
 * `kind:u8 | streamId:u32 | length:u32 | payload`, big-endian, and nothing else: the Mac refuses a
 * frame it cannot read rather than guessing, and a stream that loses its place is reset.
 *
 * The numbers are deliberately small on purpose. A DataChannel hands us whole messages, so the
 * header is not there to find boundaries — it is there to share one ordered channel between HTTP
 * requests and WebSocket frames that are in flight together.
 */
import type { Bytes } from "./bytes";

/** What a frame is for. Kept as numbers: this is the wire, not a log line. */
export const KIND = {
  /** Opens a stream: the request line and headers, or a WebSocket upgrade. */
  OPEN: 1,
  /** Bytes of a body, a WebSocket frame, or the answer's body. */
  DATA: 2,
  /** The producer is done. In a WebSocket, the close code. */
  END: 3,
  /** The stream is abandoned: cancelled by the person, or broken. */
  RESET: 4,
  /** Credit for the sender, in bytes. */
  WINDOW: 5,
  /** Liveness. The Mac answers with PONG and the same eight bytes. */
  PING: 6,
  PONG: 7,
} as const;

export type Kind = (typeof KIND)[keyof typeof KIND];

/** `kind:u8 | streamId:u32 | length:u32`. */
export const HEADER_BYTES = 9;

/** The contract's limits, so the client refuses before the Mac has to. */
export const LIMITS = {
  /** Credits a stream starts with. */
  WINDOW: 256 * 1024,
  /** A sender stops here when no credit comes back. */
  CAP: 1024 * 1024,
  /** One frame's payload, the most the contract allows. */
  FRAME: 1024 * 1024,
  /**
   * The most this client puts in one DATA frame.
   *
   * The contract allows a frame up to 1 MiB, but a DataChannel is SCTP and the implementation caps a
   * single message: WebKit refuses 256 KiB outright ("Error sending binary data"), and the web API
   * exposes no `maxMessageSize` to ask. 64 KiB is under every implementation's cap and costs one
   * frame per read of a stream, which is nothing. Found by the WebKit harness, not by reasoning.
   */
  CHUNK: 64 * 1024,
  /** Streams a phone may have open at once. */
  STREAMS: 64,
  /** Request and answer headers, together. */
  HEADERS: 16 * 1024,
  /** A body, either direction. */
  BODY: 10 * 1024 * 1024,
} as const;

/** Stream 1 is the authentication and the version handshake, before anything else. */
export const AUTH_STREAM = 1;

/** The protocol version this client speaks. */
export const PROTOCOL = 1;

/** A frame that does not fit the contract: the caller turns it into a reset, never a guess. */
export class FrameError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "FrameError";
  }
}

/**
 * The payload each kind must carry, checked on both sides (Vértice, 27/11).
 *
 * These are not style rules: a `WINDOW` that is not four bytes, a `PING` that is not eight, an `END`
 * that carries something, or an `OPEN` that carries nothing are all frames whose meaning cannot be
 * read. Refusing them at the edge is what keeps a broken peer from being interpreted as a valid one.
 */
function checkShape(kind: number, streamId: number, length: number): void {
  // Ping and pong are about the channel itself, not a stream: they travel on stream 0, exactly.
  if (kind === KIND.PING || kind === KIND.PONG) {
    if (streamId !== 0)
      throw new FrameError("ping-stream", "a ping travels on stream 0");
    if (length !== 8)
      throw new FrameError("ping-size", "a ping carries exactly eight bytes");
    return;
  }
  if (streamId === 0)
    throw new FrameError("bad-stream", "stream 0 is only for ping and pong");
  if (kind === KIND.WINDOW && length !== 4)
    throw new FrameError("window-size", "a window carries exactly four bytes");
  if (kind === KIND.END && length !== 0)
    throw new FrameError("end-payload", "an end carries nothing");
  if (kind === KIND.OPEN && length === 0)
    throw new FrameError("open-empty", "an open carries the request line");
}

/** The header and payload of one frame, as bytes. */
export function encodeFrame(
  kind: number,
  streamId: number,
  payload: Uint8Array = new Uint8Array(0),
): Bytes {
  if (!Number.isInteger(streamId) || streamId < 0 || streamId > 0xffff_ffff)
    throw new FrameError("bad-stream", `stream ${streamId} is not a stream id`);
  if (payload.byteLength > LIMITS.FRAME)
    throw new FrameError(
      "too-large",
      `a frame of ${payload.byteLength} bytes exceeds ${LIMITS.FRAME}`,
    );
  checkShape(kind, streamId, payload.byteLength);
  const frame = new Uint8Array(HEADER_BYTES + payload.byteLength);
  const view = new DataView(frame.buffer);
  view.setUint8(0, kind);
  view.setUint32(1, streamId, false);
  view.setUint32(5, payload.byteLength, false);
  frame.set(payload, HEADER_BYTES);
  return frame as Bytes;
}

export type Frame = {
  kind: number;
  streamId: number;
  payload: Uint8Array;
};

/**
 * One frame from the channel, or a refusal.
 *
 * A DataChannel delivers whole messages, so a frame that claims more bytes than it carries, or a
 * kind this client does not know, is a broken peer rather than a partial read — there is nothing to
 * wait for. `FrameError` says which, and the caller resets that stream (or closes the channel when
 * it cannot tell which stream it was).
 */
export function decodeFrame(bytes: ArrayBuffer | Uint8Array): Frame {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.byteLength < HEADER_BYTES)
    throw new FrameError("short-header", "a frame shorter than its header");
  const header = new DataView(view.buffer, view.byteOffset, view.byteLength);
  const kind = header.getUint8(0);
  const streamId = header.getUint32(1, false);
  const length = header.getUint32(5, false);
  if (view.byteLength !== HEADER_BYTES + length)
    throw new FrameError(
      "length-mismatch",
      `a frame says ${length} bytes and carries ${view.byteLength - HEADER_BYTES}`,
    );
  const known = Object.values(KIND).includes(kind as Kind);
  if (!known)
    throw new FrameError("unknown-kind", `unknown frame kind ${kind}`);
  checkShape(kind, streamId, length);
  return {
    kind,
    streamId,
    payload: view.subarray(HEADER_BYTES),
  };
}

/**
 * Frames from messages that do not line up with them.
 *
 * A DataChannel message is capped at 64 KiB in both directions (Atlas, 27/11, after the WebKit
 * harness found it), while a frame may be up to 1 MiB. So a message is not a frame: one big frame
 * arrives in several, and a small frame may share a message with the next. This reader takes bytes
 * as they come and hands back the frames that are complete, keeping the remainder for later.
 *
 * It never looks at a partial frame's contents: until the header and the whole payload are here,
 * nothing is decoded, so a frame split at any byte is read once and correctly.
 */
export class FrameReader {
  #buffer = new Uint8Array(0);

  /** Adds bytes and returns every frame that is now complete, in order. */
  push(chunk: ArrayBuffer | Uint8Array): Frame[] {
    const incoming =
      chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    if (incoming.byteLength === 0) return [];
    if (this.#buffer.byteLength === 0) {
      this.#buffer = incoming.slice();
    } else {
      const merged = new Uint8Array(
        this.#buffer.byteLength + incoming.byteLength,
      );
      merged.set(this.#buffer, 0);
      merged.set(incoming, this.#buffer.byteLength);
      this.#buffer = merged;
    }

    const frames: Frame[] = [];
    for (;;) {
      if (this.#buffer.byteLength < HEADER_BYTES) break;
      const header = new DataView(
        this.#buffer.buffer,
        this.#buffer.byteOffset,
        HEADER_BYTES,
      );
      const length = header.getUint32(5, false);
      if (length > LIMITS.FRAME)
        throw new FrameError(
          "too-large",
          `a frame of ${length} bytes exceeds ${LIMITS.FRAME}`,
        );
      const total = HEADER_BYTES + length;
      if (this.#buffer.byteLength < total) break;
      const complete = this.#buffer.subarray(0, total);
      frames.push(decodeFrame(complete));
      this.#buffer = this.#buffer.subarray(total);
    }
    return frames;
  }

  /** Bytes held for a frame that is still incomplete. */
  get pending(): number {
    return this.#buffer.byteLength;
  }

  /** Drops what was buffered: the channel ended, so no frame will complete. */
  reset(): void {
    this.#buffer = new Uint8Array(0);
  }
}

/** The JSON a stream's OPEN carries. Text, because every field is a header. */
export type OpenFrame = {
  /** HTTP method, or absent for a WebSocket upgrade. */
  method?: string;
  /** The path the page asked for, with its query. Never an absolute URL. */
  path: string;
  /**
   * The logical host the page was served from. The Mac sets it as `Host` when it delivers to its
   * remote surface; the phone's own `Host` header is not forwarded as a transport header.
   */
  host?: string;
  /** Request headers, or the answer's. */
  headers?: Record<string, string>;
  /** `"websocket"` when this stream is a socket rather than a request. */
  upgrade?: string;
  /** The answer's status, sent by the Mac. */
  status?: number;
  /** Why a stream ended, when it did not end normally. */
  code?: string | number;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A frame's payload as JSON. Used by OPEN, END and RESET, never by DATA. */
export function encodeJson(value: unknown): Bytes {
  return encoder.encode(JSON.stringify(value)) as Bytes;
}

/** JSON from an OPEN, END or RESET payload. A refusal is a `FrameError`, like a bad header. */
export function decodeJson<T>(payload: Uint8Array): T {
  if (payload.byteLength === 0) return {} as T;
  try {
    return JSON.parse(decoder.decode(payload)) as T;
  } catch {
    throw new FrameError("bad-json", "a frame that should carry JSON does not");
  }
}

/** Text, for the places a payload is a string rather than a structure. */
export function decodeText(payload: Uint8Array): string {
  return decoder.decode(payload);
}
