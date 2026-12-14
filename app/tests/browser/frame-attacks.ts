/**
 * The frame-level attacks against the computer's real `link.rs`.
 *
 * The page does not use `RemoteLink`: it opens the same WebRTC channel and the same binary mux, but
 * writes the `hello`/`auth` lines itself. That is the only way to prove what the computer does with
 * a malformed `pubKey`, a wrong `sig`, a reused session or a repeated nonce — a typed client would
 * synthesize a valid frame before the computer ever saw the attack.
 *
 * Test-only. The proof server, the central and the Rust example are the real ones; the phone is this
 * page in WebKit.
 */
import {
  type Bytes,
  joined,
  randomBytes,
  toBase64Url,
} from "../../src/lib/remote/bytes";
import {
  acceptAnswer,
  peerConfig,
  type SignalingMessage,
} from "../../src/lib/remote/link";
import { Mux } from "../../src/lib/remote/mux";
import { openSignalingSocket } from "../../src/lib/remote/signaling";

type Step = {
  name: string;
  ok: boolean;
  detail?: string;
  ms?: number;
  data?: unknown;
};
const steps: Step[] = [];

type FrameLine = Record<string, unknown>;
type Timing = { near: number[]; wrong: number[]; connections: number[] };
const timing: Timing = { near: [], wrong: [], connections: [] };

function publish(done = false): void {
  (
    window as unknown as {
      __remoteResult: unknown;
      __frameTiming: Timing;
    }
  ).__frameTiming = timing;
  (window as unknown as { __remoteResult: unknown }).__remoteResult = {
    done,
    ok: steps.every((entry) => entry.ok),
    steps,
    userAgent: navigator.userAgent,
    standalone:
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as unknown as { standalone?: boolean }).standalone === true,
  };
}

