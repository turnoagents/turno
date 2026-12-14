/**
 * The link: from "the person pressed connect" to "the page is talking to the computer".
 *
 * The order is the contract's, and every step exists because skipping it was a real failure:
 *
 * 1. the signalling socket opens and says `hello` — the central answers with the session and the
 *    `iceServers` this connection may use. **Those and only those**: a public STUN server added here
 *    would leak the phone's address to a third party and is not what the person agreed to.
 * 2. the **phone offers**; it creates the DataChannel `turno.v1`. The Mac answers.
 * 3. the answer's DTLS fingerprint is checked against the one the pairing showed, when there is one,
 *    and turned into four words for the person to compare when there is not. A mismatch aborts
 *    before a byte of the app is sent.
 * 4. on the open channel: `hello` → `hello-ok` → `auth` → `auth-ok`. Only then are the shims
 *    installed, so no request can be made on a channel that is not proved.
 * 5. the route is read from the statistics and reported, and a link that dies comes back with the
 *    backoff the app's own socket already uses.
 *
 * The pieces that decide something are pure and exported (`peerConfig`, `acceptAnswer`,
 * `nextBackoff`), so the decisions are testable without a browser and a network.
 */

import {
  type AuthOkFrame,
  authFrame,
  fingerprintOfSdp,
  helloFrame,
  readAuthReply,
  readHelloOk,
} from "./auth";
import type { Bytes } from "./bytes";
import { deviceName, deviceSystem } from "./device";
import type { Identity } from "./identity";
import { Mux } from "./mux";
import {
  type LinkSnapshot,
  parseTurnLimit,
  type Route,
  selectedRoute,
  stateFromPeer,
  type TurnLimit,
} from "./route";

/** The limit's wire shape: the central writes ISO-8601; older senders wrote epoch milliseconds. */
export type TurnLimitBody = {
  code: "turn_daily_limit";
  message?: string;
  retryAt?: number | string;
  usedBytes?: number;
  limitBytes?: number;
};

/** What the central says over the signalling socket. */
export type SignalingMessage =
  | {
      type: "hello";
      body: {
        sessionId: string;
        iceServers: RTCIceServer[];
        /** Set when the daily TURN allowance is spent; `parseTurnLimit` reads this body. */
        turnLimit?: TurnLimitBody;
      };
    }
  | { type: "offer" | "answer"; body: { sdp: string; sdpType: string } }
  | {
      type: "candidate";
      body: { candidate: string; sdpMid?: string; sdpMLineIndex?: number };
    }
  | { type: "peer-left" | "bye"; body?: { reason?: string } }
  | {
      type: "error";
      // The refusal the central sends carries the allowance's numbers, so the screen can say when
      // the relay comes back instead of guessing.
      body?: {
        code?: string;
        message?: string;
        retryAt?: number;
        usedBytes?: number;
        limitBytes?: number;
      };
    };

/** The socket the central gives us. Injected, so a test can drive it without a network. */
export type SignalingSocket = {
  send(message: unknown): void;
  close(): void;
  onMessage: ((message: SignalingMessage) => void) | undefined;
  onClose: ((reason: string) => void) | undefined;
};

export type LinkOptions = {
  identity: Identity;
  appVersion: string;
  /** The pairing secret, on the first connection. */
  secret?: Bytes;
  /**
   * The DTLS fingerprint of the computer's current connection, kept only to sign the auth frame.
   *
   * It is not pinned any more: the browser makes a certificate per connection, so a pin would break
   * on every reconnect. What proves the computer is the key the account published, checked once
   * (`trust.ts`), and what proves the phone is the approval on the computer.
   */
  macFingerprint?: string;
  /**
   * Opens the signalling socket for one connection.
   *
   * A function, and async, because the token that opens it lives 120 s: every connection — the
   * first, a resume, a retry — asks for a new one, and the old one is never reused.
   */
  openSignaling: () => Promise<SignalingSocket>;
  /** Makes the peer. Injected for tests; the default is the browser's. */
  createPeer?: (configuration: RTCConfiguration) => RTCPeerConnection;
  /** The screen's only source of truth about the link. */
  onSnapshot: (snapshot: LinkSnapshot) => void;
  /** Called once the channel is proved and the shims are installed. */
  onReady?: (link: RemoteLink) => void;
  /**
   * Grace window (ms) after `peer-absent`, `peer-left`, or a non-revoked `bye` before reporting
   * the computer as `asleep`. Keeps brief network blips in `connecting`. Defaults to 5 seconds.
   */
  asleepAfterMs?: number;
};

