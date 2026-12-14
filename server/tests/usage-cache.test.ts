import { describe, expect, test } from "bun:test";
import { createUsageCache } from "../src/model-accounts/usage-cache";

/**
 * #436 — the usage reading is answered from a cache, and the provider is never on the request path.
 *
 * In production `POST /api/me/model-accounts/:id/quota` took 12.3 s and Caddy reported a 502 at
 * 10.6 s, because Bun's idle timeout closed the connection while the handler was starting Python per
 * account. `/api/usage/me` reached 19.5 s reading them one after another. The fix is a cache with
 * stale-while-revalidate: the answer is immediate, the refresh happens behind it, and a failed
 * refresh keeps what the person was looking at.
 */

const READING = {
  plan: "max",
  windows: [
    { key: "session", usedPercent: 12, resetAt: null, scope: "account" },
  ],
  unavailableReason: null,
};

/** A source whose reads the test releases by hand, so "in flight" is a fact, not a race. */
function controlledSource() {
  const calls: Array<{
    owner: string;
    account: string;
    resolve: (value: typeof READING) => void;
    reject: (error: Error) => void;
  }> = [];
  return {
    calls,
    read: (owner: string, account: string) =>
      new Promise<typeof READING>((resolve, reject) => {
        calls.push({ owner, account, resolve, reject });
      }),
  };
}

/** Lets every pending microtask run, which is enough for a `.then` chain on resolved promises. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a reading that is fresh", () => {
  test("is answered without touching the provider again", async () => {
    const source = controlledSource();
    const cache = createUsageCache(source.read);

    const first = cache.peek("person-1", "account-1");
    // Nothing held: the answer is immediate, and it says so.
    expect(first.usage).toBeNull();
    expect(first.fetchedAt).toBeNull();
    expect(first.stale).toBe(true);
    expect(source.calls).toHaveLength(1);

    source.calls[0]?.resolve(READING);
    await settle();

    const second = cache.peek("person-1", "account-1");
    expect(second.usage).toEqual(READING);
    expect(second.stale).toBe(false);
    expect(second.fetchedAt).not.toBeNull();
    // The fresh reading did not start another read.
    expect(source.calls).toHaveLength(1);
  });
});

describe("a reading that went stale", () => {
  test("is still answered at once, and the refresh happens behind it", async () => {
    let clock = 1_000_000;
    const source = controlledSource();
    const cache = createUsageCache(source.read, {
      staleAfterMs: 60_000,
      now: () => clock,
    });

    cache.peek("person-1", "account-1");
    source.calls[0]?.resolve(READING);
    await settle();

    clock += 60_001;
    const stale = cache.peek("person-1", "account-1");
    // The person sees the last reading, not a spinner, and the call starts in the background.
    expect(stale.usage).toEqual(READING);
    expect(stale.stale).toBe(true);
    expect(source.calls).toHaveLength(2);

    // The background refresh replaces it.
    source.calls[1]?.resolve({ ...READING, plan: "pro" });
    await settle();
    expect(cache.peek("person-1", "account-1").usage?.plan).toBe("pro");
    expect(cache.peek("person-1", "account-1").stale).toBe(false);
  });
});

describe("simultaneous callers", () => {
  test("one refresh per account, whatever the number of screens", async () => {
    const source = controlledSource();
    const cache = createUsageCache(source.read);

    // Five rings opening together, as `useQueries` does.
    for (let index = 0; index < 5; index++) cache.peek("person-1", "account-1");
    expect(source.calls).toHaveLength(1);

    source.calls[0]?.resolve(READING);
    await settle();

    // And a stale reading asked for twice in the same tick refreshes once.
    const cache2 = createUsageCache(source.read, {
      staleAfterMs: 0,
      now: () => 1_000,
    });
    cache2.peek("person-1", "account-2");
    source.calls[1]?.resolve(READING);
    await settle();
    cache2.peek("person-1", "account-2");
    cache2.peek("person-1", "account-2");
    const account2Calls = source.calls.filter(
      (call) => call.account === "account-2",
    );
    expect(account2Calls).toHaveLength(2);
  });

  test("different people count as different entries", async () => {
    const source = controlledSource();
    const cache = createUsageCache(source.read);
    cache.peek("person-1", "account-1");
    cache.peek("person-2", "account-1");
    expect(source.calls).toHaveLength(2);
    expect(source.calls[0]?.owner).toBe("person-1");
    expect(source.calls[1]?.owner).toBe("person-2");
  });
});

describe("a refresh that fails", () => {
  test("keeps the last reading instead of emptying the screen", async () => {
    let clock = 1_000_000;
    const source = controlledSource();
    const cache = createUsageCache(source.read, {
      staleAfterMs: 1_000,
      now: () => clock,
    });

    cache.peek("person-1", "account-1");
    source.calls[0]?.resolve(READING);
    await settle();

    clock += 5_000;
    cache.peek("person-1", "account-1");
    source.calls[1]?.reject(new Error("the helper timed out"));
    await settle();

    const after = cache.peek("person-1", "account-1");
    expect(after.usage).toEqual(READING);
    // It is old, and it says so; the next request tries again.
    expect(after.stale).toBe(true);
    expect(source.calls).toHaveLength(3);
  });

  test("with no reading at all, nothing is stored and the next request tries again", async () => {
    const source = controlledSource();
    const cache = createUsageCache(source.read);

    cache.peek("person-1", "account-1");
    source.calls[0]?.reject(new Error("python not found"));
    await settle();

    expect(cache.held("person-1", "account-1").usage).toBeNull();
    cache.peek("person-1", "account-1");
    expect(source.calls).toHaveLength(2);
  });
});

describe("a caller that must not start work", () => {
  test("held() never asks the provider", () => {
    const source = controlledSource();
    const cache = createUsageCache(source.read);
    expect(cache.held("person-1", "account-1").usage).toBeNull();
    expect(source.calls).toHaveLength(0);
  });

  test("load() is the one that can be awaited", async () => {
    const source = controlledSource();
    const cache = createUsageCache(source.read);
    const loading = cache.load("person-1", "account-1");
    source.calls[0]?.resolve(READING);
    await loading;
    expect(cache.held("person-1", "account-1").usage).toEqual(READING);
  });
});
