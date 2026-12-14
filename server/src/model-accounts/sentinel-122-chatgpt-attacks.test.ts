/**
 * SENTINEL-122 — ataques à volta do ChatGPT (#809).
 *
 * O helper Python guarda o `state` e o verificador PKCE; o servidor só transporta a linha. Estes
 * testes provam o que o transporte garante e o que ele deixa para o helper.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { createModelAccountsPool, Scope } from "./pool";
import { createModelAccountsRoutes } from "./routes";
import type { ModelAccountStore } from "./store";

const SCRIPT_PATH = join(
  import.meta.dir,
  "..",
  "..",
  "scripts",
  "hermes-model-login.py",
);

function httpsUrl(params: Record<string, string>): string {
  const url = new URL("https://auth.openai.com/oauth/authorize");
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, value);
  return url.href;
}

async function runPython(code: string) {
  const proc = Bun.spawn(["python3", "-c", code], {
    env: { ...process.env, LOGIN_SCRIPT: SCRIPT_PATH },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, exit] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exit, out, err };
}

type Harness = ReturnType<typeof makeHarness>;

function makeHarness() {
  let actorId = "user-a";
  const submitted: string[] = [];
  let closed = false;
  let wake: (() => void) | null = null;

  const pool = {
    async invoke(_scope: Scope, _provider: string, op: string) {
      if (op === "list")
        return { accounts: [], strategy: "fill_first", createdId: null };
      return { accounts: [], strategy: "fill_first", createdId: null };
    },
    async spawnLogin(
      _scope: Scope,
      _provider: string,
      _label: string,
      mode?: "default" | "callback",
    ) {
      return {
        lines: (async function* () {
          yield JSON.stringify({
            event: "authorize",
            url: httpsUrl({ state: "state-good", code_challenge: "c" }),
            ...(mode === "callback" ? { callbackPort: 1455 } : {}),
          });
          while (!closed) {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
        })(),
        kill: () => {
          closed = true;
          wake?.();
        },
        submit: (line: string) => {
          submitted.push(line);
          return true;
        },
      };
    },
    homeFor: async () => "/tmp",
    readAccountUsage: async () => null,
    runProfileHelper: async () => null,
  } as unknown as ReturnType<typeof createModelAccountsPool>;

  const store = {
    list: async () => [],
    strategies: async () => new Map(),
    get: async () => null,
    create: async () => ({ id: "x" }),
    update: async () => undefined,
    remove: async () => undefined,
    rename: async () => undefined,
    replacePoolEntry: async () => [],
    setStrategy: async () => undefined,
    setEnabled: async () => null,
    setQuota: async () => undefined,
  } as unknown as ModelAccountStore;

  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", {
      id: actorId,
      email: "user@example.com",
      name: "User",
      role: "admin",
    } as unknown as AppVariables["actor"]);
    await next();
  };

  const routes = createModelAccountsRoutes({
    pool,
    store,
    requireUser,
    company: false,
    personalEnabled: () => true,
    subscriptions: () => true,
  });

  return {
    routes,
    setActor: (id: string) => {
      actorId = id;
    },
    submitted,
  };
}

async function startCallback(ctx: Harness) {
  const response = await ctx.routes.request("/subscriptions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      provider: "openai-codex",
      label: "ChatGPT",
      mode: "callback",
    }),
  });
  expect(response.status).toBe(202);
  const body = (await response.json()) as {
    login: { id: string; callbackPort: number | null };
  };
  expect(body.login.callbackPort).toBe(1455);
  return body.login.id;
}

describe("SENTINEL-122 — ChatGPT callback transport", () => {
  test("ten simultaneous callbacks submit exactly one line", async () => {
    const ctx = makeHarness();
    const id = await startCallback(ctx);
    const payload = JSON.stringify({
      path: "/auth/callback",
      query: "code=one&state=state-good",
    });
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        ctx.routes.request(`/subscriptions/${id}/callback`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: payload,
        }),
      ),
    );
    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 202)).toHaveLength(1);
    expect(statuses.filter((status) => status === 409)).toHaveLength(9);
    expect(ctx.submitted).toHaveLength(1);
    expect(ctx.submitted[0]).toContain("code=one");
  });

  test("owner isolation and a callback after cancel are refused", async () => {
    const ctx = makeHarness();
    const id = await startCallback(ctx);
    const payload = JSON.stringify({
      path: "/auth/callback",
      query: "code=one&state=state-good",
    });

    ctx.setActor("user-b");
    const other = await ctx.routes.request(`/subscriptions/${id}/callback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
    });
    expect(other.status).toBe(404);

    ctx.setActor("user-a");
    await ctx.routes.request(`/subscriptions/${id}`, { method: "DELETE" });
    const afterCancel = await ctx.routes.request(
      `/subscriptions/${id}/callback`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      },
    );
    expect([404, 409, 410]).toContain(afterCancel.status);
    expect(ctx.submitted).toHaveLength(0);
  });

  test("query limits, path and newlines are refused before the helper", async () => {
    const ctx = makeHarness();
    const id = await startCallback(ctx);
    const cases = [
      { path: "/auth/callback", query: "" },
      { path: "/auth/callback", query: `code=x${"a".repeat(9000)}` },
      { path: "/auth/callback", query: "code=x&state=y\r\nX-Evil: 1" },
      { path: "/favicon.ico", query: "code=x&state=y" },
      { path: "/auth/callback/../auth/callback", query: "code=x&state=y" },
    ];
    for (const payload of cases) {
      const response = await ctx.routes.request(
        `/subscriptions/${id}/callback`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      expect(response.status).toBe(400);
    }
    expect(ctx.submitted).toHaveLength(0);
  });

  test("the route does not validate the state; the helper is the only check", async () => {
    const ctx = makeHarness();
    const id = await startCallback(ctx);
    // The Rust relay compares the state before calling this route when the app passes it. A direct
    // authenticated call reaches the helper with any state; the helper rejects it and the login ends.
    const response = await ctx.routes.request(`/subscriptions/${id}/callback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path: "/auth/callback",
        query: "code=x&state=not-the-state",
      }),
    });
    expect(response.status).toBe(202);
    expect(ctx.submitted).toHaveLength(1);
    expect(ctx.submitted[0]).toContain("state=not-the-state");
  });

  test("the responses never echo the code or the state", async () => {
    const ctx = makeHarness();
    const id = await startCallback(ctx);
    const code = "secret-code-987";
    const state = "secret-state-654";
    const response = await ctx.routes.request(`/subscriptions/${id}/callback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path: "/auth/callback",
        query: `code=${code}&state=${state}`,
      }),
    });
    const text = await response.text();
    expect(text).not.toContain(code);
    expect(text).not.toContain(state);
  });
});

describe("SENTINEL-122 — the Python helper's callback parser", () => {
  test("duplicate state, duplicate code, NUL and lookalike state are refused", async () => {
    const py = `
import importlib.util, json, os
spec = importlib.util.spec_from_file_location("login_mod", os.environ["LOGIN_SCRIPT"])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
state = "state-good"
bad = [
    {"path": "/auth/callback", "query": f"code=a&state={state}&state={state}"},
    {"path": "/auth/callback", "query": f"code=a&code=b&state={state}"},
    {"path": "/auth/callback", "query": f"code=a&state={state}%00"},
    {"path": "/auth/callback", "query": f"code=a&state={state}\\u2044"},
    {"path": "/auth/callback", "query": f"code=a&state={state.upper()}"},
]
for payload in bad:
    try:
        mod.parse_codex_callback_line(json.dumps(payload), state)
        raise AssertionError("accepted: " + json.dumps(payload))
    except mod.LoginError:
        pass
    except TypeError:
        # hmac.compare_digest refuses non-ASCII strings; main() maps it to login_failed.
        pass
print("OK")
`;
    const result = await runPython(py);
    expect(result.err).toBe("");
    expect(result.exit).toBe(0);
    expect(result.out.trim()).toBe("OK");
  });

  test("the authorize URL carries the challenge and state but never the verifier", async () => {
    const py = `
import importlib.util, json, os
from urllib.parse import parse_qs, urlparse
spec = importlib.util.spec_from_file_location("login_mod", os.environ["LOGIN_SCRIPT"])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
verifier, challenge, state = mod.codex_pkce_pair()
url = mod.build_codex_authorize_url("cid", challenge, state)
qs = parse_qs(urlparse(url).query)
assert qs["code_challenge"] == [challenge]
assert qs["code_challenge_method"] == ["S256"]
assert qs["state"] == [state]
assert verifier not in url
assert "code_verifier" not in qs
print("OK")
`;
    const result = await runPython(py);
    expect(result.err).toBe("");
    expect(result.exit).toBe(0);
    expect(result.out.trim()).toBe("OK");
  });
});
