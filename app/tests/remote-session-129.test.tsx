import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { RemoteLinkStatus } from "@/components/remote/link-pill";
import i18n from "@/i18n";
import { startRemote } from "@/lib/remote/boot";
import { createMacFetch } from "@/lib/remote/http";
import { loadIdentity, memoryStore } from "@/lib/remote/identity";
import { installRemoteTransport, remoteTransport } from "@/lib/remote/install";
import {
  RemoteLink,
  type SignalingMessage,
  type SignalingSocket,
} from "@/lib/remote/link";
import {
  AUTH_STREAM,
  encodeFrame,
  FrameReader,
  KIND,
  LIMITS,
} from "@/lib/remote/protocol";
import {
  attachRemoteLifecycle,
  clearRemoteSession,
  resumeRemoteSession,
  setRemoteSession,
  updateRemoteSnapshot,
} from "@/lib/remote/session";
import { memoryTrustStore } from "@/lib/remote/trust";
import {
  channelPair,
  clientOn,
  FakeMac,
  settle,
  TestChannel,
} from "./remote/fake-mac";
import { settleReactWork } from "./settle-react-work";

await i18n.changeLanguage("en");
let domRegistered = false;

function ensureDom() {
  if (!domRegistered) {
    GlobalRegistrator.register({ url: "http://localhost/" });
    domRegistered = true;
  }
}

afterEach(() => {
  if (domRegistered) cleanup();
  clearRemoteSession();
  remoteTransport()?.uninstall();
});

afterAll(async () => {
  if (domRegistered) {
    await settleReactWork();
    await GlobalRegistrator.unregister();
    domRegistered = false;
  }
});

type FakeDataChannel = {
  readyState: string;
  binaryType: string;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  send: (bytes: Uint8Array) => void;
  close: () => void;
  drop: () => void;
  deliver: (bytes: Uint8Array) => void;
};

/**
 * Full-duplex fake peer that completes `hello -> hello-ok -> auth -> auth-ok` on stream 1 and
 * answers HTTP/WebSocket streams through `FakeMac` on streams >= 2.
 */
class AuthingFakePeer {
  onconnectionstatechange: (() => void) | null = null;
  onicecandidate: ((event: { candidate: null }) => void) | null = null;
  connectionState: RTCPeerConnectionState = "new";
  localDescription = {
    sdp: "v=0\r\na=fingerprint:sha-256 aa:bb:cc\r\n",
    type: "offer",
  };
  closed = false;
  channel!: FakeDataChannel;
  mac!: FakeMac;
  readonly tag: string;
  readonly autoAuth: boolean;
  readonly respondToPing: boolean;
  #authGate: (() => void) | undefined;

  constructor(
    tag: string,
    options: { autoAuth?: boolean; respondToPing?: boolean } = {},
  ) {
    this.tag = tag;
    this.autoAuth = options.autoAuth ?? true;
    this.respondToPing = options.respondToPing ?? true;
  }

  approveNow(): void {
    this.#authGate?.();
    this.#authGate = undefined;
  }

