/**
 * A Mac on the other end of two channels, for the client's tests.
 *
 * It speaks the contract's bytes and nothing else: it decodes frames with the same module the client
 * uses to encode them, answers an HTTP stream with OPEN(status) + DATA + END, and echoes a WebSocket
 * stream's DATA back. That is enough to prove the client's side of the wire without a Rust build, a
 * certificate, or a TURN server — and it is deliberately dumb, so a test that passes does not depend
 * on the fake being clever.
 */
import { type Channel, Mux } from "@/lib/remote/mux";
import {
  decodeFrame,
  decodeJson,
  encodeFrame,
  encodeJson,
  KIND,
  type OpenFrame,
} from "@/lib/remote/protocol";

/** One end of an in-memory channel pair. `send` delivers on the next microtask, like a socket. */
export class TestChannel implements Channel {
  open = true;
  peer: TestChannel | undefined;
  onMessage: ((data: Uint8Array) => void) | undefined;
  sent: Uint8Array[] = [];

  send(data: Uint8Array): void {
    if (!this.open) throw new Error("the channel is closed");
    this.sent.push(data);
    const target = this.peer;
    queueMicrotask(() => {
      if (target?.open) target.onMessage?.(data);
    });
  }

  close(): void {
    this.open = false;
  }
}

/** Two channels joined to each other, as a DataChannel is joined to its far end. */
export function channelPair(): [TestChannel, TestChannel] {
  const left = new TestChannel();
  const right = new TestChannel();
  left.peer = right;
  right.peer = left;
  return [left, right];
}

export type FakeAnswer = {
  status?: number;
  headers?: Record<string, string>;
  body?: Uint8Array | string;
  /** Answer in two DATA frames, to prove the client reassembles a streamed body. */
  chunked?: boolean;
  /** Answer with RESET instead of OPEN, to prove the client surfaces a refusal. */
  reset?: "cancelled" | "error";
};

/** What the fake Mac does with a request. */
export type FakeHandler = (
  open: OpenFrame,
  body: Uint8Array,
) => FakeAnswer | Promise<FakeAnswer>;

/** The Mac's end: a mux, a handler, and the bookkeeping to answer streams in order. */
export class FakeMac {
  readonly mux: Mux;
  readonly channel: TestChannel;
  readonly requests: { open: OpenFrame; body: Uint8Array }[] = [];
  readonly #bodies = new Map<number, Uint8Array[]>();
  readonly #sockets = new Set<number>();
  #handler: FakeHandler;

  constructor(channel: TestChannel, handler: FakeHandler) {
    this.channel = channel;
    this.#handler = handler;
    this.mux = new Mux(channel);
    channel.onMessage = (data) => this.#receive(data);
  }

  setHandler(handler: FakeHandler): void {
    this.#handler = handler;
  }

  #receive(data: Uint8Array): void {
    const frame = decodeFrame(data);
    switch (frame.kind) {
      case KIND.OPEN: {
        const open = decodeJson<OpenFrame>(frame.payload);
        this.requests.push({ open, body: new Uint8Array(0) });
        this.#bodies.set(frame.streamId, []);
        if (open.upgrade === "websocket")
          this.#answerSocket(frame.streamId, open);
        return;
      }
      case KIND.DATA: {
        this.#bodies.get(frame.streamId)?.push(frame.payload);
        // The socket echoes: a WebSocket frame goes back on the same stream, which is what a
        // channel-events socket does with an event.
        if (this.#sockets.has(frame.streamId))
          this.channel.send(
            encodeFrame(KIND.DATA, frame.streamId, frame.payload),
          );
        // Credit for the bytes consumed, which is what keeps a large upload moving.
        this.#grant(frame.streamId, frame.payload.byteLength);
        return;
      }
      case KIND.END: {
        if (this.#sockets.has(frame.streamId)) {
          this.channel.send(encodeFrame(KIND.END, frame.streamId));
          return;
        }
        const request = this.requests.findLast(() => true);
        if (request)
          request.body = join(this.#bodies.get(frame.streamId) ?? []);
        void this.#answerHttp(frame.streamId);
        return;
      }
      case KIND.PING: {
        this.channel.send(
          encodeFrame(KIND.PONG, frame.streamId, frame.payload),
        );
        return;
      }
      case KIND.RESET: {
        this.resets.push(
          decodeJson<{ code?: string }>(frame.payload).code ?? "error",
        );
        return;
      }
    }
  }

  readonly resets: string[] = [];

  async #answerHttp(streamId: number): Promise<void> {
    const request = this.requests.at(-1);
    if (!request) return;
    const answer = await this.#handler(request.open, request.body);
    if (answer.reset) {
      this.channel.send(
        encodeFrame(KIND.RESET, streamId, encodeJson({ code: answer.reset })),
      );
      return;
    }
    this.channel.send(
      encodeFrame(
        KIND.OPEN,
        streamId,
        encodeJson({
          status: answer.status ?? 200,
          headers: answer.headers ?? {},
        }),
      ),
    );
    const bytes =
      answer.body === undefined
        ? new Uint8Array(0)
        : typeof answer.body === "string"
          ? new TextEncoder().encode(answer.body)
          : answer.body;
    if (bytes.byteLength > 0) {
      if (answer.chunked) {
        const middle = Math.floor(bytes.byteLength / 2);
        this.channel.send(
          encodeFrame(KIND.DATA, streamId, bytes.subarray(0, middle)),
        );
        this.channel.send(
          encodeFrame(KIND.DATA, streamId, bytes.subarray(middle)),
        );
      } else {
        this.channel.send(encodeFrame(KIND.DATA, streamId, bytes));
      }
      // Credit for what was sent: the client grants its own window as it reads, and a fake that
      // ignored the window would pass a client that never sends WINDOW.
    }
    this.channel.send(encodeFrame(KIND.END, streamId));
  }

  #answerSocket(streamId: number, _open: OpenFrame): void {
    this.#sockets.add(streamId);
    this.channel.send(
      encodeFrame(
        KIND.OPEN,
        streamId,
        encodeJson({ status: 101, headers: {} }),
      ),
    );
  }

  /** Gives the client back the credit it spent, as the contract's receiver must. */
  #grant(streamId: number, bytes: number): void {
    const payload = new Uint8Array(4);
    new DataView(payload.buffer).setUint32(0, bytes, false);
    this.channel.send(encodeFrame(KIND.WINDOW, streamId, payload));
  }
}

/** Bytes joined, for a body that arrived in pieces. */
function join(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.byteLength;
  }
  return joined;
}

/** A client mux wired to its channel, which is the two lines every test needs. */
export function clientOn(channel: TestChannel): Mux {
  const mux = new Mux(channel);
  channel.onMessage = (data) => mux.receive(data);
  return mux;
}

/** Lets the microtask queue drain, which is when the fake Mac has answered. */
export function settle(times = 6): Promise<void> {
  let chain = Promise.resolve();
  for (let index = 0; index < times; index += 1)
    chain = chain.then(
      () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
    );
  return chain;
}
