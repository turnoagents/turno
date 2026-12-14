import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AntigravityLock,
  sha256File,
} from "../src/agents/antigravity-install";
import {
  type CallbackRelayEntry,
  createAntigravityPlanAccounts,
  extractLoopbackCallback,
  relayLoopbackCallback,
} from "../src/agents/antigravity-plan";
import { createAntigravityPlanRoutes } from "../src/agents/antigravity-plan-routes";

describe("#77 Antigravity callback relay on Mac container", () => {
  test("extractLoopbackCallback parses port, path, and state, and rejects non-loopback redirects", () => {
    const ok = extractLoopbackCallback(
      "https://auth.example.test/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A49545%2Fauth%2Fcallback&state=st-123",
    );
    expect(ok).toEqual({
      port: 49545,
      path: "/auth/callback",
      state: "st-123",
    });

    expect(
      extractLoopbackCallback(
        "https://auth.example.test/authorize?redirect_uri=https%3A%2F%2Fother.example.test%2Fcb&state=st-123",
      ),
    ).toBeNull();
  });

  test("rejects wrong state, foreign loginId, replay, expired login, and relays happy path to fake CLI", async () => {
    let receivedUrl = "";
    let hitCount = 0;

    const fakeFetch = (async (url: string | URL | Request) => {
      hitCount += 1;
      receivedUrl = String(url);
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const cliPort = 49545;
    const expectedState = "st-demo-77";
    let currentNow = 1_700_000_000_000;

    const entry: CallbackRelayEntry = {
      ownerUserId: "user-1",
      status: "authorize",
      expiresAt: new Date(currentNow + 60_000).toISOString(),
      callbackPort: cliPort,
      callbackPath: "/auth/callback",
      callbackState: expectedState,
      callbackRelayed: false,
    };

    const wrongState = await relayLoopbackCallback(
      entry,
      "user-1",
      { path: "/auth/callback", query: "ticket=ok&state=wrong-state" },
      { now: () => currentNow, fetch: fakeFetch },
    );
    expect(wrongState).toEqual({
      ok: false,
      status: 403,
      error: "state_mismatch",
    });
    expect(hitCount).toBe(0);

    const foreign = await relayLoopbackCallback(
      entry,
      "user-2",
      { path: "/auth/callback", query: `ticket=ok&state=${expectedState}` },
      { now: () => currentNow, fetch: fakeFetch },
    );
    expect(foreign).toEqual({ ok: false, status: 404, error: "not_found" });
    expect(hitCount).toBe(0);

    const happy = await relayLoopbackCallback(
      entry,
      "user-1",
      { path: "/auth/callback", query: `ticket=demo-1&state=${expectedState}` },
      { now: () => currentNow, fetch: fakeFetch },
    );
    expect(happy).toEqual({ ok: true, status: 200 });
    expect(hitCount).toBe(1);
    expect(receivedUrl).toBe(
      `http://127.0.0.1:${cliPort}/auth/callback?ticket=demo-1&state=${expectedState}`,
    );

    const replay = await relayLoopbackCallback(
      entry,
      "user-1",
      { path: "/auth/callback", query: `ticket=demo-1&state=${expectedState}` },
      { now: () => currentNow, fetch: fakeFetch },
    );
    expect(replay).toEqual({
      ok: false,
      status: 409,
      error: "already_relayed",
    });
    expect(hitCount).toBe(1);

    currentNow += 120_000;
    const expired = await relayLoopbackCallback(
      entry,
      "user-1",
      { path: "/auth/callback", query: `ticket=demo-1&state=${expectedState}` },
      { now: () => currentNow, fetch: fakeFetch },
    );
    expect(expired).toEqual({ ok: false, status: 410, error: "expired" });
  });

  test("concurrent relay calls reserve callbackRelayed before await: one returns 200, the other 409", async () => {
    let fetchCalls = 0;
    let releaseFetch!: () => void;
    const slowFetch = (async () => {
      fetchCalls += 1;
      await new Promise<void>((resolve) => {
        releaseFetch = resolve;
      });
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    // Shared mutable state mirroring `flow.callbackRelayed` via getter/setter proxy in `relayCallback`.
    const flowState = { callbackRelayed: false };
    const makeProxy = (): CallbackRelayEntry => ({
      ownerUserId: "user-1",
      status: "authorize",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      callbackPort: 49545,
      callbackPath: "/auth/callback",
      callbackState: "st-race-77",
      get callbackRelayed() {
        return flowState.callbackRelayed;
      },
      set callbackRelayed(value: boolean) {
        flowState.callbackRelayed = value;
      },
    });

    const firstPromise = relayLoopbackCallback(
      makeProxy(),
      "user-1",
      { path: "/auth/callback", query: "code=ok&state=st-race-77" },
      { fetch: slowFetch },
    );
    const secondPromise = relayLoopbackCallback(
      makeProxy(),
      "user-1",
      { path: "/auth/callback", query: "code=ok&state=st-race-77" },
      { fetch: slowFetch },
    );

    releaseFetch();
    const [first, second] = await Promise.all([firstPromise, secondPromise]);

    const statuses = [first.status, second.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    expect(fetchCalls).toBe(1);
    expect(second).toEqual({
      ok: false,
      status: 409,
      error: "already_relayed",
    });
  });

  test("the callback route relays once: two concurrent POSTs answer 200 and 409", async () => {
    const root = mkdtempSync(join(tmpdir(), "openbot-77-route-"));
    const binary = join(root, "antigravity");
    writeFileSync(
      binary,
      `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "fixtures", "fake-antigravity.ts")}" "$@"\n`,
    );
    chmodSync(binary, 0o755);
    const lock: AntigravityLock = {
      version: "test-1",
      platform: "darwin-arm64",
      url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/test/darwin-arm/cli.tar.gz",
      size: 0,
      archiveSha256: "0".repeat(64),
      binaryName: "antigravity",
      binarySha256: await sha256File(binary),
    };

    let fetchCalls = 0;
    let releaseFetch!: () => void;
    let markFetchEntered!: () => void;
    const fetchEntered = new Promise<void>((resolve) => {
      markFetchEntered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    const accounts = createAntigravityPlanAccounts({
      home: mkdtempSync(join(root, "home-")),
      executable: binary,
      path: process.env.PATH,
      lock,
      extraEnv: {
        FAKE_ANTIGRAVITY_AUTH_MODE: "hang",
        FAKE_ANTIGRAVITY_LINK:
          "https://accounts.google.com/o/oauth2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A5555%2Fauth%2Fcallback&state=st-route-77",
      },
      fetch: (async () => {
        fetchCalls += 1;
        markFetchEntered();
        await gate;
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
    });
    const routes = createAntigravityPlanRoutes({
      accounts,
      requireUser: async (context, next) => {
        context.set("actor", { id: "alice" } as never);
        await next();
      },
    });
    const call = async (method: string, path: string, body?: unknown) =>
      routes.request(`http://127.0.0.1:3001${path}`, {
        method,
        headers:
          body === undefined ? {} : { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    let accountId = "";
    let loginId = "";
    try {
      const added = await call("POST", "/", { label: "Conta da rota" });
      expect(added.status).toBe(201);
      accountId = ((await added.json()) as { account: { id: string } }).account
        .id;

      const started = await call("POST", `/${accountId}/login`);
      expect(started.status).toBe(202);
      let login = (
        (await started.json()) as {
          login: { id: string; url: string; callbackPort: number | null };
        }
      ).login;
      loginId = login.id;
      // The CLI fills the callback port as soon as it prints the Google URL; under a loaded
      // suite that can arrive a moment after `POST /login` answers, so read it like the screen does.
      const deadline = Date.now() + 15_000;
      while (login.callbackPort === null && Date.now() < deadline) {
        await Bun.sleep(25);
        const polled = await call("GET", `/${accountId}/login/${login.id}`);
        login = (
          (await polled.json()) as {
            login: { id: string; url: string; callbackPort: number | null };
          }
        ).login;
      }
      expect(login.callbackPort).toBe(5555);
      const state = new URL(login.url).searchParams.get("state");
      expect(state).toBe("fake");

      const post = () =>
        call("POST", `/${accountId}/login/${login.id}/callback`, {
          path: "/auth/callback",
          query: `code=ok&state=${state}`,
        });
      const first = post();
      const second = post();
      await fetchEntered;
      releaseFetch();
      const statuses = (await Promise.all([first, second]))
        .map((response) => response.status)
        .sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);
      expect(fetchCalls).toBe(1);
    } finally {
      if (loginId) accounts.cancel("alice", loginId);
      if (accountId) await call("DELETE", `/${accountId}`);
      rmSync(root, { recursive: true, force: true });
    }
    // The CLI's callback port can arrive a moment after `POST /login` under load; the poll above
    // may spend up to 5 s, so give this test room beyond the default 5 s (#77 flake).
  }, 30_000);

  test("P2: 502 resets callbackRelayed so retry with same state succeeds until login expires", async () => {
    let currentNow = 1_700_000_000_000;
    let attempt = 0;
    const flakyFetch = (async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error("ECONNREFUSED");
      }
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const entry: CallbackRelayEntry = {
      ownerUserId: "user-1",
      status: "authorize",
      expiresAt: new Date(currentNow + 60_000).toISOString(),
      callbackPort: 49545,
      callbackPath: "/auth/callback",
      callbackState: "st-502-retry",
      callbackRelayed: false,
    };

    const first = await relayLoopbackCallback(
      entry,
      "user-1",
      { path: "/auth/callback", query: "code=ok&state=st-502-retry" },
      { now: () => currentNow, fetch: flakyFetch },
    );
    expect(first).toEqual({
      ok: false,
      status: 502,
      error: "callback_unreachable",
      message:
        "Não foi possível alcançar o serviço local de login. Tente novamente.",
      messageEn:
        "Could not reach the local sign-in callback server. Please try again.",
    });
    expect(entry.callbackRelayed).toBe(false);

    // Retry with same state while login is still valid -> succeeds
    const second = await relayLoopbackCallback(
      entry,
      "user-1",
      { path: "/auth/callback", query: "code=ok&state=st-502-retry" },
      { now: () => currentNow, fetch: flakyFetch },
    );
    expect(second).toEqual({ ok: true, status: 200 });
    expect(entry.callbackRelayed).toBe(true);
    expect(attempt).toBe(2);

    // If a 502 happens and then the login expires, retry is refused with 410
    const expiringEntry: CallbackRelayEntry = {
      ownerUserId: "user-1",
      status: "authorize",
      expiresAt: new Date(currentNow + 1_000).toISOString(),
      callbackPort: 49545,
      callbackPath: "/auth/callback",
      callbackState: "st-502-exp",
      callbackRelayed: false,
    };
    const failBeforeExpiry = await relayLoopbackCallback(
      expiringEntry,
      "user-1",
      { path: "/auth/callback", query: "code=ok&state=st-502-exp" },
      {
        now: () => currentNow,
        fetch: (async () => {
          throw new Error("ECONNREFUSED");
        }) as typeof fetch,
      },
    );
    expect(failBeforeExpiry.status).toBe(502);
    expect(expiringEntry.callbackRelayed).toBe(false);

    currentNow += 5_000;
    const afterExpiry = await relayLoopbackCallback(
      expiringEntry,
      "user-1",
      { path: "/auth/callback", query: "code=ok&state=st-502-exp" },
      { now: () => currentNow, fetch: flakyFetch },
    );
    expect(afterExpiry).toEqual({ ok: false, status: 410, error: "expired" });
  });

  test("P3: rejects any callback path other than the registered callbackPath with 400", async () => {
    let fetchCalls = 0;
    const entry: CallbackRelayEntry = {
      ownerUserId: "user-1",
      status: "authorize",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      callbackPort: 49545,
      callbackPath: "/auth/callback",
      callbackState: "st-path-77",
      callbackRelayed: false,
    };

    const badPath = await relayLoopbackCallback(
      entry,
      "user-1",
      { path: "/other-endpoint", query: "code=ok&state=st-path-77" },
      {
        fetch: (async () => {
          fetchCalls += 1;
          return new Response("ok", { status: 200 });
        }) as typeof fetch,
      },
    );
    expect(badPath).toEqual({
      ok: false,
      status: 400,
      error: "invalid_callback_path",
    });
    expect(entry.callbackRelayed).toBe(false);
    expect(fetchCalls).toBe(0);
  });
});

test("the Tauri relay commands are registered and guarded by the window page (#77)", () => {
  const source = readFileSync(
    join(import.meta.dir, "../../desktop/src-tauri/src/main.rs"),
    "utf8",
  );
  const start = source.indexOf("async fn start_antigravity_callback_relay");
  const stop = source.indexOf("async fn stop_antigravity_callback_relay");
  const handler = source.indexOf("tauri::generate_handler![");
  expect(start).toBeGreaterThan(0);
  expect(stop).toBeGreaterThan(start);
  const startBody = source.slice(start, stop);
  const stopBody = source.slice(stop, handler);
  // Both commands reject a page that is not the app's own window (remote page or iframe).
  expect(startBody).toContain("page_may_use_shell(&window)");
  expect(stopBody).toContain("page_may_use_shell(&window)");
  // And both are actually wired into the app: the P1 of delivery 46 was exactly this missing.
  expect(source.slice(handler)).toContain("start_antigravity_callback_relay,");
  expect(source.slice(handler)).toContain("stop_antigravity_callback_relay,");
});
