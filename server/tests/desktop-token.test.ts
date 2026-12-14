import { expect, test } from "bun:test";
import {
  DESKTOP_TOKEN_TTL_MS,
  mintDesktopToken,
  verifyDesktopToken,
} from "../src/host-access/desktop-token";

const SECRET = "desktop-token-test-secret";

test("a member token names the person and the desktop for exactly one hour", () => {
  const now = 1_790_000_000_000;
  const minted = mintDesktopToken({
    actorId: "user-a",
    desktopId: "mac-ana",
    secret: SECRET,
    now,
  });
  expect(minted.expiresAt).toBe(now + DESKTOP_TOKEN_TTL_MS);
  expect(DESKTOP_TOKEN_TTL_MS).toBe(60 * 60_000);
  expect(verifyDesktopToken(minted.token, SECRET, now)).toMatchObject({
    actorId: "user-a",
    desktopId: "mac-ana",
    expiresAt: minted.expiresAt,
  });
  // The same token is still good just before the hour and gone at it.
  expect(
    verifyDesktopToken(minted.token, SECRET, minted.expiresAt - 1),
  ).not.toBeNull();
  expect(verifyDesktopToken(minted.token, SECRET, minted.expiresAt)).toBeNull();
});

test("a renewed token is a different bearer and still names the same member", () => {
  const now = 1_790_000_000_000;
  const first = mintDesktopToken({
    actorId: "user-a",
    desktopId: "mac-ana",
    secret: SECRET,
    now,
  });
  const second = mintDesktopToken({
    actorId: "user-a",
    desktopId: "mac-ana",
    secret: SECRET,
    now: now + 60_000,
  });
  expect(second.token).not.toBe(first.token);
  expect(second.expiresAt).toBeGreaterThan(first.expiresAt);
  expect(verifyDesktopToken(second.token, SECRET, now + 60_002)).toMatchObject({
    actorId: "user-a",
    desktopId: "mac-ana",
  });
});

test("a token from another secret, or another member's, does not verify as this one", () => {
  const now = 1_790_000_000_000;
  const other = mintDesktopToken({
    actorId: "user-b",
    desktopId: "mac-bruno",
    secret: "another-secret",
    now,
  });
  expect(verifyDesktopToken(other.token, SECRET, now)).toBeNull();
  const mine = mintDesktopToken({
    actorId: "user-a",
    desktopId: "mac-ana",
    secret: SECRET,
    now,
  });
  expect(verifyDesktopToken(mine.token, "another-secret", now)).toBeNull();
});
