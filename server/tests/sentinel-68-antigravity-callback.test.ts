import { describe, expect, test } from "bun:test";
import {
  type CallbackRelayEntry,
  relayLoopbackCallback,
} from "../src/agents/antigravity-plan";

const future = () => new Date(Date.now() + 60_000).toISOString();

function makeEntry(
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

describe("Sentinel 68 — Antigravity loopback callback 5xx retry vs 4xx consume (#77)", () => {
  test("HTTP 5xx from the CLI resets callbackRelayed and returns 502 so retry succeeds", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      if (calls === 1) return new Response("internal error", { status: 503 });
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    const relay = makeEntry();
    const first = await relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/auth/callback", query: "code=abc&state=state-1" },
      { fetch: fetchFn },
    );
    expect(first).toMatchObject({
      ok: false,
      status: 502,
      error: "callback_cli_error",
    });
    expect(first.message).toBeTruthy();
    expect(first.messageEn).toBeTruthy();
    expect(relay.callbackRelayed).toBe(false);

    const retry = await relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/auth/callback", query: "code=abc&state=state-1" },
      { fetch: fetchFn },
    );
    expect(retry).toMatchObject({ ok: true, status: 200 });
    expect(relay.callbackRelayed).toBe(true);
    expect(calls).toBe(2);
  });

  test("HTTP 4xx from the CLI consumes the callback with clear pt-BR and en messages", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response("bad request", { status: 400 });
    }) as unknown as typeof fetch;

    const relay = makeEntry();
    const first = await relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/auth/callback", query: "code=bad&state=state-1" },
      { fetch: fetchFn },
    );
    expect(first).toMatchObject({ ok: true, status: 400 });
    expect(first.message).toContain("recusado");
    expect(first.messageEn).toContain("rejected");
    expect(relay.callbackRelayed).toBe(true);

    const second = await relayLoopbackCallback(
      relay,
      "owner-1",
      { path: "/auth/callback", query: "code=bad&state=state-1" },
      { fetch: fetchFn },
    );
    expect(second).toMatchObject({
      ok: false,
      status: 409,
      error: "already_relayed",
    });
    expect(calls).toBe(1);
  });
});
