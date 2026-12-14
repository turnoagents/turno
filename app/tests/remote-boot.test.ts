import { afterEach, expect, test } from "bun:test";
import { canRetry, startRemote } from "@/lib/remote/boot";
import { loadIdentity, memoryStore } from "@/lib/remote/identity";
import { remoteTransport } from "@/lib/remote/install";
import type { SignalingMessage, SignalingSocket } from "@/lib/remote/link";
import { memoryTrustStore, trustComputer } from "@/lib/remote/trust";

/**
 * The boot after the CEO's change (27/11): signed in, the account lists the computers, the phone
 * pins the key and connects. There is no code to type and no words to compare, so what is tested
 * here is the order — and the one refusal this side owns, which is a computer whose key changed.
 */

afterEach(() => {
  remoteTransport()?.uninstall();
});

function fakeSocket() {
  const sent: unknown[] = [];
  const socket: SignalingSocket & { deliver: (m: SignalingMessage) => void } = {
    send: (message) => sent.push(message),
    close: () => {},
    onMessage: undefined,
    onClose: undefined,
    deliver: (message) => socket.onMessage?.(message),
  };
  return { socket, sent };
}

const credentials = {
  token: "t",
  expiresAt: Date.now() + 120_000,
  signalingUrl: "wss://central.test/api/connect/signal",
};

const COMPUTER = {
  computerId: "mac-1",
  name: "Estúdio",
  publicKey: "spki-AAAA",
};

async function boot(options: {
  computers: { computerId: string; publicKey: string }[];
  known?: string;
  socket?: SignalingSocket;
  snapshots?: string[];
}) {
  const identity = await loadIdentity(memoryStore());
  const trust = memoryTrustStore(
    options.known
      ? [
          {
            computerId: "mac-1",
            publicKey: options.known,
            firstSeen: 1_000,
          },
        ]
      : [],
  );
  return startRemote({
    identity,
    appVersion: "1.0.0",
    trust,
    listComputers: async () => options.computers,
    post: (async () => new Response("{}")) as unknown as typeof fetch,
    credentials: async () => credentials,
    socket: () => options.socket as unknown as WebSocket,
    onSnapshot: (snapshot) => options.snapshots?.push(snapshot.state),
  });
}

test("an account with no computer has nothing to connect to", async () => {
  const link = await boot({ computers: [] });
  expect(link).toBeUndefined();
});

test("a computer whose key changed is refused before any socket is opened", async () => {
  let opened = false;
  const snapshots: string[] = [];
  const link = await boot({
    computers: [{ computerId: "mac-1", publicKey: "spki-BBBB" }],
    known: "spki-AAAA",
    snapshots,
    socket: {
      send: () => {
        opened = true;
      },
      close: () => {},
      onMessage: undefined,
      onClose: undefined,
    },
  });
  expect(link).toBeUndefined();
  expect(opened).toBe(false);
  expect(snapshots).toContain("identity-changed");
});

test("a known computer connects, and the shims wait for the handshake", async () => {
  const { socket } = fakeSocket();
  const snapshots: string[] = [];
  const link = await boot({
    computers: [COMPUTER],
    known: "spki-AAAA",
    socket,
    snapshots,
  });
  expect(link).toBeDefined();
  // Connecting, and nothing installed: no channel has been proved.
  expect(snapshots).toContain("connecting");
  expect(remoteTransport()).toBeUndefined();
});

test("a first contact pins the key and still connects", async () => {
  const { socket } = fakeSocket();
  const trust = memoryTrustStore();
  const identity = await loadIdentity(memoryStore());
  const link = await startRemote({
    identity,
    appVersion: "1.0.0",
    trust,
    listComputers: async () => [COMPUTER],
    post: (async () => new Response("{}")) as unknown as typeof fetch,
    credentials: async () => credentials,
    socket: () => socket as unknown as WebSocket,
    onSnapshot: () => {},
  });
  expect(link).toBeDefined();
  expect((await trust.read("mac-1"))?.publicKey).toBe("spki-AAAA");
});

test("a phone waiting for approval is not a state to retry by itself", async () => {
  // The computer owns the approval; hammering it would only fill its list with the same request.
  expect(canRetry("pending")).toBe(false);
  expect(canRetry("identity-changed")).toBe(false);
  expect(canRetry("refused")).toBe(true);
  expect(canRetry("error")).toBe(true);
});

test("the same computer is trusted again without a new first use", async () => {
  const trust = memoryTrustStore();
  await trustComputer(
    trust,
    { computerId: "mac-1", publicKey: "spki-AAAA" },
    1_000,
  );
  const again = await trustComputer(
    trust,
    { computerId: "mac-1", publicKey: "spki-AAAA" },
    2_000,
  );
  expect(again.ok && again.firstUse).toBe(false);
});
