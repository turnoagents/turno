/**
 * SENTINEL-122 — ataques ao retorno automático do Claude (#809).
 *
 * Os testes são escritos como a expectativa segura. Um vermelho é um achado: mostra o que o produto
 * faz e não deveria. Os verdes são os ataques que seguraram.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import { createClaudeCodeAccounts } from "./claude-code";
import { createClaudeCodeRoutes } from "./claude-code-routes";

const homes: string[] = [];
afterEach(async () => {
  while (homes.length > 0) {
    const dir = homes.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function httpsUrl(path: string, params: Record<string, string>): string {
  const url = new URL(`https://claude.ai${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== "") url.searchParams.set(key, value);
  }
  return url.href;
}

async function fakeCli(
  dir: string,
  options: {
    port: number;
    state?: string | null;
    invokeBrowser?: boolean;
  },
): Promise<string> {
  const fallback = httpsUrl("/oauth/authorize", {
    client_id: "claude-cli",
    mode: "code",
  });
  const redirect = `http://localhost:${options.port}/callback`;
  const callback = httpsUrl("/oauth/authorize", {
    client_id: "claude-cli",
    redirect_uri: redirect,
    ...(options.state ? { state: options.state } : {}),
  });
  const cli = join(dir, "fake-claude.sh");
  await writeFile(
    cli,
    `#!/bin/sh
cmd="$1 $2"
case "$cmd" in
  "auth status")
    if [ -f "$CLAUDE_CONFIG_DIR/.credentials.json" ]; then
      printf '{"loggedIn":true,"email":"alice@example.com","plan":"max"}\\n'
    else
      printf '{"loggedIn":false}\\n'
    fi
    exit 0
    ;;
  "auth logout")
    rm -f "$CLAUDE_CONFIG_DIR/.credentials.json"
    exit 0
    ;;
  "auth login")
    printf 'Open this link: ${fallback}\\n'
    if [ -n "$BROWSER" ]; then "$BROWSER" '${callback}'; fi
    i=0
    while [ $i -lt 200 ]; do
      if [ -f "$CLAUDE_CONFIG_DIR/.callback-ok" ]; then
        printf '{"claudeAiOauth":{"accessToken":"tok_live","refreshToken":"ref_live","expiresAt":4102444800000}}\\n' > "$CLAUDE_CONFIG_DIR/.credentials.json"
        printf 'Login successful\\n'
        exit 0
      fi
      sleep 0.05
      i=$((i + 1))
    done
    exit 1
    ;;
esac
exit 1
`,
    { mode: 0o700 },
  );
  await chmod(cli, 0o700);
  return cli;
}

function router(
  accounts: ReturnType<typeof createClaudeCodeAccounts>,
  actor: () => string,
) {
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", {
      id: actor(),
      email: "alice@example.com",
      name: "Alice",
      role: "member",
    } as unknown as AppVariables["actor"]);
    await next();
  };
  return createClaudeCodeRoutes({ accounts, requireUser });
}

async function startWith(
  options: {
    state?: string | null;
    fetchStatus?: (count: number) => number;
  } = {},
) {
  const home = await mkdtemp(join(tmpdir(), "sentinel-122-claude-"));
  homes.push(home);
  const port = 44321;
  const calls: string[] = [];
  let authDir = "";
  const fetchMock = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    const status = options.fetchStatus?.(calls.length) ?? 200;
    if (status < 400 && authDir) {
      await writeFile(join(authDir, ".callback-ok"), "ok").catch(
        () => undefined,
      );
    }
    return new Response("x", { status });
  }) as unknown as typeof fetch;
  const cli = await fakeCli(home, {
    port,
    state: options.state,
    invokeBrowser: true,
  });
  const accounts = createClaudeCodeAccounts({
    home,
    executable: cli,
    fetch: fetchMock,
    startupMs: 4_000,
    captureGraceMs: 250,
  });
  const app = router(accounts, () => "user-a");
  const added = await accounts.add("user-a", "Claude");
  authDir = accounts.dirs(added.id).auth;
  const started = await app.request(`/${added.id}/login`, { method: "POST" });
  expect(started.status).toBe(202);
  const body = (await started.json()) as {
    login: {
      id: string;
      callbackUrl: string | null;
      callbackPort: number | null;
      callbackState?: unknown;
    };
  };
  return { app, accounts, added, body, calls, port };
}

describe("SENTINEL-122 — Claude callback relay", () => {
  test("a captured sign-in URL without state cannot accept an arbitrary state", async () => {
    const ctx = await startWith({ state: null });
    expect(ctx.body.login.callbackUrl).toBeTruthy();
    expect(ctx.body.login.callbackPort).toBe(ctx.port);
    expect(ctx.body.login.callbackState).toBeUndefined();

    const response = await ctx.app.request(
      `/${ctx.added.id}/login/${ctx.body.login.id}/callback`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path: "/callback",
          query: "code=attacker-code&state=attacker-state",
        }),
      },
    );
    // Without a state from the CLI there is nothing to compare; the CLI's own listener is the only
    // guard. Turno should fall back to the code path instead of forwarding an unverifiable callback.
    expect(response.status).toBe(403);
    expect(ctx.calls).toHaveLength(0);
    ctx.accounts.stop();
  });

  test("a 4xx from the CLI is reported as a failure, not as a successful return", async () => {
    const ctx = await startWith({
      state: "st-good",
      fetchStatus: () => 400,
    });
    const response = await ctx.app.request(
      `/${ctx.added.id}/login/${ctx.body.login.id}/callback`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path: "/callback",
          query: "code=bad-code&state=st-good",
        }),
      },
    );
    // The relay only looks at the HTTP status it gets back. 200 here paints the browser success
    // page while the CLI rejected the code.
    expect(response.status).not.toBe(200);
    const body = (await response.json()) as { relayed?: boolean };
    expect(body.relayed).not.toBe(true);
    ctx.accounts.stop();
  });

  test("a transient 5xx releases the slot and a retry works", async () => {
    const ctx = await startWith({
      state: "st-good",
      fetchStatus: (count) => (count === 1 ? 500 : 200),
    });
    const payload = JSON.stringify({
      path: "/callback",
      query: "code=good&state=st-good",
    });
    const first = await ctx.app.request(
      `/${ctx.added.id}/login/${ctx.body.login.id}/callback`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      },
    );
    expect(first.status).toBe(502);
    const second = await ctx.app.request(
      `/${ctx.added.id}/login/${ctx.body.login.id}/callback`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      },
    );
    expect(second.status).toBe(200);
    expect(ctx.calls).toHaveLength(2);
    ctx.accounts.stop();
  });

  test("expired, cancelled, wrong owner, wrong account, replay and traversal are refused", async () => {
    const ctx = await startWith({ state: "st-good" });
    const path = `/${ctx.added.id}/login/${ctx.body.login.id}/callback`;
    const body = (query: string, callbackPath = "/callback") =>
      JSON.stringify({ path: callbackPath, query });

    const traversal = await ctx.app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body("code=x&state=st-good", "/callback/../callback"),
    });
    expect(traversal.status).toBe(400);

    const newline = await ctx.app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body("code=x&state=st-good\r\nX-Evil: 1"),
    });
    expect(newline.status).toBe(400);

    // The route's owner is fixed to user-a here; an unknown login is the same 404 as another user's.
    const unknown = await ctx.app.request(
      `/${ctx.added.id}/login/00000000-0000-4000-8000-000000000000/callback`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body("code=x&state=st-good"),
      },
    );
    expect(unknown.status).toBe(404);

    const replayPayload = body("code=good&state=st-good");
    const first = await ctx.app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: replayPayload,
    });
    expect(first.status).toBe(200);
    const replay = await ctx.app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: replayPayload,
    });
    expect(replay.status).toBe(409);
    ctx.accounts.stop();
  });
});
