import { expect, test } from "bun:test";
import {
  RECOVERY_READ_SPREAD_MS,
  reconnectDelayMs,
  recoveryReadDelayMs,
} from "@/lib/channels/use-channel-events";

/**
 * #2668: a deploy closes every tab's socket at once, so the wait must be drawn at random (full
 * jitter), and a tab that comes back must not read the lists in the same instant as every other.
 */
test("a reconnect waits a random moment under a ceiling that doubles, capped at 30 s", () => {
  expect(reconnectDelayMs(0, 0)).toBe(0);
  expect(reconnectDelayMs(0, 1)).toBe(500);
  expect(reconnectDelayMs(1, 0.5)).toBe(500);
  expect(reconnectDelayMs(2, 1)).toBe(2_000);
  expect(reconnectDelayMs(20, 1)).toBe(30_000);
});

test("200 tabs spread their first reconnect, instead of all waiting 500 ms", () => {
  const waits = Array.from({ length: 200 }, (_, index) =>
    reconnectDelayMs(0, index / 199),
  );
  expect(new Set(waits).size).toBeGreaterThan(100);
  expect(Math.min(...waits)).toBe(0);
  expect(Math.max(...waits)).toBe(500);
});

test("a recovery read happens somewhere within two seconds", () => {
  expect(recoveryReadDelayMs(0)).toBe(0);
  expect(recoveryReadDelayMs(0.5)).toBe(RECOVERY_READ_SPREAD_MS / 2);
  expect(recoveryReadDelayMs(1)).toBe(RECOVERY_READ_SPREAD_MS);
});
