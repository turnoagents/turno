import { expect, test } from "bun:test";
import { authFrame, type Refusal, readAuthReply } from "@/lib/remote/auth";
import { deviceName, deviceSystem } from "@/lib/remote/device";
import {
  keyThumbprint,
  loadIdentity,
  memoryStore,
} from "@/lib/remote/identity";

/**
 * The approval, as the phone reads it.
 *
 * The computer decides whether a device may use it: a device it has never seen is `pending` until a
 * person there presses Allow, and a refusal or ten minutes of silence ends it. The phone never
 * receives a credential before `auth-ok`, so these three answers are the whole vocabulary it needs.
 */

test("pending carries the window as ISO-8601, read as milliseconds", () => {
  // The contract writes it ISO-8601; a number is still accepted, because an older connector sent one
  // and the screen must not show "expires never" for a request that does expire.
  expect(
    readAuthReply({ t: "pending", expiresAt: "2026-11-27T12:10:00.000Z" }),
  ).toEqual({
    t: "pending",
    expiresAt: Date.parse("2026-11-27T12:10:00.000Z"),
  });
  expect(readAuthReply({ t: "pending", expiresAt: 1_800_000 })).toEqual({
    t: "pending",
    expiresAt: 1_800_000,
  });
  expect(readAuthReply({ t: "pending" })).toEqual({ t: "pending" });
  expect(readAuthReply({ t: "pending", expiresAt: "not a date" })).toEqual({
    t: "pending",
  });
});

test("refused carries one of the four reasons, and an unknown one is not passed on", () => {
  // The vocabulary is the contract's (Vértice, 27/11): who refused, or why it ended.
  const reasons: Refusal[] = ["declined", "expired", "revoked", "replaced"];
  for (const reason of reasons) {
    expect(readAuthReply({ t: "refused", reason })).toEqual({
      t: "refused",
      reason,
    });
  }
  // A refusal with none, or with a word this client does not know, is still a refusal: the screen
  // says "the computer did not let this phone in" rather than inventing a reason.
  expect(readAuthReply({ t: "refused" })).toEqual({ t: "refused" });
  expect(readAuthReply({ t: "refused", reason: "denied" })).toEqual({
    t: "refused",
  });
});

test("a credential is still only issued with auth-ok, and only for a protocol this app speaks", () => {
  expect(
    readAuthReply({
      t: "auth-ok",
      credential: "c",
      protocol: 1,
      minProtocol: 1,
    }),
  ).toMatchObject({ t: "auth-ok", credential: "c" });
  // A pending frame never carries a credential, whatever else it holds.
  const pending = readAuthReply({ t: "pending", credential: "c" });
  expect(pending.t).toBe("pending");
  expect("credential" in pending).toBe(false);
});

/**
 * The two fields the computer's approval list shows (Vértice, 27/11): the device's name and system,
 * cut to 60 and 40 characters, and derived from the browser's own user agent — the phone sends
 * nothing that identifies a person, and no location: the city comes from the central by IP.
 */
test("the device names itself in a few words, with no personal data", () => {
  const iphone =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15";
  expect(deviceName(iphone)).toBe("iPhone");
  expect(deviceSystem(iphone)).toBe("iOS 18");

  const android = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36";
  expect(deviceName(android)).toBe("Android");
  expect(deviceSystem(android)).toBe("Android 15");

  expect(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 15_1)")).toBe(
    "Mac",
  );
  expect(deviceSystem("Mozilla/5.0 (Macintosh; Intel Mac OS X 15_1)")).toBe(
    "macOS 15.1",
  );
  expect(deviceName("")).toBe("Browser");
});

test("the auth frame carries them, cut to the contract's limits", async () => {
  const identity = await loadIdentity(memoryStore());
  const frame = await authFrame({
    identity,
    sessionId: "s",
    macFingerprint: "aa",
    nonce: new Uint8Array(16),
    appVersion: "1.0.0",
    shellVersion: "1.0.0",
    name: "n".repeat(100),
    system: "s".repeat(100),
  });
  expect(frame.name).toHaveLength(60);
  expect(frame.system).toHaveLength(40);
  // Absent when the caller has nothing to say, rather than an empty string.
  const bare = await authFrame({
    identity,
    sessionId: "s",
    macFingerprint: "aa",
    nonce: new Uint8Array(16),
    appVersion: "1.0.0",
    shellVersion: "1.0.0",
  });
  expect(bare.name).toBeUndefined();
  expect(bare.system).toBeUndefined();
});

test("the key thumbprint is the full RFC 7638 digest, not a display prefix", async () => {
  // RFC 8037 A.1's P-256 public key, canonicalized as RFC 7638 requires.
  const thumbprint = await keyThumbprint({
    kty: "EC",
    crv: "P-256",
    x: "MKBCTNIcKUSDii11ySs3526iDZ8AiTo7Tu6KPAqv7D4",
    y: "4Etl6SRW2YiLUrN5vfvVHuhp7x8PxltmWWlbbM4IFyM",
  });
  expect(thumbprint).toBe(
    "727f88fd634c0a57a1895a79d62ff4569384356d6ea447ab03cb046a6e619feb",
  );
});
