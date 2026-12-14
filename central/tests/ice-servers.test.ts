import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { createIceServersFor } from "../src/turn/ice-servers";
import {
  DEFAULT_STUN_URL,
  DEFAULT_TURN_URLS,
  openTurnUsageStore,
  TURN_CREDENTIAL_TTL_SECONDS,
  TURN_DAILY_LIMIT_BYTES,
} from "../src/turn/usage";

const SECRET = "turn-test-secret-0123456789";
const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);

describe("the ICE list in the signaling hello", () => {
  test("both roles get STUN plus their own signed TURN credential", () => {
    const store = openTurnUsageStore(":memory:");
    const ice = createIceServersFor({
      store,
      turnSecret: SECRET,
      now: () => NOW,
    });
    for (const deviceId of ["phone-1", "personal-abc123"]) {
      const hello = ice(deviceId);
      expect(hello.turnLimit).toBeUndefined();
      expect(hello.iceServers).toHaveLength(2);
      expect(hello.iceServers[0]?.urls).toEqual([DEFAULT_STUN_URL]);
      expect(hello.iceServers[1]?.urls).toEqual(DEFAULT_TURN_URLS);
      const expires = Math.floor(NOW / 1000) + TURN_CREDENTIAL_TTL_SECONDS;
      const username = `${expires}:${deviceId}`;
      expect(hello.iceServers[1]?.username).toBe(username);
      expect(hello.iceServers[1]?.credential).toBe(
        createHmac("sha1", SECRET).update(username).digest("base64"),
      );
    }
    store.close();
  });

  test("a spent allowance carries only STUN and the limit body", () => {
    const store = openTurnUsageStore(":memory:");
    store.add({
      deviceId: "phone-1",
      day: "2026-11-27",
      bytes: TURN_DAILY_LIMIT_BYTES,
      lineHash: "full",
      at: new Date(NOW).toISOString(),
    });
    const hello = createIceServersFor({
      store,
      turnSecret: SECRET,
      now: () => NOW,
    })("phone-1");
    expect(hello.iceServers).toEqual([{ urls: [DEFAULT_STUN_URL] }]);
    expect(hello.turnLimit).toMatchObject({
      code: "turn_daily_limit",
      retryAt: "2026-11-28T00:00:00.000Z",
    });
    store.close();
  });

  test("a local proof names its own coturn instead of the production host", () => {
    const store = openTurnUsageStore(":memory:");
    const hello = createIceServersFor({
      store,
      turnSecret: SECRET,
      now: () => NOW,
      turnUrls: ["turn:127.0.0.1:3478"],
      stunUrl: "stun:127.0.0.1:3478",
    })("phone-1");
    expect(hello.iceServers).toHaveLength(2);
    expect(hello.iceServers[0]?.urls).toEqual(["stun:127.0.0.1:3478"]);
    expect(hello.iceServers[1]?.urls).toEqual(["turn:127.0.0.1:3478"]);
    // The credential is still signed by the same secret and names the same device.
    const expires = Math.floor(NOW / 1000) + TURN_CREDENTIAL_TTL_SECONDS;
    expect(hello.iceServers[1]?.username).toBe(`${expires}:phone-1`);
    store.close();
  });

  test("no secret, or an id coturn cannot name, still gives STUN", () => {
    const store = openTurnUsageStore(":memory:");
    const withoutSecret = createIceServersFor({ store })("phone-1");
    expect(withoutSecret).toEqual({
      iceServers: [{ urls: [DEFAULT_STUN_URL] }],
    });
    const invalid = createIceServersFor({
      store,
      turnSecret: SECRET,
      now: () => NOW,
    })("phone:1");
    expect(invalid).toEqual({ iceServers: [{ urls: [DEFAULT_STUN_URL] }] });
    store.close();
  });
});
