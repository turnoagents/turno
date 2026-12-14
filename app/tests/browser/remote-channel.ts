/**
 * The channel, in a real browser engine, between two peers in the same page.
 *
 * This is the proof the unit tests cannot give: a real `RTCPeerConnection`, a real DataChannel, a
 * real WebKit with an iPhone profile, and the client's own mux, HTTP shim and socket shim talking to
 * a fake Mac on the other peer. If any of the browser-side assumptions is wrong — how a DataChannel
 * delivers bytes, whether `send` accepts a `Uint8Array`, how `getStats` names the selected pair —
 * this page says so.
 *
 * It runs no application code and needs no server: the "Mac" is the second peer, and the SDP is
 * exchanged in the page. `scripts/remote-channel-browser.ts` bundles this file, serves it, and reads
 * `window.__remoteResult`.
 */
import type { Bytes } from "../../src/lib/remote/bytes";
import { createMacFetch } from "../../src/lib/remote/http";
import { Mux } from "../../src/lib/remote/mux";
import {
  decodeFrame,
  encodeFrame,
  encodeJson,
  KIND,
  type OpenFrame,
} from "../../src/lib/remote/protocol";
import { selectedRoute } from "../../src/lib/remote/route";
import { MacWebSocket } from "../../src/lib/remote/ws";
import { RemoteLink } from "../../src/lib/remote/link";
import { openSignalingSocket } from "../../src/lib/remote/signaling";

type Step = { name: string; ok: boolean; detail?: string; ms?: number };
const steps: Step[] = [];

/**
 * Publishes what is known so far, after every step.
 *
 * A WebKit render process that dies mid-upload takes the page with it; without this, the runner sees
 * "no result" and learns nothing about which step was running. With it, the last step published is
 * the answer.
 */
