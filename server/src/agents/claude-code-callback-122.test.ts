import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import { createClaudeCodeAccounts } from "./claude-code";
import { createClaudeCodeRoutes } from "./claude-code-routes";

const createdHomes: string[] = [];

afterEach(async () => {
  while (createdHomes.length > 0) {
    const dir = createdHomes.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function buildUrl(
  hostParts: string[],
  path: string,
  params?: Record<string, string>,
  proto = "https",
): string {
  const url = new URL(`${proto}://${hostParts.join(".")}${path}`);
  if (params) {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  }
  return url.href;
}

async function makeFakeClaudeCli(
  dir: string,
  options: {
    invokeBrowser: boolean;
    browserUrlOverride?: string;
    callbackPort: number;
    state: string;
    email?: string;
  },
): Promise<string> {
  const cliPath = join(dir, "fake-claude.sh");
  const email = options.email ?? "alice@example.com";
  const callbackRedirect = buildUrl(
    ["localhost"],
    "/callback",
    undefined,
    "http",
  ).replace("localhost", `localhost:${options.callbackPort}`);
  const browserUrl =
    options.browserUrlOverride ??
    buildUrl(["claude", "ai"], "/oauth/authorize", {
      client_id: "claude-cli",
      redirect_uri: callbackRedirect,
      state: options.state,
    });
  const fallbackUrl = buildUrl(["claude", "ai"], "/oauth/authorize", {
    client_id: "claude-cli",
    mode: "code",
  });

  const script = `#!/bin/sh
cmd="$1 $2"
case "$cmd" in
  "auth status")
    if [ -f "$CLAUDE_CONFIG_DIR/.credentials.json" ]; then
      printf '{"loggedIn":true,"email":"${email}","plan":"max"}\\n'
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
    printf 'Open this link: ${fallbackUrl}\\n'
    ${options.invokeBrowser ? `if [ -n "$BROWSER" ]; then "$BROWSER" '${browserUrl}'; fi` : ""}
    i=0
    while [ $i -lt 200 ]; do
      if [ -f "$CLAUDE_CONFIG_DIR/.callback-ok" ]; then
        printf '{"claudeAiOauth":{"accessToken":"tok_live_123456","refreshToken":"ref_live_123456","expiresAt":4102444800000}}\\n' > "$CLAUDE_CONFIG_DIR/.credentials.json"
        printf 'Claude Code login successful\\n'
        exit 0
      fi
      sleep 0.05
      i=$((i + 1))
    done
    exit 1
    ;;
esac
exit 1
`;
  await writeFile(cliPath, script, { mode: 0o700 });
  await chmod(cliPath, 0o700);
  return cliPath;
}

function makeApp(
  accounts: ReturnType<typeof createClaudeCodeAccounts>,
  actorId: () => string,
) {
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", {
      id: actorId(),
      email: "user@example.com",
      name: "User",
      role: "member",
    } as unknown as AppVariables["actor"]);
    await next();
  };
  return createClaudeCodeRoutes({ accounts, requireUser });
}