  createDataChannel(): FakeDataChannel {
    const reader = new FrameReader();
    const macChannel = new TestChannel();
    macChannel.send = (bytes) => {
      queueMicrotask(() => {
        if (this.channel.readyState === "open") {
          this.channel.deliver(bytes);
        }
      });
    };
    const macHandlers = new FakeMac(macChannel, (open) => ({
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ peer: this.tag, path: open.path }),
    }));
    this.mac = macHandlers;

    const sendAuthJson = (value: unknown) => {
      const payload = new TextEncoder().encode(`${JSON.stringify(value)}\n`);
      this.channel.deliver(encodeFrame(KIND.DATA, AUTH_STREAM, payload));
    };

    const channel: FakeDataChannel = {
      readyState: "connecting",
      binaryType: "arraybuffer",
      onmessage: null,
      onopen: null,
      onclose: null,
      deliver: (bytes) => {
        const copy = bytes.slice();
        channel.onmessage?.({ data: copy.buffer });
      },
      send: (bytes) => {
        const frames = reader.push(bytes);
        for (const frame of frames) {
          if (frame.kind === KIND.PING) {
            if (this.respondToPing) {
              channel.deliver(encodeFrame(KIND.PONG, 0, frame.payload));
            }
            continue;
          }
          if (frame.streamId === AUTH_STREAM && frame.kind === KIND.DATA) {
            const text = new TextDecoder().decode(frame.payload).trim();
            const parsed = JSON.parse(text) as { t?: string };
            if (parsed.t === "hello") {
              sendAuthJson({ t: "hello-ok", app: "1.0.0", api: 1, minApi: 1 });
            } else if (parsed.t === "auth") {
              const finish = () =>
                sendAuthJson({
                  t: "auth-ok",
                  credential: `cred-${this.tag}`,
                  expiresAt: Date.now() + 60_000,
                  protocol: 1,
                  minProtocol: 1,
                  serverVersion: "1.0.0",
                  appVersion: "1.0.0",
                });
              if (this.autoAuth) finish();
              else this.#authGate = finish;
            }
            continue;
          }
          // Forward non-auth frames directly to FakeMac.
          macChannel.onMessage?.(
            encodeFrame(frame.kind, frame.streamId, frame.payload),
          );
        }
      },
      close: () => {
        if (channel.readyState === "closed") return;
        channel.readyState = "closed";
        channel.onclose?.();
      },
      drop: () => {
        channel.readyState = "closed";
        channel.onclose?.();
      },
    };
    this.channel = channel;
    return channel;
  }

  async createOffer() {
    return { sdp: this.localDescription.sdp, type: "offer" };
  }
  async setLocalDescription() {}
  async setRemoteDescription() {
    this.connectionState = "connected";
    this.onconnectionstatechange?.();
    this.channel.readyState = "open";
    this.channel.onopen?.();
  }
  async getStats() {
    return new Map();
  }
  close() {
    this.closed = true;
    this.channel?.close();
  }
}

function makeSignalingFactory() {
  const sockets: (SignalingSocket & {
    deliver: (message: SignalingMessage) => void;
    closed: boolean;
  })[] = [];
  const openSignaling = async () => {
    const socket = {
      closed: false,
      send: (message: unknown) => {
        const msg = message as { type?: string };
        if (msg.type === "offer") {
          queueMicrotask(() => {
            if (!socket.closed) {
              socket.onMessage?.({
                type: "answer",
                body: {
                  sdp: "v=0\r\na=fingerprint:sha-256 aa:bb:cc\r\n",
                  sdpType: "answer",
                },
              });
            }
          });
        }
      },
      close: () => {
        socket.closed = true;
      },
      onMessage: undefined as ((message: SignalingMessage) => void) | undefined,
      onClose: undefined as ((reason: string) => void) | undefined,
      deliver: (message: SignalingMessage) => socket.onMessage?.(message),
    };
    sockets.push(socket);
    setTimeout(() => {
      if (!socket.closed) {
        socket.onMessage?.({
          type: "hello",
          body: { sessionId: `sess-${sockets.length}`, iceServers: [] },
        });
      }
    }, 0);
    return socket;
  };
  return { sockets, openSignaling };
}

