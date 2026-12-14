import { describe, expect, test } from "bun:test";
import { ACCOUNT_STATUSES, accountStatus } from "../src/model-accounts/status";

const now = Date.UTC(2026, 10, 12, 12, 0, 0);
const nowSeconds = now / 1000;

describe("closed account status", () => {
  test("a healthy entry is ok", () => {
    expect(
      accountStatus(
        { status: "ok", pausedUntil: null, lastErrorCode: null },
        now,
      ),
    ).toEqual({
      status: "ok",
      pausedUntil: null,
    });
  });

  test("an exhausted entry is paused until its reset time, as ISO", () => {
    const reset = nowSeconds + 3600;
    expect(
      accountStatus(
        { status: "exhausted", pausedUntil: reset, lastErrorCode: 429 },
        now,
      ),
    ).toEqual({
      status: "paused",
      pausedUntil: new Date(reset * 1000).toISOString(),
    });
  });

  test("a reset time already in the past means the account is ok again", () => {
    expect(
      accountStatus(
        {
          status: "exhausted",
          pausedUntil: nowSeconds - 5,
          lastErrorCode: 429,
        },
        now,
      ),
    ).toEqual({ status: "ok", pausedUntil: null });
  });

  test("an exhausted entry with no known reset is paused with no time", () => {
    expect(
      accountStatus(
        { status: "exhausted", pausedUntil: null, lastErrorCode: 429 },
        now,
      ),
    ).toEqual({ status: "paused", pausedUntil: null });
  });

  test("402 is no balance, whatever else the pool reports", () => {
    expect(
      accountStatus(
        {
          status: "exhausted",
          pausedUntil: nowSeconds + 60,
          lastErrorCode: 402,
        },
        now,
      ),
    ).toEqual({ status: "no_balance", pausedUntil: null });
  });

  test("a dead entry, one that left the pool, or an unknown Hermes status needs attention", () => {
    expect(
      accountStatus(
        { status: "dead", pausedUntil: null, lastErrorCode: 401 },
        now,
      ).status,
    ).toBe("invalid");
    // The row is still there but the vault has no entry: the plan has to be connected again.
    expect(accountStatus(undefined, now)).toEqual({
      status: "reconnect",
      pausedUntil: null,
    });
    expect(
      accountStatus(
        { status: "something-new", pausedUntil: null, lastErrorCode: null },
        now,
      ),
    ).toEqual({ status: "invalid", pausedUntil: null });
  });

  test("every answer is one of the six published values", () => {
    const samples = [
      { status: "ok", pausedUntil: null, lastErrorCode: null },
      { status: "restricted", pausedUntil: null, lastErrorCode: 403 },
      { status: "exhausted", pausedUntil: nowSeconds + 1, lastErrorCode: 429 },
      { status: "exhausted", pausedUntil: null, lastErrorCode: 402 },
      { status: "dead", pausedUntil: null, lastErrorCode: 403 },
      { status: "something-new", pausedUntil: null, lastErrorCode: null },
    ];
    expect(ACCOUNT_STATUSES).toEqual([
      "ok",
      "paused",
      "no_balance",
      "invalid",
      "restricted",
      "reconnect",
    ]);
    for (const sample of samples) {
      expect(ACCOUNT_STATUSES as readonly string[]).toContain(
        accountStatus(sample, now).status,
      );
    }
  });

  test("exposes pause reason and until when paused with a classified reason (#690)", () => {
    const reset = nowSeconds + 30;
    const iso = new Date(reset * 1000).toISOString();
    expect(
      accountStatus(
        {
          status: "exhausted",
          pausedUntil: reset,
          pauseReason: "transient",
          lastErrorCode: 429,
        },
        now,
      ),
    ).toEqual({
      status: "paused",
      pausedUntil: iso,
      pauseReason: "transient",
      pause: { reason: "transient", until: iso },
    });

    // Once the pause expires, the account returns to ok with no pause metadata.
    expect(
      accountStatus(
        {
          status: "exhausted",
          pausedUntil: nowSeconds - 1,
          pauseReason: "transient",
          lastErrorCode: 429,
        },
        now,
      ),
    ).toEqual({ status: "ok", pausedUntil: null });
  });
});