async function step(
  name: string,
  work: () => Promise<string | undefined>,
  data?: () => unknown,
) {
  const started = performance.now();
  try {
    const detail = await work();
    steps.push({
      name,
      ok: true,
      ms: Math.round(performance.now() - started),
      ...(detail ? { detail } : {}),
      ...(data ? { data: data() } : {}),
    });
  } catch (error) {
    steps.push({
      name,
      ok: false,
      ms: Math.round(performance.now() - started),
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  publish();
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function encodeLine(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value)}\n`);
}

function asChannel(channel: RTCDataChannel) {
  return {
    send: (bytes: Bytes) => channel.send(bytes),
    get open() {
      return channel.readyState === "open";
    },
    close: () => channel.close(),
  };
}

type Lines = {
  send: (value: unknown) => Promise<void>;
  next: (timeoutMs?: number) => Promise<FrameLine>;
  received: () => FrameLine[];
  closed: () => string | null;
};

/** JSON lines on stream 1, and a reader that never loses a line already on the wire. */
function lineReader(mux: Mux): Lines {
  const queue: FrameLine[] = [];
  const waiters: Array<{
    resolve: (line: FrameLine) => void;
    reject: (error: Error) => void;
    timer: number;
  }> = [];
  let buffer = "";
  let closed: string | null = null;
  const stream = mux.authStream;

  const deliver = (line: FrameLine) => {
    const waiter = waiters.shift();
    if (waiter) {
      window.clearTimeout(waiter.timer);
      waiter.resolve(line);
    } else queue.push(line);
  };
  const close = (reason: string) => {
    if (closed) return;
    closed = reason;
    for (const waiter of waiters.splice(0)) {
      window.clearTimeout(waiter.timer);
      waiter.reject(
        new Error(`the channel closed before an answer: ${reason}`),
      );
    }
  };

  stream.handlers.onData = (bytes) => {
    buffer += new TextDecoder().decode(bytes);
    for (;;) {
      const end = buffer.indexOf("\n");
      if (end === -1) return;
      const text = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!text) continue;
      try {
        deliver(JSON.parse(text) as FrameLine);
      } catch {
        close("the computer sent a line that is not JSON");
        return;
      }
    }
  };
  stream.handlers.onEnd = () => close("the computer ended the auth stream");
  stream.handlers.onReset = (payload) => {
    let reason = "reset";
    try {
      const parsed = JSON.parse(new TextDecoder().decode(payload)) as {
        code?: unknown;
      };
      if (typeof parsed.code === "string") reason = parsed.code;
    } catch {
      // The reset's own payload is not a sentence; the closed reason stays generic.
    }
    close(reason);
  };

  return {
    async send(value) {
      if (closed) throw new Error(`the auth stream is closed: ${closed}`);
      await stream.write(encodeLine(value));
    },
    next(timeoutMs = 5_000) {
      const held = queue.shift();
      if (held) return Promise.resolve(held);
      if (closed) return Promise.reject(new Error(`no answer: ${closed}`));
      return new Promise<FrameLine>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          const index = waiters.findIndex((entry) => entry.timer === timer);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error(`no answer within ${timeoutMs} ms`));
        }, timeoutMs);
        waiters.push({ resolve, reject, timer });
      });
    },
    received: () => queue,
    closed: () => closed,
  };
}

type Raw = {
  mux: Mux;
  lines: Lines;
  sessionId: string;
  mac: string;
  close: () => void;
};

type Key = { privateKey: CryptoKey; publicKey: JsonWebKey };

async function makeKey(curve: "P-256" | "P-384" = "P-256"): Promise<Key> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: curve },
    false,
    ["sign", "verify"],
  );
  return {
    privateKey: pair.privateKey,
    publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey),
  };
}

/** The bytes the app signs; `signedSession` is where a replay uses another session. */
async function authFrame(input: {
  key: Key;
  deviceId: string;
  sessionId: string;
  mac: string;
  nonce?: string;
  signedSession?: string;
  signature?: string;
  pubKey?: unknown;
  noSignature?: boolean;
}): Promise<Record<string, unknown>> {
  const nonce = input.nonce ?? toBase64Url(randomBytes(16));
  const signed = joined(
    "turno-auth-v1",
    input.signedSession ?? input.sessionId,
    nonce,
    input.mac,
  );
  const signature =
    input.signature ??
    toBase64Url(
      new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          input.key.privateKey,
          signed,
        ),
      ),
    );
  const frame: Record<string, unknown> = {
    t: "auth",
    deviceId: input.deviceId,
    pubKey: input.pubKey ?? input.key.publicKey,
    nonce,
    sig: signature,
    protocol: 1,
    appVersion: "frame-attack",
    shellVersion: "frame-attack",
  };
  if (input.noSignature) delete frame.sig;
  return frame;
}

/**
 * A raw phone: the central's offer/answer, the real WebRTC channel and the real mux. No `authFrame`
 * is sent by the link; the caller writes every auth line below.
 */
async function connectRaw(input: {
  token: string;
  deviceId: string;
  computerId: string;
  signalingUrl: string;
}): Promise<Raw> {
  const socket = await openSignalingSocket(
    {
      token: input.token,
      expiresAt: Date.now() + 120_000,
      signalingUrl: input.signalingUrl,
    },
    { deviceId: input.deviceId, computerId: input.computerId },
  );
  const opened = Promise.withResolvers<Raw>();
  let sessionId = "";
  let mac = "";
  let peer: RTCPeerConnection | undefined;
  let mux: Mux | undefined;
  let socketClosed = "";
  const timer = window.setTimeout(
    () => opened.reject(new Error("no data channel within 15 s")),
    15_000,
  );

  const fail = (error: Error) => {
    window.clearTimeout(timer);
    opened.reject(error);
  };

  socket.onMessage = (incoming: SignalingMessage) => {
    void (async () => {
      try {
        if (incoming.type === "hello") {
          sessionId = incoming.body.sessionId;
          peer = new RTCPeerConnection(
            peerConfig(incoming.body.iceServers ?? []),
          );
          peer.onicecandidate = (event) => {
            if (!event.candidate) return;
            socket.send({
              v: 1,
              type: "candidate",
              body: {
                candidate: event.candidate.candidate,
                sdpMid: event.candidate.sdpMid,
                sdpMLineIndex: event.candidate.sdpMLineIndex,
              },
            });
          };
          const channel = peer.createDataChannel("turno.v1", {
            ordered: true,
          });
          channel.binaryType = "arraybuffer";
          channel.onmessage = (event) =>
            mux?.receive(event.data as ArrayBuffer);
          channel.onopen = () => {
            mux = new Mux(asChannel(channel));
            channel.onmessage = (event) =>
              mux?.receive(event.data as ArrayBuffer);
            const lines = lineReader(mux);
            window.clearTimeout(timer);
            opened.resolve({
              mux,
              lines,
              sessionId,
              mac,
              close: () => {
                try {
                  peer?.close();
                } finally {
                  socket.close();
                }
              },
            });
          };
          const offer = await peer.createOffer();
          await peer.setLocalDescription(offer);
          socket.send({
            v: 1,
            type: "offer",
            body: {
              sdp: peer.localDescription?.sdp ?? offer.sdp ?? "",
              sdpType: "offer",
            },
          });
          return;
        }
        if (incoming.type === "answer") {
          mac = acceptAnswer(incoming.body.sdp).fingerprint ?? "";
          await peer?.setRemoteDescription({
            type: "answer",
            sdp: incoming.body.sdp,
          });
          return;
        }
        if (incoming.type === "candidate") {
          await peer?.addIceCandidate(incoming.body);
          return;
        }
        if (incoming.type === "peer-left" || incoming.type === "bye") {
          socketClosed = incoming.body?.reason ?? incoming.type;
          if (mux) mux.close(socketClosed);
          else fail(new Error(`the room ended: ${socketClosed}`));
          return;
        }
        if (incoming.type === "error") {
          fail(
            new Error(
              `the central refused: ${incoming.body?.code ?? "error"} ${incoming.body?.message ?? ""}`,
            ),
          );
        }
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  };
  socket.onClose = (reason) => {
    socketClosed = reason;
    if (mux) mux.close(reason);
    else fail(new Error(`the signalling socket closed: ${reason}`));
  };

  return await Promise.race([
    opened.promise,
    sleep(15_000).then(() => {
      throw new Error(`no raw connection (${socketClosed || "timeout"})`);
    }),
  ]);
}

async function waitForLine(
  lines: Lines,
  expected: string,
  timeoutMs = 10_000,
): Promise<FrameLine> {
  let last: FrameLine | undefined;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const line = await lines.next(Math.max(1, deadline - Date.now()));
    last = line;
    if (line.t === expected) return line;
    if (line.t === "refused" || line.t === "error")
      throw new Error(
        `expected ${expected}, got ${JSON.stringify(line)} (last: ${JSON.stringify(last)})`,
      );
  }
  throw new Error(
    `no ${expected} within ${timeoutMs} ms (last: ${JSON.stringify(last)})`,
  );
}

async function run(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const signalingUrl = params.get("signaling") ?? "";
  const computerId = params.get("computerId") ?? "";
  const tokenA = params.get("tokenA") ?? "";
  const tokenBad = params.get("tokenBad") ?? "";
  const tokenRevoked = params.get("tokenRevoked") ?? "";
  const tokenRace = params.get("tokenRace") ?? "";
  const timingTokens = JSON.parse(
    params.get("timingTokens") ?? "[]",
  ) as string[];
  const deviceA = "attack-a";
  const deviceBad = "attack-bad";
  const deviceRevoked = "attack-revoked";
  const deviceRace = "attack-race";
  const deviceTiming = "attack-timing";

  const open = async (token: string, deviceId: string): Promise<Raw> => {
    // The Rust example restarts its one-channel loop between attacks; the central can answer
    // `peer_absent` for a beat. Retry the whole raw connection, not the auth frame.
    let last: unknown;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        return await connectRaw({
          token,
          deviceId,
          computerId,
          signalingUrl,
        });
      } catch (error) {
        last = error;
        await sleep(250);
      }
    }
    throw last instanceof Error ? last : new Error(String(last));
  };

  await step(
    "1. new key on an approved device goes pending, then auth-ok",
    async () => {
      const raw = await open(tokenA, deviceA);
      try {
        const key = await makeKey();
        const frame = await authFrame({
          key,
          deviceId: deviceA,
          sessionId: raw.sessionId,
          mac: raw.mac,
        });
        await raw.lines.send(frame);
        const pending = await waitForLine(raw.lines, "pending", 30_000);
        const ok = await waitForLine(raw.lines, "auth-ok", 60_000);
        // The same nonce again on the same channel: the computer must refuse it, not approve twice.
        await raw.lines.send(frame);
        const refused = await waitForLine(raw.lines, "refused", 5_000);
        return `pending=${JSON.stringify(pending)}; auth-ok=${JSON.stringify(ok)}; replay=${JSON.stringify(refused)}`;
      } finally {
        raw.close();
      }
    },
  );

  const badCases: Array<{
    name: string;
    build: (sessionId: string, mac: string) => Promise<Record<string, unknown>>;
  }> = [
    {
      name: "2a. signature from another session is refused",
      build: async (sessionId, mac) => {
        const key = await makeKey();
        return authFrame({
          key,
          deviceId: deviceBad,
          sessionId,
          mac,
          signedSession: "another-session",
        });
      },
    },
    {
      name: "2b. JWK off the P-256 curve is refused",
      build: async (sessionId, mac) => {
        const key = await makeKey("P-384");
        return authFrame({
          key,
          deviceId: deviceBad,
          sessionId,
          mac,
          signature: toBase64Url(randomBytes(64)),
        });
      },
    },
    {
      name: "2c. pubKey as a string is not a JWK and is refused",
      build: async (sessionId, mac) => {
        const key = await makeKey();
        return authFrame({
          key,
          deviceId: deviceBad,
          sessionId,
          mac,
          pubKey: "not-a-jwk",
        });
      },
    },
    {
      name: "2d. frame without sig is refused",
      build: async (sessionId, mac) => {
        const key = await makeKey();
        return authFrame({
          key,
          deviceId: deviceBad,
          sessionId,
          mac,
          noSignature: true,
        });
      },
    },
  ];

  for (const attack of badCases) {
    await step(attack.name, async () => {
      let last: unknown;
      // The computer restarts its one-channel loop between cases; a channel that closes before
      // the refusal is a reconnect race, so retry the whole malformed frame, never a valid one.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        let raw: Raw | undefined;
        try {
          raw = await open(tokenBad, deviceBad);
          const frame = await attack.build(raw.sessionId, raw.mac);
          await raw.lines.send(frame);
          const refused = await waitForLine(raw.lines, "refused", 8_000);
          await sleep(100);
          return JSON.stringify(refused);
        } catch (error) {
          last = error;
          await sleep(150);
        } finally {
          raw?.close();
        }
      }
      throw last instanceof Error ? last : new Error(String(last));
    });
  }

  await step(
    "3. revoked device with a new key is refused revoked",
    async () => {
      const raw = await open(tokenRevoked, deviceRevoked);
      try {
        const key = await makeKey();
        const frame = await authFrame({
          key,
          deviceId: deviceRevoked,
          sessionId: raw.sessionId,
          mac: raw.mac,
        });
        await raw.lines.send(frame);
        const refused = await waitForLine(raw.lines, "refused", 8_000);
        if (refused.reason !== "revoked")
          throw new Error(`expected revoked, got ${JSON.stringify(refused)}`);
        return JSON.stringify(refused);
      } finally {
        raw.close();
      }
    },
  );

  const nearKey = await makeKey();
  const timingAttempt = async (
    token: string,
    attack: "near" | "wrong",
  ): Promise<number> => {
    let last: unknown;
    // The computer restarts its one-channel loop between attempts; a channel that closes before
    // the auth answer is a reconnect race, not a signature verdict. Retry the whole attempt and
    // count only a real `refused`.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const connectStarted = performance.now();
      let raw: Raw | undefined;
      try {
        raw = await open(token, deviceTiming);
        const frame =
          attack === "near"
            ? await authFrame({
                key: nearKey,
                deviceId: deviceTiming,
                sessionId: raw.sessionId,
                mac: raw.mac,
                signedSession: "another-session",
              })
            : await authFrame({
                key: nearKey,
                deviceId: deviceTiming,
                sessionId: raw.sessionId,
                mac: raw.mac,
                signature: toBase64Url(randomBytes(64)),
              });
        timing.connections.push(Math.round(performance.now() - connectStarted));
        const started = performance.now();
        await raw.lines.send(frame);
        const refused = await waitForLine(raw.lines, "refused", 8_000);
        if (refused.t !== "refused") throw new Error("not refused");
        return Math.round(performance.now() - started);
      } catch (error) {
        last = error;
        await sleep(150);
      } finally {
        raw?.close();
      }
    }
    throw last instanceof Error ? last : new Error(String(last));
  };

  await step(
    "4. 200 signature attempts: near-correct vs fully wrong",
    async () => {
      for (let index = 0; index < 100; index += 1) {
        const token =
          timingTokens[Math.floor(index / 20) % timingTokens.length] ?? "";
        timing.near.push(await timingAttempt(token, "near"));
      }
      for (let index = 0; index < 100; index += 1) {
        const token =
          timingTokens[Math.floor(index / 20) % timingTokens.length] ?? "";
        timing.wrong.push(await timingAttempt(token, "wrong"));
      }
      const stats = (values: number[]) => {
        const mean =
          values.reduce((sum, value) => sum + value, 0) / values.length;
        const variance =
          values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
          values.length;
        return {
          mean: Number(mean.toFixed(2)),
          stddev: Number(Math.sqrt(variance).toFixed(2)),
        };
      };
      return JSON.stringify({
        near: stats(timing.near),
        wrong: stats(timing.wrong),
        connection: stats(timing.connections),
      });
    },
    () => ({
      near: timing.near,
      wrong: timing.wrong,
      connections: timing.connections,
    }),
  );

  await step(
    "5. two simultaneous connections with one id authenticate at most once",
    async () => {
      // The 200 timing attempts leave the one-channel computer loop at an arbitrary point. Tell
      // the driver to restart it, then race two fresh connections with different keys.
      (window as unknown as { __frameRace?: boolean }).__frameRace = true;
      // The driver restarts the one-channel computer here; four seconds covers the kill, the
      // process start and its COMPUTER-READY line before either contender offers.
      await sleep(4_000);
      const freshRaceToken =
        (window as unknown as { __raceToken?: string }).__raceToken ??
        tokenRace;
      // The central keeps one phone per room and replaces the previous socket. Open the first,
      // let it be the incumbent, then open the second; the second is the live contender. Both
      // send auth, and only the live one can be approved.
      const first = await open(freshRaceToken, deviceRace);
      await sleep(250);
      const second = await open(freshRaceToken, deviceRace).catch(
        () => undefined,
      );
      const raws = second ? [first, second] : [first];
      try {
        const frames = await Promise.all(
          raws.map(async (raw) =>
            authFrame({
              key: await makeKey(),
              deviceId: deviceRace,
              sessionId: raw.sessionId,
              mac: raw.mac,
            }),
          ),
        );
        await Promise.allSettled(
          raws.map((raw, index) => raw.lines.send(frames[index])),
        );
        // The driver approves the pending key while the page waits.
        await sleep(3_000);
        const authOk = raws
          .flatMap((raw) => raw.lines.received())
          .filter((line) => line.t === "auth-ok");
        if (authOk.length > 1)
          throw new Error(
            `both connections authenticated: ${JSON.stringify(authOk)}`,
          );
        return `channels=${raws.length}; auth-ok=${authOk.length}; ${raws
          .map(
            (raw, index) => `${index}:${JSON.stringify(raw.lines.received())}`,
          )
          .join("; ")}`;
      } finally {
        for (const raw of raws) raw.close();
      }
    },
  );

  publish(true);
}

await run()
  .catch((error) => {
    steps.push({ name: "harness", ok: false, detail: message(error) });
  })
  .finally(() => {
    const current = (
      window as unknown as { __remoteResult?: { done?: boolean } }
    ).__remoteResult;
    if (!current?.done) publish(true);
  });
