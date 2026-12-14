import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { InstallConfig } from "../src/config";
import { createInstallRoutes, safeDestination } from "../src/install-routes";
import {
  INSTALL_COOKIE,
  INSTALL_HEADER,
  INSTALL_SETUP_REFUSAL,
  installRefusal,
} from "../src/install-token";

const root = mkdtempSync(join(tmpdir(), "install-routes-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TOKEN = "b".repeat(32);
const CONTAINER = { thisMachineOnly: false, hosts: [] };

function appFor(config: InstallConfig): Hono {
  const app = new Hono();
  app.route("/api/install", createInstallRoutes(config));
  return app;
}

function cookieFrom(response: Response): string {
  const set = response.headers.get("set-cookie") ?? "";
  const first = set.split(";")[0] ?? "";
  return first;
}

test("the entry code needs the header; the enter sets an HttpOnly cookie and only internal to", async () => {
  const app = appFor({ token: TOKEN });
  const denied = await app.request("/api/install/entry-code", {
    method: "POST",
  });
  expect(denied.status).toBe(403);
  expect(await denied.json()).toEqual({ error: INSTALL_SETUP_REFUSAL });

  const issued = await app.request("/api/install/entry-code", {
    method: "POST",
    headers: { [INSTALL_HEADER]: TOKEN },
  });
  expect(issued.status).toBe(200);
  expect(issued.headers.get("cache-control")).toBe("no-store");
  const { code } = (await issued.json()) as { code: string };

  const entered = await app.request(
    `/api/install/enter?code=${encodeURIComponent(code)}&to=/settings/this-computer`,
  );
  expect(entered.status).toBe(303);
  expect(entered.headers.get("location")).toBe("/settings/this-computer");
  expect(entered.headers.get("cache-control")).toBe("no-store");
  expect(entered.headers.get("referrer-policy")).toBe("no-referrer");
  const cookie = cookieFrom(entered);
  expect(cookie.startsWith(`${INSTALL_COOKIE}=`)).toBe(true);
  expect(entered.headers.get("set-cookie")).toContain("HttpOnly");
  expect(entered.headers.get("set-cookie")).toContain("SameSite=Strict");
  expect(
    installRefusal(
      CONTAINER,
      { token: TOKEN },
      new Request("http://127.0.0.1/", { headers: { cookie } }),
    ),
  ).toBeNull();

  const replayed = await app.request(
    `/api/install/enter?code=${encodeURIComponent(code)}&to=/settings`,
  );
  expect(replayed.status).toBe(303);
  expect(replayed.headers.get("location")).toBe("/");
});

/*
 * #629: the page renews with a JSON request, so the cookie is set on a 200 it can read instead of
 * on a 303 a WebView would have to follow. A navigation still gets the redirect.
 */
test("the page's JSON renewal sets the same cookie and answers 200", async () => {
  const app = appFor({ token: TOKEN });
  const issued = await app.request("/api/install/entry-code", {
    method: "POST",
    headers: { [INSTALL_HEADER]: TOKEN },
  });
  const { code } = (await issued.json()) as { code: string };

  const entered = await app.request(
    `/api/install/enter?code=${encodeURIComponent(code)}&to=/channel/x`,
    { headers: { accept: "application/json" } },
  );
  expect(entered.status).toBe(200);
  expect(entered.headers.get("location")).toBeNull();
  expect(entered.headers.get("cache-control")).toBe("no-store");
  expect(entered.headers.get("set-cookie")).toContain(`${INSTALL_COOKIE}=`);
  expect(entered.headers.get("set-cookie")).toContain("HttpOnly");
  expect(await entered.json()).toEqual({ ok: true });
  const cookie = cookieFrom(entered);
  expect(
    installRefusal(
      CONTAINER,
      { token: TOKEN },
      new Request("http://127.0.0.1/", { headers: { cookie } }),
    ),
  ).toBeNull();
});

/*
 * The two limits used to share a counter by address. On the Mac every request arrives from the
 * engine's gateway, so a command inside the Bot could spend the app's budget and leave the owner
 * with "Try again in a minute". These are the two directions of that bug, plus the valid code.
 */
test("guesses at one route never lock the owner out of the other", async () => {
  const app = appFor({ token: TOKEN });
  for (let index = 0; index < 31; index += 1) {
    const guessed = await app.request("/api/install/enter?code=guess");
    expect(guessed.status).toBe(303);
    expect(guessed.headers.get("location")).toBe("/");
  }

  const issued = await app.request("/api/install/entry-code", {
    method: "POST",
    headers: { [INSTALL_HEADER]: TOKEN },
  });
  expect(issued.status).toBe(200);
  const { code } = (await issued.json()) as { code: string };

  const entered = await app.request(
    `/api/install/enter?code=${encodeURIComponent(code)}&to=/channel/x`,
  );
  expect(entered.status).toBe(303);
  expect(entered.headers.get("location")).toBe("/channel/x");

  // The other direction: eleven wrong secrets do not stop the twelfth, correct one.
  for (let index = 0; index < 10; index += 1) {
    const wrong = await app.request("/api/install/entry-code", {
      method: "POST",
      headers: { [INSTALL_HEADER]: `${TOKEN}-${index}` },
    });
    expect(wrong.status).toBe(403);
  }
  const over = await app.request("/api/install/entry-code", {
    method: "POST",
    headers: { [INSTALL_HEADER]: `${TOKEN}-over` },
  });
  expect(over.status).toBe(429);
  const correct = await app.request("/api/install/entry-code", {
    method: "POST",
    headers: { [INSTALL_HEADER]: TOKEN },
  });
  expect(correct.status).toBe(200);
});

test("a destination is an internal path, never another site or a control character", () => {
  expect(safeDestination(undefined)).toBe("/");
  expect(safeDestination("/ok?x=1#f")).toBe("/ok?x=1#f");
  expect(safeDestination("/./")).toBe("/");
  expect(safeDestination("/@evil.example")).toBe("/@evil.example");
  expect(safeDestination(" /evil")).toBe("/evil");
  for (const hostile of [
    "https://evil.example/",
    "//evil.example/",
    "/.//evil.example",
    "/x/..//evil.example",
    "/%2e//evil.example",
    "/%2E%2E//evil.example",
    "/a/../..//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "/\r/evil.example",
    "/\u007f/evil.example",
    "javascript:alert(1)",
    "data:text/html,hi",
  ]) {
    expect(safeDestination(hostile)).toBe("/");
  }
});

test("the enter route applies the same destination rule after decoding", async () => {
  const app = appFor({ token: TOKEN });
  const destinations: Array<[string, string]> = [
    ["https%3A%2F%2Fevil.example%2F", "/"],
    ["%2F%2Fevil.example%2F", "/"],
    ["%2F.%2F%2Fevil.example", "/"],
    ["%2F%2F%2E%2Fevil.example", "/"],
    ["%2F%5Cevil.example", "/"],
    ["%2F%09%2Fevil.example", "/"],
    ["%2F%0A%2Fevil.example", "/"],
    ["%2F%0D%2Fevil.example", "/"],
    ["%2F.%2F", "/"],
    ["%2F%40evil.example", "/@evil.example"],
    ["%2Fok%3Fx%3D1%23f", "/ok?x=1#f"],
  ];
  for (const [to, expected] of destinations) {
    const issued = await app.request("/api/install/entry-code", {
      method: "POST",
      headers: { [INSTALL_HEADER]: TOKEN },
    });
    const { code } = (await issued.json()) as { code: string };
    const entered = await app.request(
      `/api/install/enter?code=${encodeURIComponent(code)}&to=${to}`,
    );
    expect(entered.status).toBe(303);
    expect(entered.headers.get("location")).toBe(expected);
  }
});

test("a staged rotation takes both secrets, and confirm ends the old header and cookie", async () => {
  const file = join(root, "token");
  const config: InstallConfig = { file };
  const app = appFor(config);
  writeFileSync(file, `${TOKEN}\n`, { mode: 0o400 });

  const before = await app.request("/api/install/entry-code", {
    method: "POST",
    headers: { [INSTALL_HEADER]: TOKEN },
  });
  const { code } = (await before.json()) as { code: string };
  const entered = await app.request(`/api/install/enter?code=${code}&to=/`);
  const oldCookie = cookieFrom(entered);

  const missing = await app.request("/api/install/rotate", {
    method: "POST",
    headers: { [INSTALL_HEADER]: TOKEN },
  });
  expect(missing.status).toBe(400);

  const same = await app.request("/api/install/rotate", {
    method: "POST",
    headers: { [INSTALL_HEADER]: TOKEN, "content-type": "application/json" },
    body: JSON.stringify({ token: TOKEN }),
  });
  expect(same.status).toBe(400);

  const next = "f".repeat(32);
  const staged = await app.request("/api/install/rotate", {
    method: "POST",
    headers: { [INSTALL_HEADER]: TOKEN, "content-type": "application/json" },
    body: JSON.stringify({ token: next }),
  });
  expect(staged.status).toBe(200);
  expect(await staged.json()).toEqual({ token: next, pending: true });
  expect(readFileSync(file, "utf8").trim()).toBe(TOKEN);

  // During the exchange the app can still be opened with either secret.
  for (const token of [TOKEN, next]) {
    const issued = await app.request("/api/install/entry-code", {
      method: "POST",
      headers: { [INSTALL_HEADER]: token },
    });
    expect(issued.status).toBe(200);
  }
  for (const [token, expected] of [
    [TOKEN, true],
    [next, true],
  ] as const) {
    const state = await app.request("/api/install/state", {
      headers: { [INSTALL_HEADER]: token },
    });
    expect(state.status).toBe(200);
    expect(await state.json()).toEqual({ pending: expected });
  }
  const stranger = await app.request("/api/install/state");
  expect(stranger.status).toBe(403);

  const wrongConfirm = await app.request("/api/install/rotate/confirm", {
    method: "POST",
    headers: { [INSTALL_HEADER]: TOKEN },
  });
  expect(wrongConfirm.status).toBe(403);
  const confirmed = await app.request("/api/install/rotate/confirm", {
    method: "POST",
    headers: { [INSTALL_HEADER]: next },
  });
  expect(confirmed.status).toBe(200);
  expect(await confirmed.json()).toEqual({ token: next });
  expect(readFileSync(file, "utf8").trim()).toBe(next);

  const oldHeader = await app.request("/api/install/entry-code", {
    method: "POST",
    headers: { [INSTALL_HEADER]: TOKEN },
  });
  expect(oldHeader.status).toBe(403);
  expect(
    installRefusal(
      CONTAINER,
      config,
      new Request("http://127.0.0.1/", { headers: { cookie: oldCookie } }),
    ),
  ).toBe(INSTALL_SETUP_REFUSAL);
  const newHeader = await app.request("/api/install/entry-code", {
    method: "POST",
    headers: { [INSTALL_HEADER]: next },
  });
  expect(newHeader.status).toBe(200);

  const stateAfter = await app.request("/api/install/state", {
    headers: { [INSTALL_HEADER]: next },
  });
  expect(await stateAfter.json()).toEqual({ pending: false });
});

test("a staged rotation can be cancelled with the current secret", async () => {
  const file = join(root, "cancel-token");
  const config: InstallConfig = { file };
  const app = appFor(config);
  writeFileSync(file, `${TOKEN}\n`, { mode: 0o400 });
  const next = "9".repeat(32);
  const staged = await app.request("/api/install/rotate", {
    method: "POST",
    headers: { [INSTALL_HEADER]: TOKEN, "content-type": "application/json" },
    body: JSON.stringify({ token: next }),
  });
  expect(staged.status).toBe(200);
  const cancelled = await app.request("/api/install/rotate/cancel", {
    method: "POST",
    headers: { [INSTALL_HEADER]: TOKEN },
  });
  expect(cancelled.status).toBe(200);
  const newHeader = await app.request("/api/install/entry-code", {
    method: "POST",
    headers: { [INSTALL_HEADER]: next },
  });
  expect(newHeader.status).toBe(403);
  const confirm = await app.request("/api/install/rotate/confirm", {
    method: "POST",
    headers: { [INSTALL_HEADER]: next },
  });
  expect(confirm.status).toBe(409);
});