test("P0.1: when the first mux drops and RemoteLink reconnects, fetch and WebSocket use the second mux and old sockets close with a code", async () => {
  const identity = await loadIdentity(memoryStore());
  const trust = memoryTrustStore();
  const { openSignaling } = makeSignalingFactory();
  const peers: AuthingFakePeer[] = [];
  const snapshots: string[] = [];

  const link = await startRemote({
    identity,
    appVersion: "1.0.0",
    trust,
    listComputers: async () => [
      { computerId: "pc-1", name: "Workstation", publicKey: "spki-1" },
    ],
    post: (async () => new Response("{}")) as unknown as typeof fetch,
    credentials: async () => ({
      token: "t",
      expiresAt: Date.now() + 60_000,
      signalingUrl: "wss://central.test/signal",
    }),
    createPeer: () => {
      const peer = new AuthingFakePeer(`peer-${peers.length + 1}`);
      peers.push(peer);
      return peer as unknown as RTCPeerConnection;
    },
    onSnapshot: (snapshot) => snapshots.push(snapshot.state),
    // Inject openSignaling through socket? startRemote calls openSignalingSocket; drive via RemoteLink directly below
  });
  link?.disconnect();
  remoteTransport()?.uninstall();

  // Drive RemoteLink + boot-style swap end-to-end with two peers.
  peers.length = 0;
  snapshots.length = 0;
  const link2 = new RemoteLink({
    identity,
    appVersion: "1.0.0",
    openSignaling,
    createPeer: () => {
      const peer = new AuthingFakePeer(`peer-${peers.length + 1}`);
      peers.push(peer);
      return peer as unknown as RTCPeerConnection;
    },
    onSnapshot: (snapshot) => {
      snapshots.push(snapshot.state);
      if (snapshot.state === "direct" || snapshot.state === "relay") {
        const mux = link2.authenticatedMux;
        if (mux) installRemoteTransport(mux);
      } else {
        remoteTransport()?.swapMux(undefined);
      }
    },
  });

  await link2.connect();
  await settle(25);
  expect(peers).toHaveLength(1);
  expect(remoteTransport()).toBeDefined();

  // First fetch & WebSocket go through peer-1.
  const firstResponse = await fetch("/api/ping");
  expect(await firstResponse.json()).toEqual({
    peer: "peer-1",
    path: "/api/ping",
  });

  const oldSocket = new WebSocket("http://localhost/api/channels/events");
  await new Promise<void>((resolve) => {
    oldSocket.onopen = () => resolve();
  });
  const oldClosed = new Promise<{ code: number; reason: string }>((resolve) => {
    oldSocket.onclose = (event) =>
      resolve({ code: event.code, reason: event.reason });
  });

  // Drop the first DataChannel and rebuild.
  peers[0].channel.drop();
  const closeInfo = await oldClosed;
  expect(closeInfo.code).toBe(1006);
  expect(closeInfo.reason.length).toBeGreaterThan(0);

  await link2.resume();
  await settle(25);
  expect(peers).toHaveLength(2);

  // New fetch & WebSocket go through peer-2 without reloading the page.
  const secondResponse = await fetch("/api/ping");
  expect(await secondResponse.json()).toEqual({
    peer: "peer-2",
    path: "/api/ping",
  });

  const newSocket = new WebSocket("http://localhost/api/channels/events");
  await new Promise<void>((resolve) => {
    newSocket.onopen = () => resolve();
  });
  const echoed = new Promise<string>((resolve) => {
    newSocket.onmessage = (event) => resolve(String(event.data));
  });
  newSocket.send("after-swap");
  expect(await echoed).toBe("after-swap");
  newSocket.close();
  link2.disconnect();
});

test("Attack P0.1: no request goes through a channel before auth-ok or mid-swap", async () => {
  const identity = await loadIdentity(memoryStore());
  const { openSignaling } = makeSignalingFactory();
  const peers: AuthingFakePeer[] = [];

  const link = new RemoteLink({
    identity,
    appVersion: "1.0.0",
    openSignaling,
    createPeer: () => {
      const peer = new AuthingFakePeer(`peer-${peers.length + 1}`, {
        autoAuth: false,
      });
      peers.push(peer);
      return peer as unknown as RTCPeerConnection;
    },
    onSnapshot: (snapshot) => {
      if (snapshot.state === "direct" || snapshot.state === "relay") {
        const mux = link.authenticatedMux;
        if (mux) installRemoteTransport(mux);
      } else {
        remoteTransport()?.swapMux(undefined);
      }
    },
  });

  await link.connect();
  await settle(15);
  // Peer-1 is connected at ICE/DataChannel level, but auth-ok has NOT arrived yet.
  expect(peers).toHaveLength(1);
  expect(link.authenticatedMux).toBeUndefined();
  expect(remoteTransport()).toBeUndefined();
  expect(peers[0].mac.requests).toHaveLength(0);

  // Approve peer-1.
  peers[0].approveNow();
  await settle(15);
  expect(remoteTransport()).toBeDefined();
  const ok1 = await fetch("/api/one");
  expect(await ok1.json()).toEqual({ peer: "peer-1", path: "/api/one" });

  // Drop peer-1 and start reconnecting to peer-2 (which has NOT completed auth-ok yet).
  peers[0].channel.drop();
  const resuming = link.resume();
  await settle(15);
  expect(peers).toHaveLength(2);
  expect(link.authenticatedMux).toBeUndefined();

  // Mid-swap request MUST fail and NEVER touch peer-2 before auth-ok.
  await expect(fetch("/api/secret-mid-swap")).rejects.toThrow(
    "The computer is not connected.",
  );
  expect(peers[1].mac.requests).toHaveLength(0);

  // Once peer-2 finishes auth-ok, requests succeed on peer-2.
  peers[1].approveNow();
  await resuming;
  await settle(15);
  const ok2 = await fetch("/api/two");
  expect(await ok2.json()).toEqual({ peer: "peer-2", path: "/api/two" });
  link.disconnect();
});