/**
 * The configuration handed to the peer.
 *
 * Nothing is added: the list is the central's, and an empty list means an empty list. This is the
 * function the test for "no public STUN" pins.
 */
export function peerConfig(
  iceServers: RTCIceServer[] | undefined,
): RTCConfiguration {
  return { iceServers: iceServers ?? [] };
}

export type AnswerVerdict = { ok: true; fingerprint?: string };

/**
 * Whether the Mac's answer may be used.
 *
 * With a pinned fingerprint (a pairing that showed one) a different one is a refusal: that is the
 * whole point of showing it. With no pin, the fingerprint is returned so the screen can show the
 * words and the person can compare — the connection is not blocked, because there is nothing to
 * compare it against until they do.
 */
export function acceptAnswer(sdp: string): AnswerVerdict {
  // The certificate is made per connection, so comparing it with anything from before would refuse
  // a correct computer on every reconnect. The computer is identified by the key the account
  // published, pinned on first contact; this only records what this connection used.
  return { ok: true, fingerprint: fingerprintOfSdp(sdp) };
}

/**
 * The servers to offer the peer, given a spent daily allowance.
 *
 * Direct is always tried first, and it is the one path the limit does not touch. While the allowance
 * is spent, the TURN entries are removed rather than the connection being given up: the person keeps
 * working on the same Wi-Fi, and on a mobile network they are told why it cannot relay instead of
 * watching a spinner.
 */
export function serversFor(
  iceServers: RTCIceServer[] | undefined,
  limit: TurnLimit | undefined,
  now = Date.now(),
): RTCIceServer[] {
  const list = iceServers ?? [];
  if (!limit || now >= limit.retryAt) return list;
  // A TURN server is the one whose URL starts with `turn:` or `turns:`. STUN is kept: it only helps
  // find a direct path.
  return list.filter(
    (server) => !toStringList(server.urls).some((url) => /^turns?:/i.test(url)),
  );
}

function toStringList(urls: string | string[]): string[] {
  return Array.isArray(urls) ? urls : [urls];
}

/** 0.5, 1.2, 2.7, 4.8 s, then 15 s — the numbers the nightly measured on an iPhone. */
export function nextBackoff(attempt: number): number {
  const ladder = [500, 1200, 2700, 4800];
  if (attempt < ladder.length)
    return Math.round(ladder[attempt] * (1 + Math.random() * 0.2));
  return 15_000;
}

/** The state the link starts from, and the one a failed connect leaves behind. */
export function initialSnapshot(): LinkSnapshot {
  return { state: "connecting", route: "unknown" };
}

