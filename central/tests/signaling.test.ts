import { describe, expect, test } from "bun:test";
import { mintSignalingToken } from "../../shared/signaling-token";
import { SignalingRooms } from "../src/signaling/rooms";
import { openSignaling, type SignalingSocket } from "../src/signaling/service";

const SECRET = "account-signing-secret-test-0123456789";
const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
const ORIGIN = "https://app.turnoagents.com";

function token(
  accountId: string,
  role: "computer" | "phone" = "phone",
  computerId = "c",
): string {
  return mintSignalingToken({
    accountId,
    secret: SECRET,
    role,
    ...(role === "computer" ? { computerId } : { deviceId: "phone-1" }),
    now: NOW,
    ttlSeconds: 120,
  }).token;
}

function fakeSocket(): SignalingSocket & {
  sent: string[];
  closed: { code?: number; reason?: string } | null;
} {
  const socket = {
    data: {
      accountId: "",
      tokenRole: "phone" as const,
      windowStartedAt: NOW,
      messages: 0,
    },
    sent: [] as string[],
    closed: null as { code?: number; reason?: string } | null,
    send(data: string) {
      socket.sent.push(data);
    },
    close(code?: number, reason?: string) {
      socket.closed = { code, reason };
    },
  };
  return socket;
}

function upgradeFor(
  signaling: ReturnType<typeof openSignaling>,
  accountId: string,
  role: "computer" | "phone" = "phone",
  origin = ORIGIN,
) {
  const request = new Request(
    `http://central/v1/signal?token=${encodeURIComponent(token(accountId, role))}`,
    {
      headers: {
        upgrade: "websocket",
        connection: "Upgrade",
        origin,
      },
    },
  );
  let data: unknown;
  const response = signaling.upgrade(request, {
    upgrade(_request, options) {
      data = options.data;
      return true;
    },
  });
  return { response, data };
}

describe("the signaling rooms", () => {
  test("relays a peer message and tells the other side who arrived", () => {
    const rooms = new SignalingRooms();
    const mac = fakeSocket();
    const phone = fakeSocket();
    rooms.join({
      accountId: "a",
      computerId: "c",
      role: "computer",
      deviceId: "mac-1",
      socket: mac,
      now: NOW,
    });
    rooms.join({
      accountId: "a",
      computerId: "c",
      role: "phone",
      deviceId: "phone-1",
      socket: phone,
      now: NOW,
    });
    expect(mac.sent[0]).toContain("peer-joined");
    rooms.relay(mac, '{"v":1,"type":"offer"}', NOW);
    expect(phone.sent.at(-1)).toBe('{"v":1,"type":"offer"}');
    rooms.relay(phone, '{"v":1,"type":"answer"}', NOW);
    expect(mac.sent.at(-1)).toBe('{"v":1,"type":"answer"}');
    rooms.leave(mac, NOW);
    expect(phone.closed).toBeNull();
    expect(phone.sent.at(-1)).toContain("peer-left");
  });

  test("both peers of a room share one session id, and another room has another", () => {
    const rooms = new SignalingRooms();
    const mac = fakeSocket();
    const phone = fakeSocket();
    const first = rooms.join({
      accountId: "a",
      computerId: "c",
      role: "computer",
      deviceId: "mac-1",
      socket: mac,
      now: NOW,
    });
    const second = rooms.join({
      accountId: "a",
      computerId: "c",
      role: "phone",
      deviceId: "phone-1",
      socket: phone,
      now: NOW,
    });
    expect(second.sessionId).toBe(first.sessionId);

    const other = rooms.join({
      accountId: "b",
      computerId: "c",
      role: "phone",
      deviceId: "phone-2",
      socket: fakeSocket(),
      now: NOW,
    });
    expect(other.sessionId).not.toBe(first.sessionId);
  });

  test("another account never enters the computer's room, even with the same id", () => {
    const signaling = openSignaling({
      secret: SECRET,
      allowedOrigin: ORIGIN,
      now: () => NOW,
    });
    const mac = fakeSocket();
    const openedMac = upgradeFor(signaling, "a", "computer");
    mac.data = openedMac.data as typeof mac.data;
    signaling.message(
      mac,
      JSON.stringify({
        v: 1,
        type: "hello",
        id: "mac",
        body: { role: "computer", computerId: "c" },
      }),
    );

    const intruder = fakeSocket();
    const openedB = upgradeFor(signaling, "b", "phone");
    intruder.data = openedB.data as typeof intruder.data;
    signaling.message(
      intruder,
      JSON.stringify({
        v: 1,
        type: "hello",
        id: "b",
        body: { role: "phone", deviceId: "phone-1", computerId: "c" },
      }),
    );
    expect(intruder.sent.join("")).not.toContain("peer-joined");

    const before = mac.sent.length;
    signaling.message(
      intruder,
      JSON.stringify({
        v: 1,
        type: "offer",
        id: "offer-b",
        body: { sdp: "v=0", sdpType: "offer" },
      }),
    );
    // The computer of account A never sees account B's offer...
    expect(mac.sent.length).toBe(before);
    // ...and B is told there is no peer in its room, not that it reached one.
    expect(intruder.sent.at(-1)).toContain("peer_absent");
  });

  test("a second phone replaces the first", () => {
    const rooms = new SignalingRooms();
    const mac = fakeSocket();
    const first = fakeSocket();
    const second = fakeSocket();
    rooms.join({
      accountId: "a",
      computerId: "c",
      role: "computer",
      deviceId: "mac-1",
      socket: mac,
      now: NOW,
    });
    rooms.join({
      accountId: "a",
      computerId: "c",
      role: "phone",
      deviceId: "phone-1",
      socket: first,
      now: NOW,
    });
    const joined = rooms.join({
      accountId: "a",
      computerId: "c",
      role: "phone",
      deviceId: "phone-2",
      socket: second,
      now: NOW,
    });
    expect(joined.peer).toBe(true);
    expect(first.closed).toEqual({ code: 4409, reason: "replaced" });
    expect(first.sent.at(-1)).toContain("replaced");
  });

  test("an empty room is swept after sixty seconds", () => {
    const rooms = new SignalingRooms();
    const mac = fakeSocket();
    rooms.join({
      accountId: "a",
      computerId: "c",
      role: "computer",
      deviceId: "mac-1",
      socket: mac,
      now: NOW,
    });
    rooms.leave(mac, NOW);
    expect(rooms.size()).toBe(1);
    expect(rooms.sweep(NOW + 59_999)).toBe(0);
    expect(rooms.sweep(NOW + 60_000)).toBe(1);
    expect(rooms.size()).toBe(0);
  });
});