test("P0.2: visibilitychange to visible with a dead channel calls resume once and transitions connecting -> direct", async () => {
  const identity = await loadIdentity(memoryStore());
  const { openSignaling } = makeSignalingFactory();
  const peers: AuthingFakePeer[] = [];
  const states: string[] = [];

  const link = new RemoteLink({
    identity,
    appVersion: "1.0.0",
    openSignaling,
    createPeer: () => {
      const peer = new AuthingFakePeer(`peer-${peers.length + 1}`, {
        respondToPing: peers.length > 0,
      });
      peers.push(peer);
      return peer as unknown as RTCPeerConnection;
    },
    onSnapshot: (snapshot) => {
      states.push(snapshot.state);
      updateRemoteSnapshot(snapshot, link);
    },
  });

  await link.connect();
  await settle(20);
  setRemoteSession(link, link.snapshot);
  expect(link.snapshot.state).toBe("direct");

  // Kill the channel silently (mark mux closed so ping fails immediately without waiting 1500ms).
  peers[0].channel.drop();
  states.length = 0;

  let resumeCalls = 0;
  const originalResume = link.resume.bind(link);
  link.resume = () => {
    resumeCalls += 1;
    return originalResume();
  };

  const fakeDoc = new EventTarget() as EventTarget & {
    visibilityState: DocumentVisibilityState;
  };
  fakeDoc.visibilityState = "visible";
  const fakeWin = new EventTarget();
  const detach = attachRemoteLifecycle({
    doc: fakeDoc as unknown as Document,
    win: fakeWin as unknown as Window,
  });

  fakeDoc.dispatchEvent(new Event("visibilitychange"));
  await settle(30);

  expect(resumeCalls).toBe(1);
  expect(states).toContain("connecting");
  expect(link.snapshot.state).toBe("direct");
  expect(peers).toHaveLength(2);

  detach();
  link.disconnect();
});

test("Attack P0.2: rapid visibilitychange, pageshow and online events run at most one resume and never leave two open muxes", async () => {
  const identity = await loadIdentity(memoryStore());
  const { openSignaling } = makeSignalingFactory();
  let openSignalingCount = 0;
  const peers: AuthingFakePeer[] = [];

  const link = new RemoteLink({
    identity,
    appVersion: "1.0.0",
    openSignaling: async () => {
      openSignalingCount += 1;
      return openSignaling();
    },
    createPeer: () => {
      const peer = new AuthingFakePeer(`peer-${peers.length + 1}`);
      peers.push(peer);
      return peer as unknown as RTCPeerConnection;
    },
    onSnapshot: (snapshot) => updateRemoteSnapshot(snapshot, link),
  });

  await link.connect();
  await settle(20);
  setRemoteSession(link, link.snapshot);
  expect(openSignalingCount).toBe(1);

  peers[0].channel.drop();

  const fakeDoc = new EventTarget() as EventTarget & {
    visibilityState: DocumentVisibilityState;
  };
  fakeDoc.visibilityState = "visible";
  const fakeWin = new EventTarget();
  const detach = attachRemoteLifecycle({
    doc: fakeDoc as unknown as Document,
    win: fakeWin as unknown as Window,
  });

  // Fire a storm of lifecycle events simultaneously.
  fakeDoc.dispatchEvent(new Event("visibilitychange"));
  fakeWin.dispatchEvent(new Event("pageshow"));
  fakeWin.dispatchEvent(new Event("online"));
  void resumeRemoteSession();
  void resumeRemoteSession();

  await settle(30);
  // Only ONE reconnect happened (initial + 1 resume = 2 total signaling opens).
  expect(openSignalingCount).toBe(2);
  expect(peers).toHaveLength(2);
  expect(peers[0].closed).toBe(true);
  expect(peers[1].closed).toBe(false);

  detach();
  link.disconnect();
});