describe("Claude Code OAuth callback relay (#809)", () => {
  test("rejects lookalike host, non-https, wrong path, privileged port, and remote redirect_uri from BROWSER capture", async () => {
    const loopback = "http://localhost:43210/callback";
    const badUrls = [
      buildUrl(["claude", "ai", "exemplo", "com"], "/oauth/authorize", {
        redirect_uri: loopback,
        state: "st-1",
      }),
      buildUrl(
        ["claude", "ai"],
        "/oauth/authorize",
        { redirect_uri: loopback, state: "st-1" },
        "http",
      ),
      buildUrl(["claude", "ai"], "/oauth/authorize", {
        redirect_uri: "http://localhost:43210/other",
        state: "st-1",
      }),
      buildUrl(["claude", "ai"], "/oauth/authorize", {
        redirect_uri: "http://localhost:80/callback",
        state: "st-1",
      }),
      buildUrl(["claude", "ai"], "/oauth/authorize", {
        redirect_uri: buildUrl(
          ["evil", "example"],
          "/callback",
          undefined,
          "http",
        ),
        state: "st-1",
      }),
    ];

    for (const [idx, badUrl] of badUrls.entries()) {
      const home = await mkdtemp(join(tmpdir(), `turno-claude-bad-${idx}-`));
      createdHomes.push(home);
      const cli = await makeFakeClaudeCli(home, {
        invokeBrowser: true,
        browserUrlOverride: badUrl,
        callbackPort: 43210,
        state: "st-1",
      });
      const accounts = createClaudeCodeAccounts({
        home,
        executable: cli,
        startupMs: 3_000,
        captureGraceMs: 120,
      });
      const added = await accounts.add("user-a", `Bad ${idx}`);
      const started = await accounts.login("user-a", added.id);
      expect(started.url).toContain("mode=code");
      expect(started.callbackUrl).toBeNull();
      expect(started.callbackPort).toBeNull();
      accounts.stop();
    }
  });

  test("end-to-end callback relay, single-use, owner/account isolation, state check, concurrent race, and no secret leaks", async () => {
    const home = await mkdtemp(join(tmpdir(), "turno-claude-122-"));
    createdHomes.push(home);

    const callbackPort = 43210;
    const expectedState = "secret-state-xyz-987";
    const secretCode = "secret-oauth-code-555";
    let receivedUrl = "";
    let serverHitCount = 0;
    let authDirForCallback = "";

    const mockFetch = (async (input: RequestInfo | URL) => {
      serverHitCount += 1;
      receivedUrl = String(input);
      if (authDirForCallback) {
        await writeFile(join(authDirForCallback, ".callback-ok"), "ok");
      }
      return new Response("OK", { status: 200 });
    }) as unknown as typeof fetch;

    const cli = await makeFakeClaudeCli(home, {
      invokeBrowser: true,
      callbackPort,
      state: expectedState,
    });
    const accounts = createClaudeCodeAccounts({
      home,
      executable: cli,
      fetch: mockFetch,
      startupMs: 5_000,
      captureGraceMs: 400,
    });

    let currentActor = "user-a";
    const app = makeApp(accounts, () => currentActor);

    const added = await accounts.add("user-a", "Claude Principal");
    authDirForCallback = accounts.dirs(added.id).auth;

    const startRes = await app.request(`/${added.id}/login`, {
      method: "POST",
    });
    expect(startRes.status).toBe(202);
    const startBody = (await startRes.json()) as {
      login: {
        id: string;
        url: string | null;
        callbackUrl: string | null;
        callbackPort: number | null;
        callbackState?: unknown;
      };
    };
    expect(startBody.login.url).toContain("mode=code");
    expect(startBody.login.callbackPort).toBe(callbackPort);
    expect(startBody.login.callbackUrl).toContain(
      `localhost%3A${callbackPort}`,
    );
    expect(startBody.login.callbackState).toBeUndefined();

    const loginId = startBody.login.id;
    const tmpCaptureDir = join(home, "claude-code", ".tmp", loginId);
    expect((await stat(tmpCaptureDir)).isDirectory()).toBe(true);

    // 1. Another user -> 404
    currentActor = "user-b";
    const otherUserRes = await app.request(
      `/${added.id}/login/${loginId}/callback`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "/callback",
          query: `code=${secretCode}&state=${expectedState}`,
        }),
      },
    );
    expect(otherUserRes.status).toBe(404);
    const otherUserText = await otherUserRes.text();
    expect(otherUserText).not.toContain(secretCode);
    expect(otherUserText).not.toContain(expectedState);

    // 2. Wrong accountId -> 404
    currentActor = "user-a";
    const wrongAccRes = await app.request(
      `/00000000-0000-4000-8000-000000000000/login/${loginId}/callback`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "/callback",
          query: `code=${secretCode}&state=${expectedState}`,
        }),
      },
    );
    expect(wrongAccRes.status).toBe(404);

    // 3. Swapped state -> 403 (does not consume slot)
    const badStateRes = await app.request(
      `/${added.id}/login/${loginId}/callback`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "/callback",
          query: `code=${secretCode}&state=wrong-state`,
        }),
      },
    );
    expect(badStateRes.status).toBe(403);
    const badStateText = await badStateRes.text();
    expect(badStateText).not.toContain(secretCode);
    expect(badStateText).not.toContain("wrong-state");

    // 4. Concurrent double callback race -> exactly one 200 and one 409
    const validPayload = JSON.stringify({
      path: "/callback",
      query: `code=${secretCode}&state=${expectedState}`,
    });
    const [r1, r2] = await Promise.all([
      app.request(`/${added.id}/login/${loginId}/callback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: validPayload,
      }),
      app.request(`/${added.id}/login/${loginId}/callback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: validPayload,
      }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(serverHitCount).toBe(1);
    expect(receivedUrl).toBe(
      `http://127.0.0.1:${callbackPort}/callback?code=${secretCode}&state=${expectedState}`,
    );

    // 5. Replay after success -> 409
    const replayRes = await app.request(
      `/${added.id}/login/${loginId}/callback`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: validPayload,
      },
    );
    expect(replayRes.status).toBe(409);

    // 6. Login settles to done and temp capture dir is cleaned up
    const waitRes = await app.request(`/${added.id}/login/${loginId}`);
    expect(waitRes.status).toBe(200);
    const waitBody = (await waitRes.json()) as {
      connected?: boolean;
      login: { status: string };
    };
    expect(waitBody.login.status).toBe("done");
    expect(waitBody.connected).toBe(true);

    await Bun.sleep(50);
    const tmpExists = await stat(tmpCaptureDir)
      .then(() => true)
      .catch(() => false);
    expect(tmpExists).toBe(false);

    accounts.stop();
  });

  test("callback after cancel is refused and CLI without BROWSER invocation keeps code fallback working", async () => {
    const home = await mkdtemp(join(tmpdir(), "turno-claude-122-fallback-"));
    createdHomes.push(home);

    const cli = await makeFakeClaudeCli(home, {
      invokeBrowser: false,
      callbackPort: 45555,
      state: "unused",
    });
    const accounts = createClaudeCodeAccounts({
      home,
      executable: cli,
      startupMs: 3_000,
      captureGraceMs: 120,
    });
    const app = makeApp(accounts, () => "user-a");

    const added = await accounts.add("user-a", "Claude Code Only");
    const startRes = await app.request(`/${added.id}/login`, {
      method: "POST",
    });
    expect(startRes.status).toBe(202);
    const { login } = (await startRes.json()) as {
      login: {
        id: string;
        url: string | null;
        callbackPort: number | null;
        callbackUrl: string | null;
      };
    };
    expect(login.url).toContain("mode=code");
    expect(login.callbackPort).toBeNull();
    expect(login.callbackUrl).toBeNull();

    // Cancel and verify callback afterwards is refused
    const cancelRes = await app.request(`/${added.id}/login/${login.id}`, {
      method: "DELETE",
    });
    expect(cancelRes.status).toBe(200);

    const afterCancel = await app.request(
      `/${added.id}/login/${login.id}/callback`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "/callback",
          query: "code=abc&state=xyz",
        }),
      },
    );
    expect([404, 409]).toContain(afterCancel.status);

    accounts.stop();
  });
});