describe("openSignaling", () => {
  test("requires the account token and the origin", () => {
    const signaling = openSignaling({
      secret: SECRET,
      allowedOrigin: ORIGIN,
      now: () => NOW,
    });
    const noToken = signaling.upgrade(
      new Request("http://central/v1/signal", {
        headers: { upgrade: "websocket", origin: ORIGIN },
      }),
      { upgrade: () => true },
    );
    expect(noToken).toBeInstanceOf(Response);
    expect((noToken as Response).status).toBe(401);

    const wrongOrigin = signaling.upgrade(
      new Request(
        `http://central/v1/signal?token=${encodeURIComponent(token("a"))}`,
        {
          headers: { upgrade: "websocket", origin: "https://evil.example" },
        },
      ),
      { upgrade: () => true },
    );
    expect(wrongOrigin).toBeInstanceOf(Response);
    expect((wrongOrigin as Response).status).toBe(403);

    const good = upgradeFor(signaling, "a", "phone");
    expect(good.response).toBe(true);
    expect(good.data).toMatchObject({
      accountId: "a",
      tokenRole: "phone",
      tokenDeviceId: "phone-1",
      messages: 0,
    });
  });

  test("hello joins; offer is relayed to the peer", () => {
    const signaling = openSignaling({
      secret: SECRET,
      allowedOrigin: ORIGIN,
      now: () => NOW,
    });
    const macUpgrade = upgradeFor(signaling, "a", "computer");
    const phoneUpgrade = upgradeFor(signaling, "a", "phone");
    const mac = fakeSocket();
    mac.data = macUpgrade.data as typeof mac.data;
    const phone = fakeSocket();
    phone.data = phoneUpgrade.data as typeof phone.data;
    signaling.open(mac);
    signaling.open(phone);

    signaling.message(
      mac,
      JSON.stringify({
        v: 1,
        type: "hello",
        id: "m1",
        body: { role: "computer", deviceId: "c", computerId: "c" },
      }),
    );
    expect(mac.sent[0]).toContain('"peer":false');
    signaling.message(
      phone,
      JSON.stringify({
        v: 1,
        type: "hello",
        id: "p1",
        body: { role: "phone", deviceId: "phone-1", computerId: "c" },
      }),
    );
    expect(phone.sent[0]).toContain('"peer":true');
    signaling.message(
      phone,
      JSON.stringify({
        v: 1,
        type: "offer",
        id: "p2",
        body: { sdp: "v=0", sdpType: "offer" },
      }),
    );
    expect(mac.sent.at(-1)).toContain('"sdp":"v=0"');
  });

  test("hello carries the injected STUN/TURN for both roles, and the limit", () => {
    const signaling = openSignaling({
      secret: SECRET,
      allowedOrigin: ORIGIN,
      now: () => NOW,
      iceServersFor: (deviceId) => ({
        iceServers: [
          { urls: ["stun:turn.turnoagents.com:3478"] },
          {
            urls: ["turn:turn.turnoagents.com:3478"],
            username: `expiry:${deviceId}`,
            credential: "signed",
          },
        ],
        turnLimit: {
          ok: false,
          status: 429,
          code: "turn_daily_limit",
          message: "limit",
          retryAt: new Date(NOW + 3_600_000).toISOString(),
          usedBytes: 50_000_000_000,
          limitBytes: 50_000_000_000,
        },
      }),
    });
    const cases = [
      { role: "computer" as const, id: "c" },
      { role: "phone" as const, id: "phone-1" },
    ];
    for (const item of cases) {
      const { data } = upgradeFor(signaling, "a", item.role);
      const ws = fakeSocket();
      ws.data = data as typeof ws.data;
      signaling.message(
        ws,
        JSON.stringify({
          v: 1,
          type: "hello",
          id: "h1",
          body:
            item.role === "computer"
              ? { role: "computer", deviceId: item.id, computerId: item.id }
              : { role: "phone", deviceId: item.id, computerId: "c" },
        }),
      );
      const hello = JSON.parse(ws.sent[0]) as {
        body: {
          iceServers: Array<{
            urls: string[];
            username?: string;
            credential?: string;
          }>;
          turnLimit?: { code: string; retryAt: number };
        };
      };
      expect(hello.body.iceServers).toHaveLength(2);
      expect(hello.body.iceServers[0]?.urls).toEqual([
        "stun:turn.turnoagents.com:3478",
      ]);
      expect(hello.body.iceServers[1]?.username).toBe(`expiry:${item.id}`);
      expect(hello.body.iceServers[1]?.credential).toBe("signed");
      expect(hello.body.turnLimit).toMatchObject({
        code: "turn_daily_limit",
        retryAt: new Date(NOW + 3_600_000).toISOString(),
      });
    }
  });

  test("without an ICE factory the hello keeps the old empty list", () => {
    const signaling = openSignaling({
      secret: SECRET,
      allowedOrigin: ORIGIN,
      now: () => NOW,
    });
    const { data } = upgradeFor(signaling, "a", "phone");
    const ws = fakeSocket();
    ws.data = data as typeof ws.data;
    signaling.message(
      ws,
      JSON.stringify({
        v: 1,
        type: "hello",
        id: "h1",
        body: { role: "phone", deviceId: "phone-1", computerId: "c" },
      }),
    );
    const hello = JSON.parse(ws.sent[0]) as { body: { iceServers: unknown[] } };
    expect(hello.body.iceServers).toEqual([]);
  });

  test("a socket without hello cannot relay and is closed", () => {
    const signaling = openSignaling({
      secret: SECRET,
      allowedOrigin: ORIGIN,
      now: () => NOW,
    });
    const { data } = upgradeFor(signaling, "a");
    const ws = fakeSocket();
    ws.data = data as typeof ws.data;
    signaling.message(
      ws,
      JSON.stringify({ v: 1, type: "offer", id: "x", body: {} }),
    );
    expect(ws.closed).toEqual({ code: 4400, reason: "hello required" });
  });

  test("a message above 64 KiB is refused", () => {
    const signaling = openSignaling({
      secret: SECRET,
      allowedOrigin: ORIGIN,
      now: () => NOW,
    });
    const { data } = upgradeFor(signaling, "a");
    const ws = fakeSocket();
    ws.data = data as typeof ws.data;
    signaling.message(ws, "x".repeat(65 * 1024));
    expect(ws.closed).toEqual({ code: 4429, reason: "message too large" });
  });

  test("a phone token cannot take the computer slot", () => {
    const signaling = openSignaling({
      secret: SECRET,
      allowedOrigin: ORIGIN,
      now: () => NOW,
    });
    const { data } = upgradeFor(signaling, "a", "phone");
    const ws = fakeSocket();
    ws.data = data as typeof ws.data;
    signaling.message(
      ws,
      JSON.stringify({
        v: 1,
        type: "hello",
        id: "p1",
        body: { role: "computer", deviceId: "c", computerId: "c" },
      }),
    );
    expect(ws.closed).toEqual({ code: 4403, reason: "role mismatch" });
    expect(ws.sent.at(-1)).toContain("role_mismatch");
  });
});