test("P0.2: LinkPill renders only in remote mode and wires onAct for reconnect and reopen", () => {
  ensureDom();
  // Outside remote mode: renders nothing.
  const outside = render(<RemoteLinkStatus onReopen={() => {}} />);
  expect(outside.container.innerHTML).toBe("");
  outside.unmount();

  // In remote mode with computer asleep (`paused`): renders LinkPill and calls resume on click.
  let resumed = 0;
  const fakeLink = {
    snapshot: { state: "paused" as const, route: "unknown" as const },
    resume: async () => {
      resumed += 1;
      return false;
    },
    disconnect: () => {},
  } as unknown as RemoteLink;
  setRemoteSession(fakeLink, { state: "paused", route: "unknown" });

  let reopened = 0;
  const inside = render(
    <RemoteLinkStatus
      onReopen={() => {
        reopened += 1;
      }}
    />,
  );
  expect(inside.getByRole("status").textContent).toContain("Computer asleep");
  fireEvent.click(inside.getByRole("button", { name: "What to do" }));
  expect(resumed).toBe(1);
  expect(reopened).toBe(0);

  // When revoked/refused: action reopens phone access instead of reconnecting.
  act(() => {
    updateRemoteSnapshot({
      state: "refused",
      route: "unknown",
      reason: "revoked",
    });
  });
  fireEvent.click(inside.getByRole("button", { name: "What to do" }));
  expect(reopened).toBe(1);
});

test("P0.3: FormData with binary file and text field arrives intact with generated multipart boundary", async () => {
  const [phone, mac] = channelPair();
  const mux = clientOn(phone);
  const fake = new FakeMac(mac, () => ({
    status: 201,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "att-1" }),
  }));
  const macFetch = createMacFetch({
    mux: () => mux,
    credential: () => undefined,
    origin: "http://app.test",
  });

  const binary = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0xfe, 0xff,
  ]);
  const form = new FormData();
  form.append("uploadGroup", "grp-42");
  form.append("file", new File([binary], "photo.png", { type: "image/png" }));

  // Caller supplies a bogus Content-Type; the generated boundary MUST win.
  const response = await macFetch("/api/channels/c1/attachments", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: form,
  });

  expect(response.status).toBe(201);
  expect(fake.requests).toHaveLength(1);
  const contentType = fake.requests[0].open.headers?.["content-type"] ?? "";
  expect(contentType).toMatch(/^multipart\/form-data;\s*boundary=/i);

  // Parse the received multipart bytes back through Response.formData() to prove byte integrity.
  const parsed = await new Response(
    new Blob([new Uint8Array(fake.requests[0].body)]),
    {
      headers: { "content-type": contentType },
    },
  ).formData();
  expect(parsed.get("uploadGroup")).toBe("grp-42");
  const receivedFile = parsed.get("file") as File;
  expect(receivedFile.name).toBe("photo.png");
  expect(new Uint8Array(await receivedFile.arrayBuffer())).toEqual(binary);
});

test("Attack P0.3: oversized FormData and oversized stream fail clearly without hanging", async () => {
  const [phone, mac] = channelPair();
  const mux = clientOn(phone);
  const fake = new FakeMac(mac, () => ({ status: 200, body: "ok" }));
  const macFetch = createMacFetch({
    mux: () => mux,
    credential: () => undefined,
    origin: "http://app.test",
  });

  // 1. Oversized FormData (> LIMITS.BODY = 10 MiB) is rejected before even opening a stream.
  const huge = new Uint8Array(LIMITS.BODY + 1);
  const form = new FormData();
  form.append(
    "file",
    new File([huge], "huge.pdf", { type: "application/pdf" }),
  );
  await expect(
    macFetch("/api/channels/c1/attachments", { method: "POST", body: form }),
  ).rejects.toThrow(
    "The file is too large to send over the remote connection.",
  );
  expect(fake.requests).toHaveLength(0);

  // 2. Oversized ReadableStream (unknown upfront size) rejects during pumpBody without hanging.
  let chunks = 0;
  const oversizedStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunks += 1;
      if (chunks <= 11) {
        controller.enqueue(new Uint8Array(1024 * 1024));
      } else {
        controller.close();
      }
    },
  });
  await expect(
    macFetch("/api/channels/c1/attachments", {
      method: "POST",
      body: oversizedStream,
    }),
  ).rejects.toThrow(
    "The file is too large to send over the remote connection.",
  );
});
