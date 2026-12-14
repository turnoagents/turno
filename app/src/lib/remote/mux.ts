/**
 * One ordered DataChannel shared by every request and socket the page opens.
 *
 * The contract gives each HTTP request and each WebSocket its own stream, four bytes of id, and a
 * credit window so a slow reader stops the writer instead of swallowing its bytes. This file is that
 * promise kept on the phone: it never drops a frame, never reorders one, and a stream that breaks
 * takes only itself down.
 *
 * Backpressure is the reason this is not a loop of `send(data)`. A 10 MB upload read into memory
 * would crash the tab; here the writer's promise does not resolve until the Mac has spent credit, so
 * the caller's `ReadableStream` is pulled one window at a time.
 */
import type { Bytes } from "./bytes";
import type { Frame } from "./protocol";
import {
  AUTH_STREAM,
  decodeJson,
  encodeFrame,
  encodeJson,
  FrameError,
  FrameReader,
  KIND,
  LIMITS,
  type OpenFrame,
} from "./protocol";

/** The transport under the mux: a DataChannel, or a test double that behaves like one. */
export type Channel = {
  /** Sends one whole message. Throws when the channel is not open. */
  send(data: Bytes): void;
  /** Whether the channel can carry frames right now. */
  readonly open: boolean;
  /** The channel's own close, for the fatal cases. */
  close(): void;
};

/** A stream's own events, each one optional. */
export type StreamHandlers = {
  /** The Mac's answer to this stream's OPEN. */
  onOpen?: (open: OpenFrame) => void;
  /**
   * Bytes for the consumer. It returns a promise when it is not ready for more: the mux waits for
   * that promise before granting credit, which is what keeps a slow reader from filling memory.
   */
  onData?: (bytes: Uint8Array) => void | Promise<void>;
  /** The producer finished. The payload is `{code}` for a socket, empty for a request. */
  onEnd?: (payload: Uint8Array) => void;
  /** The stream was abandoned: `{code}` says whether the person cancelled or it broke. */
  onReset?: (payload: Uint8Array) => void;
};

type Queued = {
  bytes: Uint8Array;
  resolve: () => void;
  reject: (error: Error) => void;
};

/**
 * A stream: one request, or one socket.
 *
 * `write` resolves when the bytes are on the channel, not when the Mac has read them — the credit
 * is what limits the flight, and it is spent here.
 */
export class RemoteStream {
  readonly id: number;
  readonly handlers: StreamHandlers;
  #mux: Mux;
  #credit: number;
  #queue: Queued[] = [];
  #queuedBytes = 0;
  /** We finished sending. The answer may still be arriving: an HTTP stream is half-closed, not gone. */
  #ended = false;
  /** The Mac finished. Nothing else is coming. */
  #receivedEnd = false;
  #reset = false;
  /** The answer's status, once the Mac has opened its side. */
  status?: number;
  /** The answer's headers. */
  headers: Record<string, string> = {};

  constructor(mux: Mux, id: number, handlers: StreamHandlers) {
    this.#mux = mux;
    this.id = id;
    this.handlers = handlers;
    this.#credit = LIMITS.WINDOW;
  }

  /** True once the stream cannot be written to any more. */
  get closed(): boolean {
    return this.#ended || this.#reset || this.#receivedEnd;
  }

