import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeCodeAccounts } from "../src/agents/claude-code";
import { createClaudeCodeRoutes } from "../src/agents/claude-code-routes";

/**
 * The Claude Plan route, on the fake CLI: every call a person's screen makes, with nothing real
 * behind it. The credential stays in the CLI's folder and never appears in a response.
 */

const FAKE_TOKEN = "fake-access-token";
let base = "";
let binary = "";

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "openbot-claude-route-"));
  binary = join(base, "claude");
  writeFileSync(
    binary,
    `#!/bin/sh\nexec bun "${join(import.meta.dir, "fixtures", "fake-claude.ts")}" "$@"\n`,
  );
  chmodSync(binary, 0o755);
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

function app() {
  const accounts = createClaudeCodeAccounts({
    home: mkdtempSync(join(base, "home-")),
    executable: binary,
    path: process.env.PATH,
  });
  /*
   * Two people, as the real guard gives them: the actor comes from the session, which here is the
   * `x-test-actor` header. Nothing in a body names a person.
   */
  const routes = createClaudeCodeRoutes({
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
  routes: ReturnType<typeof createClaudeCodeRoutes>,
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

test("the route lists, adds, signs in, confirms and signs out one named account", async () => {
  const { routes, accounts } = app();
  expect((await call(routes, "GET", "/")).body.installed).toBe(true);

  const added = await call(routes, "POST", "/", { label: "Conta da rota" });
  expect(added.status).toBe(201);
  const id = added.body.account.id as string;

  const started = await call(routes, "POST", `/${id}/login`);
  expect(started.status).toBe(202);
  const loginId = started.body.login.id as string;
  expect(started.raw).toContain("https://claude.ai/oauth/authorize?");

  const sent = await call(routes, "POST", `/${id}/login/${loginId}/code`, {
    code: "alice-code#state",
  });
  expect(sent.status).toBe(202);
  expect(sent.body.submitted).toBe(true);

  // Where it stands: the CLI's own confirmation, through the route.
  const finished = await call(routes, "GET", `/${id}/login/${loginId}`);
  expect(finished.body.login.status).toBe("done");
  expect(finished.body.connected).toBe(true);

  const listed = await call(routes, "GET", "/");
  expect(listed.body.accounts[0].connected).toBe(true);
  // The credential is in the CLI's folder, and never in an answer.
  expect(listed.raw).not.toContain(FAKE_TOKEN);
  expect(started.raw).not.toContain(FAKE_TOKEN);

  const usage = await call(routes, "GET", `/${id}/usage`);
  expect(usage.body.usage).toBeDefined();
  expect(usage.raw).not.toContain(FAKE_TOKEN);

  const out = await call(routes, "POST", `/${id}/logout`);
  expect(out.body.connected).toBe(false);
  // Off the list, the folders stay.
  expect((await call(routes, "DELETE", `/${id}`)).body.removed).toBe(true);
  expect(
    (await accounts.list("alice")).accounts.some(
      (account) => account.id === id,
    ),
  ).toBe(false);
});

test("a code for a login that is not waiting is refused, not accepted", async () => {
  const { routes } = app();
  const id = (await call(routes, "POST", "/", { label: "Outra" })).body.account
    .id as string;
  const started = await call(routes, "POST", `/${id}/login`);
  const loginId = started.body.login.id as string;
  await call(routes, "POST", `/${id}/login/${loginId}/code`, {
    code: "alice-code#state",
  });
  // The same login does not take a second code.
  const second = await call(routes, "POST", `/${id}/login/${loginId}/code`, {
    code: "alice-code#state",
  });
  expect(second.status).toBe(409);
});

test("a short label and an unknown account are refused with the screen's sentence", async () => {
  const { routes } = app();
  const bad = await call(routes, "POST", "/", { label: "   " });
  expect(bad.status).toBe(400);
  expect(bad.body.error).toBe("invalid_request");
  const missing = await call(
    routes,
    "POST",
    "/00000000-0000-4000-8000-000000000000/login",
  );
  // An unknown account is 404, the same answer a stranger's account gets.
  expect(missing.status).toBe(404);
  expect(missing.body.error).toBe("account_not_found");
});

/**
 * The route reads the actor from the session, never from the body (B4 — #7).
 *
 * Before the lock the routes took no actor at all: any signed-in person listed every account in the
 * installation and could sign one out or delete it by its id.
 */
test("another signed-in person cannot read, sign out or delete my Claude account", async () => {
  const { routes } = app();
  const mine = (await call(routes, "POST", "/", { label: "Da Alice" }, "alice"))
    .body.account.id as string;
  const started = await call(
    routes,
    "POST",
    `/${mine}/login`,
    undefined,
    "alice",
  );
  const loginId = started.body.login.id as string;
  await call(
    routes,
    "POST",
    `/${mine}/login/${loginId}/code`,
    {
      code: "alice-code#state",
    },
    "alice",
  );
  expect(
    (await call(routes, "GET", `/${mine}/login/${loginId}`, undefined, "alice"))
      .body.connected,
  ).toBe(true);

  // Bob's list is empty, and every id from Alice's account answers 404.
  expect(
    (await call(routes, "GET", "/", undefined, "bob")).body.accounts,
  ).toEqual([]);
  expect(
    (await call(routes, "POST", `/${mine}/login`, undefined, "bob")).status,
  ).toBe(404);
  expect(
    (await call(routes, "POST", `/${mine}/logout`, undefined, "bob")).status,
  ).toBe(404);
  expect(
    (await call(routes, "DELETE", `/${mine}`, undefined, "bob")).status,
  ).toBe(404);
  expect(
    (await call(routes, "GET", `/${mine}/usage`, undefined, "bob")).status,
  ).toBe(404);
  expect(
    (await call(routes, "GET", `/${mine}/login/${loginId}`, undefined, "bob"))
      .status,
  ).toBe(404);

  // Alice still has it, connected.
  const listed = await call(routes, "GET", "/", undefined, "alice");
  expect(listed.body.accounts).toHaveLength(1);
  expect(listed.body.accounts[0].connected).toBe(true);
});
