/**
 * A `WebSocket` that is really a stream on the channel.
 *
 * The app opens four sockets — channel events, the live screen, the live terminal, and voice — and
 * none of them knows where its bytes come from. Replacing the constructor keeps that true: the shim
 * answers the same properties (`readyState`, `url`, `binaryType`), the same methods, and the same
 * events, and the reconnect logic that already exists (`use-channel-events`, backoff and resync)
 * keeps working because `onclose` fires when the channel dies or swaps to a new mux.
 *
 * What it is not: a re-implementation of the browser's socket for arbitrary origins. A socket to
 * another host is refused, because the whole point is that the page reaches the computer and
 * nothing else.
 */
import type { Mux, RemoteStream } from "./mux";
import { decodeJson, decodeText, encodeJson } from "./protocol";

/** The ready states the DOM uses, as numbers, because callers compare them. */
export const CONNECTING = 0;
export const OPEN = 1;
export const CLOSING = 2;
export const CLOSED = 3;

type CloseEventLike = { code: number; reason: string; wasClean: boolean };

/** The shape the app uses. Kept structural so this file does not pretend to be a DOM class. */
export class MacWebSocket extends EventTarget {
  static readonly CONNECTING = CONNECTING;
  static readonly OPEN = OPEN;
  static readonly CLOSING = CLOSING;
  static readonly CLOSED = CLOSED;

  readonly CONNECTING = CONNECTING;
  readonly OPEN = OPEN;
  readonly CLOSING = CLOSING;
  readonly CLOSED = CLOSED;

  readonly url: string;
  readyState: number = CONNECTING;
  binaryType: "blob" | "arraybuffer" = "blob";
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEventLike) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  #stream: RemoteStream | undefined;
  #mux: Mux | undefined;
  #path: string;

  constructor(mux: Mux | undefined, url: string) {
    super();
    this.#mux = mux;
    this.url = url;
    const parsed = new URL(
      url,
      globalThis.location?.origin ?? "http://localhost",
    );
    this.#path = `${parsed.pathname}${parsed.search}`;
    this.#connect();
  }

  /** Whether this socket was opened on the given mux instance. */
  isOnMux(mux: Mux | undefined): boolean {
    return this.#mux !== undefined && this.#mux === mux;
  }

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (this.readyState !== OPEN || !this.#stream)
      throw new DOMException("The socket is not open.", "InvalidStateError");
    if (typeof data === "string") {
      void this.#stream.write(new TextEncoder().encode(data));
      return;
    }
    if (data instanceof Blob) {
      void data
        .arrayBuffer()
        .then((buffer) => this.#stream?.write(new Uint8Array(buffer)));
      return;
    }
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(
          data.buffer as ArrayBuffer,
          data.byteOffset,
          data.byteLength,
        )
      : new Uint8Array(data as ArrayBuffer);
    void this.#stream.write(bytes);
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === CLOSED || this.readyState === CLOSING) return;
    this.readyState = CLOSING;
    // The contract's END carries nothing, so the close code is local: the other end reads a normal
    // close, which is what 1000 means. An abnormal close is a RESET, and that one carries a code.
    this.#stream?.end();
    this.#finish(code, reason, true);
  }

  /**
   * Forces an abnormal close when the underlying mux is replaced or torn down, so callers like
   * `use-channel-events` see a close event with code and reason and reconnect over the new mux.
   */
  forceClose(code = 1006, reason = "channel closed"): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSING;
    if (this.#stream && !this.#stream.closed) {
      this.#stream.reset("error");
    }
    this.#finish(code, reason, false);
  }

  #connect(): void {
    if (!this.#mux || this.#mux.closed) {
      // No proved channel is up yet (e.g. during a mux swap): close asynchronously like a real
      // browser WebSocket failing to connect, so caller backoff loops retry cleanly once auth-ok
      // installs the new mux.
      queueMicrotask(() => {
        if (this.readyState === CLOSED) return;
        this.#emit("error", new Event("error"));
        this.#finish(1006, "The computer is not connected.", false);
      });
      return;
    }
    this.#stream = this.#mux.open(
      { path: this.#path, upgrade: "websocket" },
      {
        onOpen: () => {
          this.readyState = OPEN;
          this.#emit("open", new Event("open"));
        },
        onData: (bytes) => {
          if (this.readyState === CLOSING || this.readyState === CLOSED) return;
          const data: string | ArrayBuffer =
            this.binaryType === "arraybuffer"
              ? bytes.slice().buffer
              : decodeText(bytes);
          this.#emit("message", new MessageEvent("message", { data }));
        },
        onEnd: () => {
          this.#finish(1000, "", true);
        },
        onReset: (payload) => {
          const { code, reason } = readClose(payload, 1006);
          // A reset is never clean: the other end did not say goodbye in the socket's own terms.
          this.#finish(code, reason, false);
        },
      },
    );
  }

  #finish(code: number, reason: string, wasClean: boolean): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    // A `CloseEvent` is not constructible everywhere this shim runs, and `dispatchEvent` only
    // accepts a real `Event`. An `Event` with the three fields set is what every caller reads.
    const event = Object.assign(new Event("close"), { code, reason, wasClean });
    this.#emit("close", event);
  }

  #emit(name: "open" | "message" | "close" | "error", event: Event): void {
    this.dispatchEvent(event);
    const handler =
      name === "open"
        ? this.onopen
        : name === "message"
          ? this.onmessage
          : name === "close"
            ? (this.onclose as ((event: Event) => void) | null)
            : this.onerror;
    handler?.(event as never);
  }
}

