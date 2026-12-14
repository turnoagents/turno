import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { client, tryClient } from "@/lib/client";
import {
  installRefusalMessage,
  ONLY_ITS_OWN_APP,
  reenterInstall,
} from "@/lib/desktop/install";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010/channel/x" });
});
afterAll(() => {
  GlobalRegistrator.unregister();
});

type Shell = {
  __TAURI_INTERNALS__?: {
    transformCallback: () => number;
    invoke: (command: string) => Promise<unknown>;
  };
};

test("a browser without the desktop has no silent re-entry", async () => {
  expect(await reenterInstall()).toBe(false);
});

test("a refused session is exchanged in place and the request retried once", async () => {
  const seen: string[] = [];
  let invokes = 0;
  (window as unknown as Shell).__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async (command: string) => {
      invokes += 1;
      expect(command).toBe("install_entry_code");
      return "code-1";
    },
  };
  const original = globalThis.fetch;
  let me = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push(url);
    if (url.startsWith("/api/install/enter")) {
      // #629: the page asks for JSON, so the cookie arrives on a 200 and not a 303.
      expect(new Headers(init?.headers).get("accept")).toBe("application/json");
      return Response.json({ ok: true });
    }
    me += 1;
    return me === 2
      ? Response.json({ user: { id: "dev-local-user" } })
      : Response.json({ error: ONLY_ITS_OWN_APP }, { status: 403 });
  }) as unknown as typeof fetch;
  try {
    const answered = await tryClient("/api/me");
    expect(answered.status).toBe(200);
    expect(invokes).toBe(1);
    expect(seen[1]).toContain(
      "/api/install/enter?code=code-1&to=%2Fchannel%2Fx",
    );

    // A second refusal inside the minute is not another exchange; the boundary can show the page.
    await Bun.sleep(5);
    const refused = await tryClient("/api/me");
    expect(refused.status).toBe(403);
    expect(invokes).toBe(1);
  } finally {
    globalThis.fetch = original;
    delete (window as unknown as Shell).__TAURI_INTERNALS__;
  }
});

test("a failed exchange retries in seconds, not after the whole minute (#629)", async () => {
  const { reenterInstall: fresh } = await import(
    `@/lib/desktop/install?failure=${Date.now()}`
  );
  let invokes = 0;
  (window as unknown as Shell).__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async () => {
      invokes += 1;
      if (invokes === 1) throw new Error("The local app did not answer.");
      return "code-3";
    },
  };
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  globalThis.fetch = (async () =>
    Response.json({ ok: true })) as unknown as typeof fetch;
  try {
    await expect(fresh()).rejects.toThrow("The local app did not answer.");
    // The old lock made every request fail for a minute. Ten seconds later it tries again.
    now += 10_001;
    expect(await fresh()).toBe(true);
    expect(invokes).toBe(2);
  } finally {
    Date.now = originalNow;
    globalThis.fetch = originalFetch;
    delete (window as unknown as Shell).__TAURI_INTERNALS__;
  }
});

test("an app open for six hours renews before the session expires (#629)", async () => {
  const originalNow = Date.now;
  let now = 10_000_000;
  Date.now = () => now;
  const mod = await import(`@/lib/desktop/install?renew=${Math.random()}`);
  let invokes = 0;
  (window as unknown as Shell).__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async () => {
      invokes += 1;
      return "code-4";
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    Response.json({ ok: true })) as unknown as typeof fetch;
  try {
    expect(await mod.renewInstallBeforeExpiry()).toBe(false);
    now += mod.RENEW_AFTER_MS + 1;
    expect(await mod.renewInstallBeforeExpiry()).toBe(true);
    expect(invokes).toBe(1);
  } finally {
    Date.now = originalNow;
    globalThis.fetch = originalFetch;
    delete (window as unknown as Shell).__TAURI_INTERNALS__;
  }
});

test("the install refusal is shown in the person's language (#629)", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    Response.json(
      { error: ONLY_ITS_OWN_APP },
      { status: 403 },
    )) as unknown as typeof fetch;
  try {
    await expect(client("/api/me")).rejects.toThrow(installRefusalMessage());
  } finally {
    globalThis.fetch = original;
  }
});

test("requests refused together share one exchange, and a late one is only tried again", async () => {
  const { reenterInstall: fresh } = await import(
    `@/lib/desktop/install?together=${Date.now()}`
  );
  let invokes = 0;
  (window as unknown as Shell).__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async () => {
      invokes += 1;
      await Bun.sleep(20);
      return "code-2";
    },
  };
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response("ok", { status: 200 })) as unknown as typeof fetch;
  try {
    const asked = Date.now();
    expect(
      await Promise.all([fresh(asked), fresh(asked), fresh(asked)]),
    ).toEqual([true, true, true]);
    expect(invokes).toBe(1);
    // It left before the exchange finished and met the refusal after it.
    expect(await fresh(asked)).toBe(true);
    // It left with the new cookie and was refused all the same: no loop.
    await Bun.sleep(5);
    expect(await fresh(Date.now())).toBe(false);
    expect(invokes).toBe(1);
  } finally {
    globalThis.fetch = original;
    delete (window as unknown as Shell).__TAURI_INTERNALS__;
  }
});
