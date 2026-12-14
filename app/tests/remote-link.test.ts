import { expect, test } from "bun:test";
import { loadIdentity, memoryStore } from "@/lib/remote/identity";
import type { SignalingMessage, SignalingSocket } from "@/lib/remote/link";
import {
  acceptAnswer,
  nextBackoff,
  peerConfig,
  RemoteLink,
  serversFor,
} from "@/lib/remote/link";
import { parseTurnLimit } from "@/lib/remote/route";

/**
 * The three decisions the link makes on its own.
 *
 * Each one is a place where a plausible convenience would be a defect: adding a public STUN server,
 * accepting an answer whose certificate changed, or hammering a computer that is asleep.
 */

const FINGERPRINT = "ab:12:cd:34:ef:56".padEnd(95, ":00");

test("the peer gets the central's list and nothing else", () => {
  // An empty list means an empty list: no public STUN added on the phone's own initiative, because
  // that would tell a third party the phone's address.
  expect(peerConfig([])).toEqual({ iceServers: [] });
  expect(peerConfig(undefined)).toEqual({ iceServers: [] });
  const servers = [
    { urls: "stun:turn.turnoagents.com:3478" },
    { urls: "turn:turn.turnoagents.com:3478", username: "u", credential: "c" },
    { urls: "turns:turn.turnoagents.com:5349", username: "u", credential: "c" },
  ];
  expect(peerConfig(servers)).toEqual({ iceServers: servers });
});

test("an answer is accepted, and its fingerprint is kept only to sign the auth frame", () => {
  /*
   * The browser makes a DTLS certificate per connection, so nothing from a previous connection can
   * be compared with it. The computer is identified by the key the account published, pinned on
   * first contact (`trust.ts`), and the phone by the approval given on the computer. This function
   * records what this connection used, and refuses nothing.
   */
  const verdict = acceptAnswer(
    `v=0\r\na=fingerprint:sha-256 ${FINGERPRINT}\r\n`,
  );
  expect(verdict.ok).toBe(true);
  expect(verdict.fingerprint).toBe(FINGERPRINT.replace(/:/g, ""));
  // An answer with no fingerprint still connects; the signature covers an empty value.
  expect(acceptAnswer("v=0\r\n")).toEqual({ ok: true, fingerprint: undefined });
});

test("the backoff follows the measured ladder, and then waits fifteen seconds", () => {
  // Math.random is jitter of up to 20% on top; the bounds are what the person feels.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const base = [500, 1200, 2700, 4800][attempt];
    const waited = nextBackoff(attempt);
    expect(waited).toBeGreaterThanOrEqual(base);
    expect(waited).toBeLessThanOrEqual(Math.round(base * 1.2));
  }
  expect(nextBackoff(4)).toBe(15_000);
  expect(nextBackoff(9)).toBe(15_000);
});

/**
 * The day's TURN allowance.
 *
 * The limit is on the relay, never on the connection: the direct path must keep working, the person
 * must be told, and the phone must not ask for a credential in a loop. These three are the promises
 * the central's `429 turn_daily_limit` depends on.
 */

const SERVERS = [
  { urls: "stun:turn.turnoagents.com:3478" },
  { urls: "turn:turn.turnoagents.com:3478", username: "u", credential: "c" },
  { urls: ["turns:turn.turnoagents.com:5349"], username: "u", credential: "c" },
];

test("a spent allowance removes the relay and keeps STUN", () => {
  const limit = {
    code: "turn_daily_limit" as const,
    message: "spent",
    retryAt: 2_000,
  };
  // Before `retryAt`: only the STUN entry survives, so a direct path can still be found.
  expect(serversFor(SERVERS, limit, 1_000)).toEqual([SERVERS[0]]);
  // At or after it: the whole list comes back, without a new decision from anywhere.
  expect(serversFor(SERVERS, limit, 2_000)).toEqual(SERVERS);
  expect(serversFor(SERVERS, limit, 2_001)).toEqual(SERVERS);
  // With no limit, nothing is filtered.
  expect(serversFor(SERVERS, undefined, 1_000)).toEqual(SERVERS);
  expect(serversFor(undefined, undefined, 1_000)).toEqual([]);
});

test("the refusal is recognised only when it is that one", () => {
  const parsed = parseTurnLimit({
    code: "turn_daily_limit",
    message: "O limite diário de 50 GB do TURN foi atingido neste aparelho.",
    retryAt: 1_800_000,
    usedBytes: 50_000_000_000,
    limitBytes: 50_000_000_000,
  });
  expect(parsed).toMatchObject({
    code: "turn_daily_limit",
    retryAt: 1_800_000,
    usedBytes: 50_000_000_000,
  });
  expect(parseTurnLimit({ code: "revoked" })).toBeUndefined();
  expect(parseTurnLimit(undefined)).toBeUndefined();
  // A refusal without a retry time still reads as a refusal: the screen says "today" rather than
  // pretending to know the hour.
  expect(parseTurnLimit({ code: "turn_daily_limit" })?.retryAt).toBe(0);
});