function readClose(
  payload: Uint8Array,
  fallback: number,
): { code: number; reason: string } {
  try {
    const parsed = decodeJson<{ code?: number | string; reason?: string }>(
      payload,
    );
    const code = typeof parsed.code === "number" ? parsed.code : fallback;
    const reason =
      typeof parsed.reason === "string" && parsed.reason.length > 0
        ? parsed.reason
        : typeof parsed.code === "string"
          ? parsed.code
          : "";
    return { code, reason };
  } catch {
    return { code: fallback, reason: "" };
  }
}

export type RemoteWebSocketHandle = {
  /** Puts the browser's own `WebSocket` back and closes any remaining remote sockets. */
  restore: () => void;
  /** Closes open sockets bound to an old mux so callers reconnect over the new one. */
  closeOpen: (code?: number, reason?: string, exceptMux?: Mux) => void;
};

/**
 * Swaps the page's `WebSocket` for the remote one while the channel is up.
 *
 * Installed once on connect and kept pointing at the current proved mux through `getMux`, so a
 * channel rebuild swaps cleanly without stacking shims.
 */
export function installRemoteWebSocket(
  getMux: () => Mux | undefined,
): RemoteWebSocketHandle {
  const original = globalThis.WebSocket;
  const openSockets = new Set<MacWebSocket>();

  const Remote = function (
    this: unknown,
    url: string | URL,
    _protocols?: string | string[],
  ) {
    const socket = new MacWebSocket(getMux(), String(url));
    openSockets.add(socket);
    socket.addEventListener(
      "close",
      () => {
        openSockets.delete(socket);
      },
      { once: true },
    );
    return socket;
  } as unknown as typeof WebSocket;
  Object.assign(Remote, {
    CONNECTING,
    OPEN,
    CLOSING,
    CLOSED,
  });
  globalThis.WebSocket = Remote;

  return {
    closeOpen: (code = 1006, reason = "channel replaced", exceptMux?: Mux) => {
      for (const socket of [...openSockets]) {
        if (exceptMux && socket.isOnMux(exceptMux)) continue;
        socket.forceClose(code, reason);
      }
    },
    restore: () => {
      globalThis.WebSocket = original;
      for (const socket of [...openSockets]) {
        socket.forceClose(1001, "disconnected");
      }
      openSockets.clear();
    },
  };
}

/** The OPEN payload a socket carries, for a test that asserts the framing. */
export function socketOpen(path: string): Uint8Array {
  return encodeJson({ path, upgrade: "websocket" });
}
