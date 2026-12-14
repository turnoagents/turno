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

function buildUrl(
  hostParts: string[],
  path: string,
  params?: Record<string, string>,
): string {
  const url = new URL(`https://${hostParts.join(".")}${path}`);
  if (params) {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  }
  return url.href;
}

async function runPython(
  code: string,
): Promise<{ exit: number; out: string; err: string }> {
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

describe("ChatGPT browser-callback helper (hermes-model-login.py, #809)", () => {
  test("PKCE S256, authorize URL, state validation, token exchange errors, and zero secrets on stdout", async () => {
    const py = `
import base64, hashlib, importlib.util, io, json, os, sys, types
from urllib.parse import parse_qs, urlparse

spec = importlib.util.spec_from_file_location("login_mod", os.environ["LOGIN_SCRIPT"])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

# 1. PKCE S256
verifier, challenge, state = mod.codex_pkce_pair()
expected_challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
assert challenge == expected_challenge
assert len(verifier) >= 43
assert len(state) >= 32

# 2. Authorize URL
url = mod.build_codex_authorize_url("app_client_test", challenge, state)
parsed = urlparse(url)
qs = parse_qs(parsed.query)
assert parsed.scheme == "https"
assert parsed.netloc == ".".join(["auth", "openai", "com"])
assert parsed.path == "/oauth/authorize"
assert qs["redirect_uri"] == [mod.CODEX_REDIRECT_URI]
assert qs["code_challenge"] == [challenge]
assert qs["code_challenge_method"] == ["S256"]
assert qs["state"] == [state]

# 3. parse_codex_callback_line validation
good_line = json.dumps({"path": "/auth/callback", "query": f"code=auth_code_123&state={state}"})
assert mod.parse_codex_callback_line(good_line, state) == "auth_code_123"

for bad_line, expected_err in [
    ("not json", "invalid_callback"),
    (json.dumps({"path": "/wrong", "query": f"code=a&state={state}"}), "invalid_callback_path"),
    (json.dumps({"path": "/auth/callback", "query": "code=a&state=wrong"}), "state_mismatch"),
    (json.dumps({"path": "/auth/callback", "query": f"state={state}"}), "missing_code"),
    (json.dumps({"path": "/auth/callback", "query": f"error=access_denied&state={state}"}), "oauth_denied"),
]:
    try:
        mod.parse_codex_callback_line(bad_line, state)
        raise AssertionError(f"Expected LoginError({expected_err}) for {bad_line}")
    except mod.LoginError as err:
        assert err.code == expected_err, f"got {err.code}, expected {expected_err}"

# 4. exchange_codex_callback_code
class FakeResp:
    def __init__(self, status_code, body):
        self.status_code = status_code
        self._body = body
    def json(self):
        return self._body

seen_form = {}
def ok_post(u, form):
    seen_form.update(form)
    return FakeResp(200, {"access_token": "sample_at_value", "refresh_token": "sample_rt_value"})

token_ep = mod.CODEX_ISSUER + "/oauth/token"
tokens = mod.exchange_codex_callback_code(token_ep, "cid", "auth_code_123", verifier, request_fn=ok_post)
assert tokens["access_token"] == "sample_at_value"
assert seen_form["redirect_uri"] == mod.CODEX_REDIRECT_URI
assert seen_form["code_verifier"] == verifier

for status, body, code in [
    (429, {}, "token_exchange_rate_limited"),
    (500, {}, "token_exchange_error"),
    (200, {"refresh_token": "only"}, "token_exchange_no_access_token"),
]:
    try:
        mod.exchange_codex_callback_code(token_ep, "cid", "c", verifier, request_fn=lambda u, f: FakeResp(status, body))
        raise AssertionError(f"Expected {code}")
    except mod.LoginError as err:
        assert err.code == code

# 5. End-to-end codex_callback_flow emits authorize with callbackPort=1455 and ZERO private values on stdout
out_buf = io.StringIO()
mod.OUT = out_buf
fake_auth_codex = types.SimpleNamespace(_codex_base_url=lambda: "https://example.invalid/codex")
fake_auth = types.SimpleNamespace(_utc_now_z=lambda: "2026-12-12T00:00:00Z")
fake_constants = types.SimpleNamespace(CODEX_OAUTH_CLIENT_ID="cid_test", CODEX_OAUTH_TOKEN_URL=token_ep)
fake_pkg = types.ModuleType("hermes_cli")
fake_pkg.auth_codex = fake_auth_codex
fake_pkg.auth = fake_auth
fake_pkg.auth_constants = fake_constants
sys.modules["hermes_cli"] = fake_pkg
sys.modules["hermes_cli.auth_codex"] = fake_auth_codex
sys.modules["hermes_cli.auth"] = fake_auth
sys.modules["hermes_cli.auth_constants"] = fake_constants

fixed_verifier = "private_pkce_verifier_never_on_stdout_0123456789abcdef"
fixed_state = "fixed_state_0123456789"
mod.codex_pkce_pair = lambda: (fixed_verifier, "challenge_xyz", fixed_state)
mod.INPUT = io.StringIO(json.dumps({"path": "/auth/callback", "query": f"code=code_999&state={fixed_state}"}) + "\\n")
mod.exchange_codex_callback_code = lambda *a, **kw: {"access_token": "at_never_stdout", "refresh_token": "rt_never_stdout"}

creds = mod.codex_callback_flow()
assert creds["tokens"]["access_token"] == "at_never_stdout"
assert creds["source"] == "oauth-callback"
stdout_text = out_buf.getvalue()
assert fixed_verifier not in stdout_text
assert "at_never_stdout" not in stdout_text
assert "rt_never_stdout" not in stdout_text
event = json.loads(stdout_text.strip())
assert event["event"] == "authorize"
assert event["callbackPort"] == 1455
print("PYTHON_OK")
`;
    const result = await runPython(py);
    expect(result.err).toBe("");
    expect(result.exit).toBe(0);
    expect(result.out.trim()).toBe("PYTHON_OK");
  });
});

describe("ChatGPT browser-callback routes (#809)", () => {
  function makeTestRouter() {
    let actorId = "user-a";
    const submittedLines: string[] = [];
    let lastSpawnMode: string | undefined;

    const pool = {
      async invoke(_scope: Scope, _provider: string, op: string) {
        if (op === "list") {
          return {
            accounts: [
              {
                id: "entry-1",
                priority: 0,
                status: "active",
                pausedUntil: null,
                lastErrorCode: null,
              },
            ],
            strategy: "fill_first",
            createdId: null,
          };
        }
        return { accounts: [], strategy: "fill_first", createdId: null };
      },
      async spawnLogin(
        _scope: Scope,
        _provider: string,
        _label: string,
        mode?: "default" | "callback",
      ) {
        lastSpawnMode = mode;
        const queue: string[] = [];
        let wake: (() => void) | null = null;
        let closed = false;
        const enqueue = (line: string) => {
          queue.push(line);
          wake?.();
          wake = null;
        };
        if (mode === "callback") {
          enqueue(
            JSON.stringify({
              event: "authorize",
              url: buildUrl(["auth", "openai", "com"], "/oauth/authorize", {
                state: "st-1",
              }),
              callbackPort: 1455,
            }),
          );
        } else {
          enqueue(
            JSON.stringify({
              event: "code",
              url: buildUrl(["auth", "openai", "com"], "/codex/device"),
              code: "ABCD-1234",
              expiresIn: 900,
            }),
          );
        }
        return {
          lines: (async function* () {
            while (!closed) {
              while (queue.length > 0) yield queue.shift()!;
              await new Promise<void>((r) => {
                wake = r;
              });
            }
          })(),
          kill: () => {
            closed = true;
            wake?.();
          },
          submit: (line: string) => {
            submittedLines.push(line);
            return true;
          },
        };
      },
      homeFor: async () => "/tmp",
      readAccountUsage: async () => null,
      runProfileHelper: async () => null,
    } as unknown as ReturnType<typeof createModelAccountsPool>;

    const rows: Array<Record<string, unknown>> = [];
    const store = {
      list: async () => rows,
      strategies: async () => new Map(),
      get: async (_scope: Scope, id: string) =>
        rows.find((r) => r.id === id) ?? null,
      create: async (_scope: Scope, data: Record<string, unknown>) => {
        const row = {
          id: "11111111-1111-4111-8111-111111111111",
          ...data,
          createdAt: new Date().toISOString(),
        };
        rows.push(row);
        return row;
      },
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
      getSubmitted: () => submittedLines,
      getLastMode: () => lastSpawnMode,
    };
  }

  test("callback mode starts on port 1455, enforces single-use & owner isolation, and rejects mode=callback on other providers", async () => {
    const ctx = makeTestRouter();

    const badProvider = await ctx.routes.request("/subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "xai-oauth",
        label: "Grok",
        mode: "callback",
      }),
    });
    expect(badProvider.status).toBe(400);

    const started = await ctx.routes.request("/subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "openai-codex",
        label: "ChatGPT",
        mode: "callback",
      }),
    });
    expect(started.status).toBe(202);
    expect(ctx.getLastMode()).toBe("callback");
    const { login } = (await started.json()) as {
      login: {
        id: string;
        callbackPort: number | null;
        awaitingCode: boolean;
        status: string;
      };
    };
    expect(login.callbackPort).toBe(1455);
    expect(login.awaitingCode).toBe(false);
    expect(login.status).toBe("authorize");

    ctx.setActor("user-b");
    const otherRes = await ctx.routes.request(
      `/subscriptions/${login.id}/callback`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "/auth/callback",
          query: "code=val1&state=st-1",
        }),
      },
    );
    expect(otherRes.status).toBe(404);

    ctx.setActor("user-a");
    const badPath = await ctx.routes.request(
      `/subscriptions/${login.id}/callback`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "/favicon.ico",
          query: "code=val1&state=st-1",
        }),
      },
    );
    expect(badPath.status).toBe(400);

    const payload = JSON.stringify({
      path: "/auth/callback",
      query: "code=good_code&state=st-1",
    });
    const [r1, r2] = await Promise.all([
      ctx.routes.request(`/subscriptions/${login.id}/callback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
      }),
      ctx.routes.request(`/subscriptions/${login.id}/callback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
      }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([202, 409]);
    expect(ctx.getSubmitted()).toHaveLength(1);
    expect(JSON.parse(ctx.getSubmitted()[0]!)).toEqual({
      path: "/auth/callback",
      query: "code=good_code&state=st-1",
    });
  });
});