  /**
   * Sends bytes, waiting for credit when the window is spent.
   *
   * The queue is bounded by the contract's own cap: a producer that ignores the promise and keeps
   * calling `write` gets a rejection instead of a memory leak.
   */
  async write(bytes: Uint8Array): Promise<void> {
    if (this.#reset) throw new FrameError("reset", "the stream was reset");
    if (this.#ended) throw new FrameError("ended", "the stream has ended");
    for (let offset = 0; offset < bytes.byteLength; offset += LIMITS.CHUNK) {
      const slice = bytes.subarray(offset, offset + LIMITS.CHUNK);
      await this.#send(slice);
    }
  }

  /** Ends our sending side, with the close code a socket carries. The answer may still arrive. */
  end(payload?: unknown): void {
    if (this.#ended || this.#reset) return;
    this.#ended = true;
    this.#mux.sendFrame(
      KIND.END,
      this.id,
      payload === undefined ? undefined : encodeJson(payload),
    );
  }

  /** Abandons the stream. `code` is `cancelled` for the person's Stop, `error` for a break. */
  reset(code: "cancelled" | "error" = "error"): void {
    if (this.#reset) return;
    this.#reset = true;
    this.#mux.sendFrame(KIND.RESET, this.id, encodeJson({ code }));
    this.#failQueued(new FrameError(code, `the stream was ${code}`));
    this.#mux.forget(this.id);
  }

  /** The Mac's own RESET: same bookkeeping, no frame back. */
  receiveReset(payload: Uint8Array): void {
    if (this.#reset) return;
    this.#reset = true;
    this.#failQueued(new FrameError("reset", "the Mac reset the stream"));
    this.#mux.forget(this.id);
    this.handlers.onReset?.(payload);
  }

  /** The Mac's own END: the answer is complete. */
  receiveEnd(payload: Uint8Array): void {
    if (this.#receivedEnd || this.#reset) return;
    this.#receivedEnd = true;
    this.#mux.forget(this.id);
    this.handlers.onEnd?.(payload);
  }

  /** A DATA frame from the Mac. Credit goes back once the consumer has taken it. */
  async receiveData(bytes: Uint8Array): Promise<void> {
    if (this.#reset || this.#receivedEnd) return;
    try {
      await this.handlers.onData?.(bytes);
    } finally {
      // Granted even when the consumer threw: the credit is about the bytes having left the wire,
      // and withholding it after an error would wedge the Mac's writer for no reason.
      if (!this.#reset && !this.#receivedEnd)
        this.#mux.sendFrame(
          KIND.WINDOW,
          this.id,
          encodeWindow(bytes.byteLength),
        );
    }
  }

  /** Credit from the Mac: the writer may send again. */
  grant(bytes: number): void {
    this.#credit += bytes;
    this.#pump();
  }

  async #send(bytes: Uint8Array): Promise<void> {
    while (bytes.byteLength > 0) {
      if (this.#credit <= 0) {
        await this.#waitForRoom(bytes.byteLength);
        continue;
      }
      const take = Math.min(bytes.byteLength, this.#credit, LIMITS.FRAME);
      const slice = bytes.subarray(0, take);
      this.#credit -= take;
      this.#mux.sendFrame(KIND.DATA, this.id, slice);
      bytes = bytes.subarray(take);
    }
  }

  #waitForRoom(bytes: number): Promise<void> {
    if (this.#queuedBytes + bytes > LIMITS.CAP)
      return Promise.reject(
        new FrameError(
          "backpressure",
          `the Mac stopped reading and ${this.#queuedBytes + bytes} bytes are waiting`,
        ),
      );
    return new Promise((resolve, reject) => {
      this.#queue.push({ bytes: new Uint8Array(bytes), resolve, reject });
      this.#queuedBytes += bytes;
    });
  }

  #pump(): void {
    while (this.#credit > 0) {
      const next = this.#queue.shift();
      if (!next) break;
      this.#queuedBytes -= next.bytes.byteLength;
      next.resolve();
    }
  }

  #failQueued(error: Error): void {
    for (const next of this.#queue) next.reject(error);
    this.#queue = [];
    this.#queuedBytes = 0;
  }
}

function encodeWindow(bytes: number): Uint8Array {
  const payload = new Uint8Array(4);
  new DataView(payload.buffer).setUint32(0, bytes, false);
  return payload;
}

function decodeWindow(payload: Uint8Array): number {
  if (payload.byteLength !== 4) return 0;
  return new DataView(payload.buffer, payload.byteOffset, 4).getUint32(
    0,
    false,
  );
}

/**
 * The multiplexer: stream ids, frames in, frames out.
 *
 * Stream 1 is the authentication and the version handshake, opened by `open(AUTH_STREAM, …)`; the
 * caller decides when. Every other stream comes from `open`, which is why the page never sees an id.
 */
export class Mux {
  readonly #channel: Channel;
  readonly #streams = new Map<number, RemoteStream>();
  readonly #pongs = new Map<string, () => void>();
  readonly #reader = new FrameReader();
  #nextId = AUTH_STREAM;
  #closed = false;
  /** Why the channel went away, for the screen. */
  reason?: string;

  constructor(channel: Channel) {
    this.#channel = channel;
    this.#streams.set(AUTH_STREAM, new RemoteStream(this, AUTH_STREAM, {}));
    this.#nextId = 2;
  }

  /** The stream that will carry `auth`, before its handlers are attached. */
  get authStream(): RemoteStream {
    const stream = this.#streams.get(AUTH_STREAM);
    if (!stream) throw new Error("the auth stream is missing");
    return stream;
  }

  /** Replaces the auth stream's handlers once the connection knows what to do with them. */
  useAuth(handlers: StreamHandlers): RemoteStream {
    const stream = new RemoteStream(this, AUTH_STREAM, handlers);
    this.#streams.set(AUTH_STREAM, stream);
    return stream;
  }

  /** Opens a stream and sends its OPEN in one step. */
  open(open: OpenFrame, handlers: StreamHandlers): RemoteStream {
    // A stream opened on a closed channel would never be answered: the frame is not sent, so the
    // caller waits for a promise nothing can settle. Failing here turns that hang into a refusal.
    if (this.#closed)
      throw new FrameError("closed", this.reason ?? "the channel closed");
    const id = this.#allocate();
    const stream = new RemoteStream(this, id, handlers);
    this.#streams.set(id, stream);
    this.sendFrame(KIND.OPEN, id, encodeJson(open));
    return stream;
  }

  /** Sends a frame on behalf of a stream. Public for the auth handshake's PING. */
  sendFrame(kind: number, streamId: number, payload?: Uint8Array): void {
    if (this.#closed) return;
    try {
      this.#channel.send(encodeFrame(kind, streamId, payload));
    } catch (error) {
      // A DataChannel that closed under us is not an exception the page can act on: it is the
      // connection ending, and every open stream hears it through `close()`.
      this.close(error instanceof Error ? error.message : "send failed");
    }
  }

  /**
   * One message from the channel.
   *
   * A message is not a frame: a 1 MiB frame arrives in sixteen 64 KiB messages, and two small frames
   * may share one. The reader turns bytes into frames, so this method is the same either way.
   */
  receive(data: ArrayBuffer | Uint8Array): void {
    if (this.#closed) return;
    let frames: Frame[];
    try {
      frames = this.#reader.push(data);
    } catch (error) {
      // A frame this client cannot read means the peer's format is not ours. Nothing on the channel
      // can be trusted after that, so it ends rather than half-working.
      this.close(error instanceof Error ? error.message : "unreadable frame");
      return;
    }
    for (const frame of frames) this.#dispatch(frame);
  }

  #dispatch(frame: Frame): void {
    if (this.#closed) return;
    if (frame.kind === KIND.PING) {
      this.sendFrame(KIND.PONG, 0, frame.payload);
      return;
    }
    if (frame.kind === KIND.PONG) {
      const key = frame.payload.join(",");
      const resolve = this.#pongs.get(key);
      if (resolve) {
        this.#pongs.delete(key);
        resolve();
      }
      return;
    }
    const stream = this.#streams.get(frame.streamId);
    if (!stream) {
      // The Mac may only answer streams this phone opened. Anything else is a protocol error.
      this.sendFrame(
        KIND.RESET,
        frame.streamId,
        encodeJson({ code: "unknown-stream" }),
      );
      return;
    }
    switch (frame.kind) {
      case KIND.OPEN: {
        const open = decodeJson<OpenFrame>(frame.payload);
        stream.status = open.status;
        stream.headers = open.headers ?? {};
        stream.handlers.onOpen?.(open);
        return;
      }
      case KIND.DATA:
        void stream.receiveData(frame.payload);
        return;
      case KIND.END:
        stream.receiveEnd(frame.payload);
        return;
      case KIND.RESET:
        stream.receiveReset(frame.payload);
        return;
      case KIND.WINDOW:
        stream.grant(decodeWindow(frame.payload));
        return;
    }
  }

  /** The channel went away, or was closed on purpose. Every stream hears it. */
  close(reason = "closed"): void {
    if (this.#closed) return;
    this.#closed = true;
    this.reason = reason;
    for (const resolve of this.#pongs.values()) resolve();
    this.#pongs.clear();
    for (const stream of this.#streams.values()) {
      stream.receiveReset(encodeJson({ code: reason }));
    }
    this.#streams.clear();
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Drops a stream from the map without touching its handlers. */
  forget(id: number): void {
    this.#streams.delete(id);
  }

  /**
   * Sends a PING and waits for the Mac to echo it.
   *
   * This is how the page tells "the app was suspended and the channel is dead" from "the app was
   * suspended and the channel survived": iOS does not deliver a close frame when it freezes a home
   * screen app, so the browser's own state can say connected for a while after the bytes stopped.
   * Resolves `false` on the deadline, and never rejects.
   */
  ping(timeoutMs: number): Promise<boolean> {
    if (this.#closed) return Promise.resolve(false);
    const payload = new Uint8Array(8);
    crypto.getRandomValues(payload);
    const key = payload.join(",");
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pongs.delete(key);
        resolve(false);
      }, timeoutMs);
      this.#pongs.set(key, () => {
        clearTimeout(timer);
        resolve(true);
      });
      this.sendFrame(KIND.PING, 0, payload);
    });
  }

  #allocate(): number {
    for (let attempt = 0; attempt < LIMITS.STREAMS; attempt += 1) {
      const id = this.#nextId;
      this.#nextId = this.#nextId >= 0xffff_ffff ? 2 : this.#nextId + 1;
      if (this.#streams.has(id)) continue;
      if (this.#streams.size >= LIMITS.STREAMS)
        throw new FrameError("too-many-streams", "64 streams are already open");
      return id;
    }
    throw new FrameError("too-many-streams", "no stream id is free");
  }
}
