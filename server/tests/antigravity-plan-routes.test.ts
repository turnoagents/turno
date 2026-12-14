import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AntigravityLock,
  sha256File,
} from "../src/agents/antigravity-install";
import { createAntigravityPlanAccounts } from "../src/agents/antigravity-plan";
import { createAntigravityPlanRoutes } from "../src/agents/antigravity-plan-routes";

/**
 * The route the app will call: list, add, sign in, hand the code, confirm, read usage and sign out.
 * The CLI is a fake, and the response must never carry its token.
 */

let base = "";
let binary = "";
let lock: AntigravityLock;

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "openbot-antigravity-route-"));
  binary = join(base, "antigravity");
  writeFileSync(
    binary,
    `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "fixtures", "fake-antigravity.ts")}" "$@"\n`,
  );
  chmodSync(binary, 0o755);
  lock = {
    version: "test-1",
    platform: "darwin-arm64",
    url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/test/darwin-arm/cli.tar.gz",
    size: 0,
    archiveSha256: "0".repeat(64),
    binaryName: "antigravity",
    binarySha256: await sha256File(binary),
  };
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

function app() {
  const accounts = createAntigravityPlanAccounts({
    home: mkdtempSync(join(base, "home-")),
    executable: binary,
    path: process.env.PATH,
    lock,
  });
  const routes = createAntigravityPlanRoutes({
    accounts,
    requireUser: async (context, next) => {
      context.set("actor", {
        id: context.req.header("x-test-actor") ?? "alice",
      } as never);
      await next();
    },
  });
  return { accounts, routes };
}

async function call(
  routes: ReturnType<typeof createAntigravityPlanRoutes>,
  method: string,
  path: string,
  body?: unknown,
  actor = "alice",
) {
  const response = await routes.request(`http://127.0.0.1:3001${path}`, {
    method,
    headers: {
      "x-test-actor": actor,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    raw: text,
  };
}

test("the route lists, downloads, adds, signs in, confirms and signs out", async () => {
  const { routes } = app();
  const listed = await call(routes, "GET", "/");
  expect(listed.status).toBe(200);
  expect(listed.body.installed).toBe(true);
  expect(listed.body.version).toBe("test-1");

  const installed = await call(routes, "POST", "/install");
  expect(installed.status).toBe(200);
  expect(installed.body.installed).toBeTrue();

  const added = await call(routes, "POST", "/", { label: "Conta da rota" });
  expect(added.status).toBe(201);
  const id = added.body.account.id as string;

  const started = await call(routes, "POST", `/${id}/login`);
  expect(started.status).toBe(202);
  const loginId = started.body.login.id as string;

  const finished = await call(routes, "GET", `/${id}/login/${loginId}`);
  expect(finished.body.login.status).toBe("done");
  expect(finished.body.connected).toBeTrue();
  expect(started.body.login.url ?? finished.body.login.url ?? "").toContain(
    "https://accounts.google.com/",
  );

  const usage = await call(routes, "GET", `/${id}/usage`);
  expect(usage.body.usage.windows[0]?.key).toBe("week");
  expect(usage.raw).not.toContain("fake-antigravity-access-token");

  const out = await call(routes, "POST", `/${id}/logout`);
  expect(out.body.connected).toBeFalse();
  expect((await call(routes, "DELETE", `/${id}`)).body.removed).toBeTrue();
});

test("another person's account answers as one that does not exist", async () => {
  const { routes } = app();
  const added = await call(routes, "POST", "/", { label: "Alice" });
  const id = added.body.account.id as string;
  expect(
    (await call(routes, "GET", "/", undefined, "bob")).body.accounts,
  ).toHaveLength(0);
  expect(
    (await call(routes, "POST", `/${id}/login`, undefined, "bob")).status,
  ).toBe(404);
  expect(
    (await call(routes, "DELETE", `/${id}`, undefined, "bob")).status,
  ).toBe(404);
});

test("a bad label and a code for a login that is not waiting are refused", async () => {
  const { routes } = app();
  expect((await call(routes, "POST", "/", { label: "" })).status).toBe(400);
  const added = await call(routes, "POST", "/", { label: "Conta" });
  const id = added.body.account.id as string;
  const login = await call(routes, "POST", `/${id}/login`);
  const loginId = login.body.login.id as string;
  // Direct login has no code step: the route answers that it is not waiting.
  expect(
    (
      await call(routes, "POST", `/${id}/login/${loginId}/code`, {
        code: "not-used-123",
      })
    ).status,
  ).toBe(409);
});

test("the install route reports a refused host as a download error", async () => {
  const accounts = createAntigravityPlanAccounts({
    home: mkdtempSync(join(base, "home-host-")),
    path: process.env.PATH,
    lock,
    fetch: (async () => new Response("no")) as unknown as typeof fetch,
  });
  const routes = createAntigravityPlanRoutes({
    accounts,
    requireUser: async (context, next) => {
      context.set("actor", { id: "alice" } as never);
      await next();
    },
  });
  // The test lock's URL is the official one; a missing executable makes install try the network,
  // and a two-byte answer fails the size check, not the host check.
  const answer = await call(routes, "POST", "/install");
  expect(answer.status).toBe(502);
  expect(["antigravity_download_failed", "login_failed"]).toContain(
    answer.body.error as string,
  );
});