/** A peer that records the configuration and never connects, which is all this test needs. */
class FakePeer {
  onconnectionstatechange: (() => void) | null = null;
  onicecandidate: ((event: { candidate: null }) => void) | null = null;
  connectionState = "new";
  localDescription = {
    sdp: "v=0\r\na=fingerprint:sha-256 aa\r\n",
    type: "offer",
  };
  closed = false;
  createDataChannel() {
    return {
      readyState: "connecting",
      binaryType: "arraybuffer",
      onmessage: null,
      onopen: null,
      onclose: null,
      send() {},
      close() {},
    };
  }
  async createOffer() {
    return { sdp: this.localDescription.sdp, type: "offer" };
  }
  async setLocalDescription() {}
  async setRemoteDescription() {
    // The answer is accepted; nothing else happens in this stub.
  }
  async getStats() {
    return new Map();
  }
  close() {
    this.closed = true;
  }
}

function fakeSignaling() {
  const sent: unknown[] = [];
  const socket: SignalingSocket & {
    deliver: (message: SignalingMessage) => void;
  } = {
    send: (message) => sent.push(message),
    close: () => {},
    onMessage: undefined,
    onClose: undefined,
    deliver: (message) => socket.onMessage?.(message),
  };
  return { socket, sent };
}

test("a spent TURN allowance is a warning that keeps the direct path, not an error", async () => {
  const identity = await loadIdentity(memoryStore());
  const { socket } = fakeSignaling();
  const configurations: RTCConfiguration[] = [];
  const snapshots: unknown[] = [];
  const link = new RemoteLink({
    identity,
    appVersion: "1.0.0",
    openSignaling: async () => socket,
    createPeer: (configuration) => {
      configurations.push(configuration);
      return new FakePeer() as unknown as RTCPeerConnection;
    },
    onSnapshot: (snapshot) => snapshots.push(snapshot),
  });

  await link.connect();
  const retryAt = Date.now() + 3_600_000;
  socket.deliver({
    type: "error",
    body: {
      code: "turn_daily_limit",
      message: "O limite diário de 50 GB do TURN foi atingido neste aparelho.",
      retryAt,
    },
  });

  // A warning, not a failure: the state stays "connecting" and the reason names the allowance.
  expect(link.snapshot).toMatchObject({
    state: "connecting",
    reason: "turn-daily-limit",
  });
  expect(link.turnLimit?.retryAt).toBe(retryAt);

  // The next session comes without the relay, so the phone stops asking for a credential it cannot
  // have, and keeps the direct path the limit does not touch.
  socket.deliver({
    type: "hello",
    body: {
      sessionId: "s1",
      iceServers: [
        { urls: "stun:turn.turnoagents.com:3478" },
        {
          urls: "turn:turn.turnoagents.com:3478",
          username: "u",
          credential: "c",
        },
      ],
    },
  });
  expect(configurations[0]).toEqual({
    iceServers: [{ urls: "stun:turn.turnoagents.com:3478" }],
  });
});

test("a limit carried in the hello is read before the offer", async () => {
  const identity = await loadIdentity(memoryStore());
  const { socket } = fakeSignaling();
  const configurations: RTCConfiguration[] = [];
  const retryAt = Date.now() + 3_600_000;
  const link = new RemoteLink({
    identity,
    appVersion: "1.0.0",
    openSignaling: async () => socket,
    createPeer: (configuration) => {
      configurations.push(configuration);
      return new FakePeer() as unknown as RTCPeerConnection;
    },
    onSnapshot: () => undefined,
  });

  await link.connect();
  socket.deliver({
    type: "hello",
    body: {
      sessionId: "s1",
      turnLimit: {
        code: "turn_daily_limit",
        message: "spent",
        retryAt: new Date(retryAt).toISOString(),
        usedBytes: 50_000_000_000,
        limitBytes: 50_000_000_000,
      },
      iceServers: [
        { urls: "stun:turn.turnoagents.com:3478" },
        {
          urls: "turn:turn.turnoagents.com:3478",
          username: "u",
          credential: "c",
        },
      ],
    },
  });

  expect(link.turnLimit?.retryAt).toBe(retryAt);
  expect(configurations[0]).toEqual({
    iceServers: [{ urls: "stun:turn.turnoagents.com:3478" }],
  });
});
