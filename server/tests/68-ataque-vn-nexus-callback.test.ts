/**
 * Sentinel attack suite for Nexus delivery 63 (#77 callback relay) on top of 778ff2d27.
 *
 * The delivery claims: a 502 does not consume the callback (retry works until expiry), a callback
 * path different from the one registered at start is refused with 400 without consuming, and the
 * paste field is available during any active login. These attacks exercise the first two directly
 * and the URL shape the paste field sends.
 */
import { describe, expect, test } from "bun:test";
import {
  type CallbackRelayEntry,
  relayLoopbackCallback,
} from "../src/agents/antigravity-plan";

const future = () => new Date(Date.now() + 60_000).toISOString();

function entry(
  overrides: Partial<CallbackRelayEntry> = {},
): CallbackRelayEntry {
  return {
    ownerUserId: "owner-1",
    status: "authorize",
    expiresAt: future(),
    callbackPort: 49545,
    callbackPath: "/auth/callback",
    callbackState: "state-1",
    callbackRelayed: false,
    ...overrides,
  };
}

describe("#77 callback relay: 502, path and concurrency", () => {
  test("a 502 does not consume the callback: the same state can retry until the login expires", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      if (calls === 1) throw new Error("ECONNREFUSED");
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    const relay = entry();
    const first = await relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/auth/callback", query: "code=abc&state=state-1" },
      { fetch: fetchFn },
    );
    expect(first).toMatchObject({
      ok: false,
      status: 502,
      error: "callback_unreachable",
    });
    expect(relay.callbackRelayed).toBe(false);

    const second = await relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/auth/callback", query: "code=abc&state=state-1" },
      { fetch: fetchFn },
    );
    expect(second).toMatchObject({ ok: true, status: 200 });
    expect(relay.callbackRelayed).toBe(true);
    expect(calls).toBe(2);
  });

  test("after a 502, the expired login gives 410 instead of a third fetch", async () => {
    let now = Date.parse("2026-12-09T12:00:00.000Z");
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const relay = entry({
      expiresAt: new Date(now + 1_000).toISOString(),
    });
    expect(
      await relayLoopbackCallback(
        relay,
        "owner-1",
        { path: "/auth/callback", query: "state=state-1" },
        { now: () => now, fetch: fetchFn },
      ),
    ).toMatchObject({ status: 502 });
    now += 2_000;
    expect(
      await relayLoopbackCallback(
        relay,
        "owner-1",
        { path: "/auth/callback", query: "state=state-1" },
        { now: () => now, fetch: fetchFn },
      ),
    ).toMatchObject({ status: 410, error: "expired" });
    expect(calls).toBe(1);
    expect(relay.callbackRelayed).toBe(false);
  });

  test("a different callback path is 400 without consuming; the registered path still works", async () => {
    let calls = 0;
    const seen: string[] = [];
    const fetchFn = (async (url: string | URL | Request) => {
      calls += 1;
      seen.push(String(url));
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    const relay = entry();
    const wrong = await relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/evil/callback", query: "code=abc&state=state-1" },
      { fetch: fetchFn },
    );
    expect(wrong).toMatchObject({
      ok: false,
      status: 400,
      error: "invalid_callback_path",
    });
    expect(calls).toBe(0);
    expect(relay.callbackRelayed).toBe(false);

    const ok = await relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/auth/callback", query: "code=abc&state=state-1" },
      { fetch: fetchFn },
    );
    expect(ok).toMatchObject({ ok: true, status: 200 });
    expect(seen[0]).toBe(
      "http://127.0.0.1:49545/auth/callback?code=abc&state=state-1",
    );
  });

  test("omitting the path relays to the path registered at start, never to one from the request", async () => {
    let seen = "";
    const fetchFn = (async (url: string | URL | Request) => {
      seen = String(url);
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    const relay = entry({ callbackPath: "/deep/cb" });
    const result = await relayLoopbackCallback(
      relay,
      "owner-1",
      { query: "code=abc&state=state-1" },
      { fetch: fetchFn },
    );
    expect(result).toMatchObject({ ok: true, status: 200 });
    expect(seen).toBe("http://127.0.0.1:49545/deep/cb?code=abc&state=state-1");
  });

  test("two concurrent relays make exactly one fetch; the second is 409", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchFn = (async () => {
      calls += 1;
      await gate;
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    const relay = entry();
    const first = relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/auth/callback", query: "state=state-1" },
      { fetch: fetchFn },
    );
    const second = relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/auth/callback", query: "state=state-1" },
      { fetch: fetchFn },
    );
    expect(await second).toMatchObject({
      ok: false,
      status: 409,
      error: "already_relayed",
    });
    release();
    expect(await first).toMatchObject({ ok: true, status: 200 });
    expect(calls).toBe(1);
  });

  test("a 502 under concurrency frees the slot for one retry, not for two at once", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchFn = (async () => {
      calls += 1;
      if (calls === 1) {
        await gate;
        throw new Error("ECONNREFUSED");
      }
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    const relay = entry();
    const first = relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/auth/callback", query: "state=state-1" },
      { fetch: fetchFn },
    );
    const second = relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/auth/callback", query: "state=state-1" },
      { fetch: fetchFn },
    );
    expect(await second).toMatchObject({ status: 409 });
    release();
    expect(await first).toMatchObject({ status: 502 });

    const retry = await relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/auth/callback", query: "state=state-1" },
      { fetch: fetchFn },
    );
    expect(retry).toMatchObject({ ok: true, status: 200 });
    expect(calls).toBe(2);
  });

  test("state, owner and malformed queries are refused without a fetch", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    const relay = entry();
    expect(
      await relayLoopbackCallback(
        relay,
        "owner-2",
        { path: "/auth/callback", query: "state=state-1" },
        { fetch: fetchFn },
      ),
    ).toMatchObject({ status: 404 });
    expect(
      await relayLoopbackCallback(
        relay,
        "owner-1",
        { path: "/auth/callback", query: "state=other" },
        { fetch: fetchFn },
      ),
    ).toMatchObject({ status: 403, error: "state_mismatch" });
    expect(
      await relayLoopbackCallback(
        relay,
        "owner-1",
        { path: "/auth/callback", query: "state=state-1\r\nX: y" },
        { fetch: fetchFn },
      ),
    ).toMatchObject({ status: 400, error: "invalid_query" });
    expect(
      await relayLoopbackCallback(
        relay,
        "owner-1",
        {
          path: "/auth/callback",
          query: `state=state-1&x=${"a".repeat(8_200)}`,
        },
        { fetch: fetchFn },
      ),
    ).toMatchObject({ status: 400, error: "invalid_query" });
    expect(calls).toBe(0);
    expect(relay.callbackRelayed).toBe(false);
  });

  test("the query is appended to the loopback URL and cannot change its host", async () => {
    let seen = "";
    const fetchFn = (async (url: string | URL | Request) => {
      seen = String(url);
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    const relay = entry();
    const result = await relayLoopbackCallback(
      relay,
      "owner-1",
      {
        path: "/auth/callback",
        query: "state=state-1&next=https://evil.example&code=abc",
      },
      { fetch: fetchFn },
    );
    expect(result).toMatchObject({ ok: true, status: 200 });
    const target = new URL(seen);
    expect(target.host).toBe("127.0.0.1:49545");
    expect(target.pathname).toBe("/auth/callback");
  });

  test("a site that returns an HTTP error is still a consumed callback (single-use by the CLI)", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response("bad request", { status: 400 });
    }) as unknown as typeof fetch;
    const relay = entry();
    const first = await relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/auth/callback", query: "state=state-1" },
      { fetch: fetchFn },
    );
    expect(first).toMatchObject({ ok: true, status: 400 });
    expect(relay.callbackRelayed).toBe(true);
    expect(
      await relayLoopbackCallback(
        relay,
        "owner-1",
        { path: "/auth/callback", query: "state=state-1" },
        { fetch: fetchFn },
      ),
    ).toMatchObject({ status: 409 });
    expect(calls).toBe(1);
  });
});