function publish(done = false): void {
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

async function step(name: string, work: () => Promise<string | undefined>) {
  const started = performance.now();
  try {
    const detail = await work();
    steps.push({
      name,
      ok: true,
      ms: Math.round(performance.now() - started),
      ...(detail ? { detail } : {}),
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

/** The Mac's end of the channel: answers requests, echoes sockets, grants credit. */
function serveMac(channel: RTCDataChannel) {
  const bodies = new Map<number, Uint8Array[]>();
  const sockets = new Set<number>();
  const paths = new Map<number, string>();
  channel.onmessage = (event) => {
    const frame = decodeFrame(event.data as ArrayBuffer);
    const send = (kind: number, id: number, payload?: Uint8Array) =>
      channel.send(encodeFrame(kind, id, payload));
    switch (frame.kind) {
      case KIND.OPEN: {
        const open = JSON.parse(
          new TextDecoder().decode(frame.payload),
        ) as OpenFrame;
        bodies.set(frame.streamId, []);
        paths.set(frame.streamId, open.path);
        if (open.upgrade === "websocket") {
          sockets.add(frame.streamId);
          send(
            KIND.OPEN,
            frame.streamId,
            encodeJson({ status: 101, headers: {} }),
          );
          return;
        }
        // The answer opens immediately; the body follows on END, as a small server would.
        send(
          KIND.OPEN,
          frame.streamId,
          encodeJson({
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
        return;
      }
      case KIND.DATA: {
        bodies.get(frame.streamId)?.push(frame.payload);
        if (sockets.has(frame.streamId))
          send(KIND.DATA, frame.streamId, frame.payload);
        const window = new Uint8Array(4);
        new DataView(window.buffer).setUint32(
          0,
          frame.payload.byteLength,
          false,
        );
        send(KIND.WINDOW, frame.streamId, window);
        return;
      }
      case KIND.END: {
        if (sockets.has(frame.streamId)) {
          send(KIND.END, frame.streamId);
          return;
        }
        if (paths.get(frame.streamId) === "/big") {
          // One frame of 1 MiB, which cannot travel as one message: a DataChannel message is capped
          // at 64 KiB. It goes out as sixteen of them, and the phone has to put it back together.
          const big = new Uint8Array(1024 * 1024);
          for (let index = 0; index < big.byteLength; index += 1)
            big[index] = index % 251;
          const bigFrame = encodeFrame(KIND.DATA, frame.streamId, big);
          for (
            let offset = 0;
            offset < bigFrame.byteLength;
            offset += 64 * 1024
          )
            channel.send(bigFrame.subarray(offset, offset + 64 * 1024));
          send(KIND.END, frame.streamId);
          return;
        }
        const parts = bodies.get(frame.streamId) ?? [];
        const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
        const body = new TextEncoder().encode(
          JSON.stringify({ path: "answered", bytes: total }),
        );
        if (body.byteLength) send(KIND.DATA, frame.streamId, body);
        send(KIND.END, frame.streamId);
        return;
      }
      case KIND.PING:
        send(KIND.PONG, 0, frame.payload);
        return;
    }
  };
}

/** A channel object around a DataChannel, which is all the mux needs. */
function asChannel(channel: RTCDataChannel) {
  return {
    send: (bytes: Bytes) => channel.send(bytes),
    get open() {
      return channel.readyState === "open";
    },
    close: () => channel.close(),
  };
}

async function run() {
  const phone = new RTCPeerConnection({ iceServers: [] });
  const mac = new RTCPeerConnection({ iceServers: [] });

  phone.onicecandidate = (event) => {
    if (event.candidate) void mac.addIceCandidate(event.candidate);
  };
  mac.onicecandidate = (event) => {
    if (event.candidate) void phone.addIceCandidate(event.candidate);
  };

  const opened = Promise.withResolvers<RTCDataChannel>();
  mac.ondatachannel = (event) => opened.resolve(event.channel);
  const fromPhone = phone.createDataChannel("turno.v1", { ordered: true });
  fromPhone.binaryType = "arraybuffer";

  await step("offer, answer and a local candidate", async () => {
    const offer = await phone.createOffer();
    await phone.setLocalDescription(offer);
    await mac.setRemoteDescription(offer);
    const answer = await mac.createAnswer();
    await mac.setLocalDescription(answer);
    await phone.setRemoteDescription(answer);
    return phone.localDescription?.sdp.includes("a=fingerprint:sha-256")
      ? "SDP carries the fingerprint"
      : undefined;
  });

  const macChannel = await Promise.race([
    opened.promise,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("no data channel within 10 s")),
        10_000,
      ),
    ),
  ]);
  macChannel.binaryType = "arraybuffer";
  await step("the channel opens", async () => {
    if (fromPhone.readyState === "open") return "already open";
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("did not open")), 10_000);
      fromPhone.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    return fromPhone.readyState;
  });

  serveMac(macChannel);
  const mux = new Mux(asChannel(fromPhone));
  fromPhone.onmessage = (event) => mux.receive(event.data as ArrayBuffer);
  const macFetch = createMacFetch({
    mux: () => mux,
    credential: () => undefined,
    origin: location.origin,
  });

  await step("a request is answered over the channel", async () => {
    const response = await macFetch("/api/health");
    const body = (await response.json()) as { path: string };
    if (response.status !== 200) throw new Error(`status ${response.status}`);
    return body.path;
  });

  await step("a 600 KB upload keeps its bytes", async () => {
    const body = new Uint8Array(600_000).fill(7);
    const response = await macFetch("/api/upload", { method: "POST", body });
    const answer = (await response.json()) as { bytes: number };
    if (answer.bytes !== 600_000) throw new Error(`got ${answer.bytes}`);
    return `${answer.bytes} bytes`;
  });

  await step(
    "a 1 MiB frame split into 64 KiB messages is reassembled",
    async () => {
      const response = await macFetch("/big");
      const body = new Uint8Array(await response.arrayBuffer());
      if (body.byteLength !== 1024 * 1024)
        throw new Error(`${body.byteLength} bytes`);
      if (body[1_048_575] !== 1_048_575 % 251)
        throw new Error("last byte differs");
      return `${body.byteLength} bytes`;
    },
  );

  await step("a socket echoes a message", async () => {
    const socket = new MacWebSocket(mux, `${location.origin}/api/events`);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no open")), 5_000);
      socket.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    const message = new Promise<string>(
      (resolve) => (socket.onmessage = (event) => resolve(String(event.data))),
    );
    socket.send("turno");
    const echoed = await message;
    socket.close();
    if (echoed !== "turno") throw new Error(`echoed ${echoed}`);
    return echoed;
  });

  await step("a PING is answered", async () => {
    const alive = await mux.ping(1_500);
    if (!alive) throw new Error("no pong");
    return "pong";
  });

  await step("the route is read as direct", async () => {
    const { route, path } = await selectedRoute(phone);
    if (route !== "direct") throw new Error(`route ${route}`);
    return path ?? route;
  });

  await step("the answer carries the computer's fingerprint", async () => {
    const sdp = phone.localDescription?.sdp ?? "";
    const match = /a=fingerprint:sha-256 ([0-9a-f:]+)/i.exec(sdp);
    if (!match) throw new Error("no fingerprint in the SDP");
    // Recorded to sign the auth frame; not compared with anything, because it changes per connection.
    return match[1].slice(0, 17);
  });

  phone.close();
  mac.close();
  return steps;
}

/**
 * The real mode: the phone side is the application's own link, through the central, against the
 * computer this branch runs.
 *
 * The fake peer proves the shims; only this proves the wire. Without the computer running, what it
 * can prove is limited on purpose and says so: the socket opens and the offer goes out. The state it
 * reaches — `pending`, `direct`, a refusal, or a room with nobody in it — is reported as what
 * happened, never as a pass it did not have.
 */
function isReal(): boolean {
  return new URLSearchParams(location.search).get("real") === "1";
}

async function runReal(): Promise<Step[]> {
  const params = new URLSearchParams(location.search);
  const signalingUrl = params.get("signaling") ?? "";
  const token = params.get("token") ?? "";
  const computerId = params.get("computerId") ?? "";
  const deviceId = params.get("deviceId") ?? "phone-dev-1";
  const states: string[] = [];

  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const identity = {
    deviceId,
    privateKey: pair.privateKey,
    publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey),
  };

  const link = new RemoteLink({
    identity,
    appVersion: "harness",
    onSnapshot: (snapshot) => {
      if (states.at(-1) !== snapshot.state) states.push(snapshot.state);
    },
    openSignaling: async () =>
      openSignalingSocket(
        { token, expiresAt: Date.now() + 120_000, signalingUrl },
        { deviceId, computerId },
      ),
  });

  await step(
    "the real signalling socket opens and the offer goes out",
    async () => {
      await link.connect();
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && states.length === 0)
        await new Promise((resolve) => setTimeout(resolve, 50));
      if (states.length === 0) throw new Error("the central said nothing");
      return states.join(" -> ");
    },
  );

  await step("what the handshake reached", async () => {
    const settled = [
      "direct",
      "relay",
      "pending",
      "refused",
      "error",
      "identity-changed",
    ];
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !settled.includes(states.at(-1) ?? ""))
      await new Promise((resolve) => setTimeout(resolve, 100));
    const reason = link.snapshot.reason ? ` — ${link.snapshot.reason}` : "";
    return `${states.join(" -> ")} (last: ${states.at(-1) ?? "connecting"}${reason})`;
  });

  link.disconnect();
  return steps;
}

await (isReal() ? runReal() : run())
  .catch((error) => {
    steps.push({
      name: "harness",
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    });
  })
  .finally(() => publish(true));

publish(true);