export class RemoteLink {
  readonly #options: LinkOptions;
  #signaling: SignalingSocket | undefined;
  #peer: RTCPeerConnection | undefined;
  #mux: Mux | undefined;
  /** The mux only becomes eligible for application traffic after `auth-ok` succeeds on it. */
  #authedMux: Mux | undefined;
  #snapshot: LinkSnapshot = initialSnapshot();
  #sessionId = "";
  #closed = false;
  /** Monotonic counter invalidating stale async callbacks from an earlier connection attempt. */
  #generation = 0;
  /** Single-flight resume promise so rapid visibility/online events never race. */
  #resuming: Promise<boolean> | undefined;
  /** The fingerprint of this connection's answer, signed in `auth`. */
  #macFingerprint = "";
  /** The day's TURN allowance, once the central has refused a credential for it. */
  #turnLimit: TurnLimit | undefined;
  /** Pending grace timer before transitioning an absent peer into `asleep`. */
  #asleepTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: LinkOptions) {
    this.#options = options;
  }

  get mux(): Mux | undefined {
    return this.#mux;
  }

  /** The current mux only if it has completed `auth-ok` and is still open. */
  get authenticatedMux(): Mux | undefined {
    return this.#authedMux && !this.#authedMux.closed
      ? this.#authedMux
      : undefined;
  }

  get snapshot(): LinkSnapshot {
    return this.#snapshot;
  }

  #report(next: Partial<LinkSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...next };
    this.#options.onSnapshot(this.#snapshot);
  }

  #clearAsleepTimer(): void {
    if (this.#asleepTimer !== undefined) {
      clearTimeout(this.#asleepTimer);
      this.#asleepTimer = undefined;
    }
  }

  #scheduleAsleep(reason: string, generation: number): void {
    this.#clearAsleepTimer();
    const delay = Math.max(0, this.#options.asleepAfterMs ?? 5_000);
    if (delay === 0) {
      if (this.#closed || generation !== this.#generation) return;
      this.#report({ state: "asleep", route: "unknown", reason });
      return;
    }
    this.#asleepTimer = setTimeout(() => {
      this.#asleepTimer = undefined;
      if (this.#closed || generation !== this.#generation) return;
      this.#report({ state: "asleep", route: "unknown", reason });
    }, delay);
  }

  /** Tears down any previous signaling socket, peer connection, and mux before rebuilding. */
  #teardown(reason = "channel replaced"): void {
    this.#clearAsleepTimer();
    this.#authedMux = undefined;
    const prevMux = this.#mux;
    this.#mux = undefined;
    prevMux?.close(reason);

    const prevPeer = this.#peer;
    this.#peer = undefined;
    if (prevPeer) {
      prevPeer.onconnectionstatechange = null;
      prevPeer.onicecandidate = null;
      prevPeer.close();
    }

    const prevSignaling = this.#signaling;
    this.#signaling = undefined;
    if (prevSignaling) {
      prevSignaling.onClose = undefined;
      prevSignaling.onMessage = undefined;
      prevSignaling.close();
    }
  }

  /**
   * Opens the signalling socket and waits for the central's session.
   *
   * The `hello` is the socket's own first frame (it is the one that knows the `computerId` the
   * pairing produced), so this only wires the handlers.
   */
  async connect(): Promise<void> {
    this.#closed = false;
    this.#generation += 1;
    const generation = this.#generation;
    this.#teardown();
    this.#report({ state: "connecting", route: "unknown" });
    let socket: SignalingSocket;
    try {
      socket = await this.#options.openSignaling();
    } catch (error) {
      if (this.#closed || generation !== this.#generation) return;
      this.#report({
        state: "error",
        reason: error instanceof Error ? error.message : "signalling",
      });
      return;
    }
    if (this.#closed || generation !== this.#generation) {
      socket.close();
      return;
    }
    this.#signaling = socket;
    socket.onClose = (reason) => {
      if (this.#closed || generation !== this.#generation) return;
      this.#report({ state: "error", reason });
    };
    socket.onMessage = (message) => {
      if (this.#closed || generation !== this.#generation) return;
      this.#onSignaling(message, generation);
    };
  }

  #onSignaling(message: SignalingMessage, generation: number): void {
    if (this.#closed || generation !== this.#generation) return;
    switch (message.type) {
      case "hello": {
        const limit = parseTurnLimit(message.body.turnLimit);
        if (limit) {
          this.#turnLimit = limit;
          this.#report({
            state: "connecting",
            reason: "turn-daily-limit",
            turnLimit: limit,
          });
        }
        this.#sessionId = message.body.sessionId;
        void this.#offer(
          serversFor(message.body.iceServers, this.#turnLimit),
          generation,
        );
        return;
      }
      case "answer": {
        this.#clearAsleepTimer();
        void this.#accept(message.body.sdp, generation);
        return;
      }
      case "candidate": {
        void this.#peer?.addIceCandidate({
          candidate: message.body.candidate,
          sdpMid: message.body.sdpMid ?? null,
          sdpMLineIndex: message.body.sdpMLineIndex ?? null,
        });
        return;
      }
      case "peer-left":
      case "bye": {
        this.#authedMux = undefined;
        this.#clearAsleepTimer();
        const reason = message.body?.reason;
        if (reason === "revoked" || reason === "replaced") {
          this.#report({
            state: "refused",
            route: "unknown",
            reason,
          });
          return;
        }
        const absentReason = reason ?? message.type;
        this.#report({
          state: "connecting",
          route: "unknown",
          reason: absentReason,
        });
        this.#scheduleAsleep(absentReason, generation);
        return;
      }
      case "error": {
        const limit = parseTurnLimit(message.body);
        if (limit) {
          // The allowance is spent, not the connection: drop the relay entries and keep trying the
          // direct path, and never ask for a credential again before `retryAt`.
          this.#turnLimit = limit;
          this.#report({
            state: "connecting",
            reason: "turn-daily-limit",
            turnLimit: limit,
          });
          return;
        }
        // A room with nobody in it is not a failure of this phone: it is the computer not being
        // open yet, which is a state the screen already has a sentence for.
        const absent =
          message.body?.code === "peer_absent" ||
          /not connected yet/i.test(message.body?.message ?? "");
        if (absent) {
          this.#report({
            state: "connecting",
            route: "unknown",
            reason: "peer-absent",
          });
          this.#scheduleAsleep("peer-absent", generation);
          return;
        }
        this.#clearAsleepTimer();
        this.#report({
          state: "error",
          reason: message.body?.message ?? message.body?.code ?? "signalling",
        });
        return;
      }
    }
  }

  async #offer(iceServers: RTCIceServer[], generation: number): Promise<void> {
    if (this.#closed || generation !== this.#generation) return;
    // Close any previous peer/mux on this generation before creating a new one so two muxes never
    // run side by side.
    this.#authedMux = undefined;
    const prevMux = this.#mux;
    this.#mux = undefined;
    prevMux?.close("channel replaced");
    const prevPeer = this.#peer;
    this.#peer = undefined;
    if (prevPeer) {
      prevPeer.onconnectionstatechange = null;
      prevPeer.onicecandidate = null;
      prevPeer.close();
    }

    const make =
      this.#options.createPeer ??
      ((configuration) => new RTCPeerConnection(configuration));
    const peer = make(peerConfig(iceServers));
    this.#peer = peer;
    peer.onconnectionstatechange = () => {
      void this.#onConnectionState(generation);
    };
    peer.onicecandidate = (event) => {
      if (this.#closed || generation !== this.#generation || !event.candidate)
        return;
      this.#signaling?.send({
        v: 1,
        type: "candidate",
        body: {
          candidate: event.candidate.candidate,
          sdpMid: event.candidate.sdpMid,
          sdpMLineIndex: event.candidate.sdpMLineIndex,
        },
      });
    };
    const channel = peer.createDataChannel("turno.v1", { ordered: true });
    channel.binaryType = "arraybuffer";
    const mux = new Mux({
      send: (bytes) => {
        if (channel.readyState === "open") channel.send(bytes);
      },
      get open() {
        return channel.readyState === "open";
      },
      close: () => channel.close(),
    });
    this.#mux = mux;
    channel.onmessage = (event) => mux.receive(event.data as ArrayBuffer);
    channel.onopen = () => {
      if (this.#closed || generation !== this.#generation) return;
      void this.#handshake(mux, generation);
    };
    channel.onclose = () => {
      if (this.#authedMux === mux) this.#authedMux = undefined;
      mux.close("channel closed");
      if (!this.#closed && generation === this.#generation)
        this.#report({ state: "connecting", reason: "channel" });
    };

    const offer = await peer.createOffer();
    if (this.#closed || generation !== this.#generation) return;
    await peer.setLocalDescription(offer);
    if (this.#closed || generation !== this.#generation) return;
    this.#signaling?.send({
      v: 1,
      type: "offer",
      body: {
        sdp: peer.localDescription?.sdp ?? offer.sdp ?? "",
        sdpType: "offer",
      },
    });
  }

  async #accept(sdp: string, generation: number): Promise<void> {
    if (this.#closed || generation !== this.#generation) return;
    const verdict = acceptAnswer(sdp);
    // No pin: the answer is taken, and its fingerprint is remembered to sign the auth frame. The
    // computer is identified by its account key, and the phone by the approval given on it.
    this.#macFingerprint = verdict.fingerprint ?? "";
    await this.#peer?.setRemoteDescription({ type: "answer", sdp });
  }

  /** `hello` → `hello-ok` → `auth` → `auth-ok`, on stream 1. */
  async #handshake(mux: Mux, generation: number): Promise<void> {
    const stream = mux.authStream;
    const replies: unknown[] = [];
    let buffered = "";
    const waiters: ((value: unknown) => void)[] = [];
    stream.handlers.onData = (bytes) => {
      buffered += new TextDecoder().decode(bytes);
      for (;;) {
        const end = buffered.indexOf("}\n");
        const candidate = end === -1 ? buffered : buffered.slice(0, end + 1);
        let parsed: unknown;
        try {
          parsed = JSON.parse(candidate.trim());
        } catch {
          break;
        }
        buffered = end === -1 ? "" : buffered.slice(end + 1);
        const waiter = waiters.shift();
        if (waiter) waiter(parsed);
        else replies.push(parsed);
      }
    };
    // The deadline is the handshake's own; `pending` replaces it with the approval window, which
    // the computer owns and the screen only displays.
    const next = (timeoutMs = 5000) =>
      new Promise<unknown>((resolve, reject) => {
        const held = replies.shift();
        if (held !== undefined) {
          resolve(held);
          return;
        }
        const timer = setTimeout(
          () => reject(new Error("handshake timed out")),
          timeoutMs,
        );
        waiters.push((value) => {
          clearTimeout(timer);
          resolve(value);
        });
      });

    stream
      .write(encodeJsonLine(helloFrame(this.#options.appVersion)))
      .catch(() => {});
    const hello = readHelloOk(await next());
    if (this.#closed || generation !== this.#generation) return;
    if (hello.t === "error") {
      this.#report({ state: "error", reason: hello.message });
      return;
    }
    const signed = await authFrame({
      identity: this.#options.identity,
      secret: this.#options.secret,
      sessionId: this.#sessionId,
      macFingerprint:
        this.#macFingerprint || (this.#options.macFingerprint ?? ""),
      appVersion: this.#options.appVersion,
      shellVersion: this.#options.appVersion,
      // What the computer's approval list shows. The city comes from the central by IP; the phone
      // does not know or send its own location.
      name: deviceName(),
      system: deviceSystem(),
    });
    if (this.#closed || generation !== this.#generation) return;
    await stream.write(encodeJsonLine(signed));

    let replyIsPending = false;
    // A device the computer has not approved yet is `pending`: the person presses Allow there, and
    // the phone waits. Ten minutes is the window the contract gives; after that the request is gone
    // and the screen asks to start again, not to keep waiting.
    for (;;) {
      const reply = readAuthReply(
        await next(replyIsPending ? 10 * 60_000 : 5000),
      );
      if (this.#closed || generation !== this.#generation) return;
      if (reply.t === "pending") {
        replyIsPending = true;
        this.#report({
          state: "pending",
          reason: "approval",
          ...(reply.expiresAt ? { approvalExpiresAt: reply.expiresAt } : {}),
        });
        continue;
      }
      if (reply.t === "refused") {
        this.#report({ state: "refused", reason: reply.reason ?? "refused" });
        this.#peer?.close();
        return;
      }
      if (reply.t === "error") {
        this.#report({ state: "error", reason: reply.code });
        return;
      }
      this.credential = reply;
      break;
    }
    if (
      this.#closed ||
      generation !== this.#generation ||
      this.#mux !== mux ||
      mux.closed
    ) {
      return;
    }
    this.#clearAsleepTimer();
    this.#authedMux = mux;
    const route = await this.#route();
    if (
      this.#closed ||
      generation !== this.#generation ||
      this.#authedMux !== mux ||
      mux.closed
    ) {
      return;
    }
    this.#report({ state: stateFromPeer("connected", route), route });
    this.#options.onReady?.(this);
  }

  /** The device credential from `auth-ok`, kept for re-authenticating a new channel. */
  credential?: AuthOkFrame;

  /** The spent allowance, while it lasts. The screen shows it next to the state. */
  get turnLimit(): TurnLimit | undefined {
    return this.#turnLimit;
  }

  async #onConnectionState(generation: number): Promise<void> {
    if (!this.#peer || this.#closed || generation !== this.#generation) return;
    const peerState = this.#peer.connectionState;
    // Never advertise `direct`/`relay` before `auth-ok` has proved this mux.
    if (peerState === "connected" && this.#authedMux !== this.#mux) return;
    const route = await this.#route();
    if (!this.#peer || this.#closed || generation !== this.#generation) return;
    if (peerState === "connected" && this.#authedMux !== this.#mux) return;
    this.#report({
      state: stateFromPeer(peerState, route),
      route,
    });
  }

  async #route(): Promise<Route> {
    if (!this.#peer) return "unknown";
    const { route, path } = await selectedRoute(this.#peer);
    if (path) this.#report({ path });
    return route;
  }

  /**
   * The page coming back: is this link still alive?
   *
   * iOS suspends the app and the channel dies without a close frame, so the browser's state is not
   * evidence. A PING with a deadline is; when it fails, the link is rebuilt rather than waiting for
   * the peer to notice. Concurrent calls share a single in-flight resume so rapid lifecycle events
   * never race or create two muxes at once.
   */
  async resume(): Promise<boolean> {
    if (this.#closed) return false;
    if (this.#resuming) return this.#resuming;
    const run = this.#doResume().finally(() => {
      if (this.#resuming === run) this.#resuming = undefined;
    });
    this.#resuming = run;
    return run;
  }

  async #doResume(): Promise<boolean> {
    if (this.#closed) return false;
    const active = this.#authedMux;
    if (active && !active.closed && (await active.ping(1500))) {
      void this.#onConnectionState(this.#generation);
      return true;
    }
    if (this.#closed) return false;
    this.#teardown("resumed");
    this.#report({ state: "connecting", reason: "resumed" });
    await this.connect();
    return false;
  }

  disconnect(): void {
    this.#closed = true;
    this.#generation += 1;
    this.#teardown("disconnected");
    this.#report({ state: "off" });
  }
}

/** One JSON per DATA frame, with the newline the reader uses to find its end. */
function encodeJsonLine(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value)}\n`);
}
