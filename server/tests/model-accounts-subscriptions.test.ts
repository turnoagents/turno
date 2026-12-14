import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type {
  createModelAccountsPool,
  Scope,
} from "../src/model-accounts/pool";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";
import type { ModelAccountStore } from "../src/model-accounts/store";
import {
  createLoginRegistry,
  LoginError,
  offersPlan,
  supportsSubscriptionLogin,
} from "../src/model-accounts/subscriptions";

/** A helper stand-in: pushes JSON lines as if the relay wrote them, and records kills. */
function scripted() {
  const queue: string[] = [];
  let closed = false;
  let wake: (() => void) | null = null;
  let killed = 0;
  const lines = (async function* () {
    for (;;) {
      while (queue.length) yield queue.shift() as string;
      if (closed) return;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      wake = null;
    }
  })();
  return {
    handle: {
      lines,
      kill: () => {
        killed += 1;
        closed = true;
        wake?.();
      },
    },
    push(event: Record<string, unknown>) {
      queue.push(JSON.stringify(event));
      wake?.();
    },
    pushRaw(line: string) {
      queue.push(line);
      wake?.();
    },
    end() {
      closed = true;
      wake?.();
    },
    get killed() {
      return killed;
    },
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const code = {
  event: "code",
  url: "https://auth.openai.com/codex/device",
  code: "ABCD-1234",
  expiresIn: 900,
};

describe("subscription login registry", () => {
  function registry(
    options: { now?: () => number; firstEventMs?: number } = {},
  ) {
    const spawns: ReturnType<typeof scripted>[] = [];
    const done: string[] = [];
    let failOnDone = false;
    const reg = createLoginRegistry<string>({
      spawn: async () => {
        const stand = scripted();
        spawns.push(stand);
        return stand.handle;
      },
      ownerOf: (scope) => `owner:${scope}`,
      onDone: async (session) => {
        if (failOnDone) throw new Error("db down");
        done.push(session.createdId ?? "");
      },
      firstEventMs: options.firstEventMs ?? 1000,
      now: options.now,
    });
    return {
      reg,
      spawns,
      done,
      failNextSave: () => {
        failOnDone = true;
      },
    };
  }

  test("code is shown, then a done line persists once and ends the session", async () => {
    const { reg, spawns, done } = registry();
    const started = reg.start("alice", "openai-codex", "ChatGPT");
    spawns[0]?.push(code);
    const session = await started;
    expect(session.status).toBe("pending");
    expect(session.url).toBe(code.url);
    expect(session.code).toBe("ABCD-1234");
    spawns[0]?.push({ event: "done", createdId: "pool-1", label: "ChatGPT" });
    await tick();
    await tick();
    expect(done).toEqual(["pool-1"]);
    expect(reg.get("alice", session.id)?.status).toBe("done");
  });

  test("one active login per owner, and other owners are not blocked", async () => {
    const { reg, spawns } = registry();
    const first = reg.start("alice", "openai-codex", "A");
    spawns[0]?.push(code);
    await first;
    await expect(reg.start("alice", "xai-oauth", "B")).rejects.toMatchObject({
      code: "login_in_progress",
    });
    const other = reg.start("company", "openai-codex", "Empresa");
    spawns[1]?.push(code);
    await expect(other).resolves.toMatchObject({ status: "pending" });
  });

  test("a helper that fails before showing a code is a login_failed", async () => {
    const { reg, spawns } = registry();
    const started = reg.start("alice", "openai-codex", "X");
    spawns[0]?.push({ event: "failed", error: "device_code_expired" });
    await expect(started).rejects.toBeInstanceOf(LoginError);
    await expect(
      reg.start("alice", "openai-codex", "Y").catch((error) => error.code),
    ).resolves.toBe("login_failed");
  });

  test("no first line within the window ends the login and kills the helper", async () => {
    const { reg, spawns } = registry({ firstEventMs: 20 });
    await expect(
      reg.start("alice", "openai-codex", "Lento"),
    ).rejects.toMatchObject({
      code: "login_failed",
    });
    expect(spawns[0]?.killed).toBe(1);
  });

  test("cancel kills the helper once and the session cannot be cancelled twice", async () => {
    const { reg, spawns } = registry();
    const started = reg.start("alice", "openai-codex", "C");
    spawns[0]?.push(code);
    const session = await started;
    expect(reg.cancel("bob", session.id)).toBe(false);
    expect(reg.cancel("alice", session.id)).toBe(true);
    expect(spawns[0]?.killed).toBe(1);
    expect(reg.get("alice", session.id)?.status).toBe("cancelled");
    expect(reg.cancel("alice", session.id)).toBe(false);
  });

  test("an unanswered code expires and the helper is killed", async () => {
    let clock = 1_000_000;
    const { reg, spawns } = registry({ now: () => clock });
    const started = reg.start("alice", "openai-codex", "Vence");
    spawns[0]?.push({ ...code, expiresIn: 60 });
    const session = await started;
    clock += 61_000;
    expect(reg.get("alice", session.id)?.status).toBe("expired");
    expect(spawns[0]?.killed).toBe(1);
  });

  test("another owner never sees the session", async () => {
    const { reg, spawns } = registry();
    const started = reg.start("alice", "openai-codex", "Privado");
    spawns[0]?.push(code);
    const session = await started;
    expect(reg.get("bob", session.id)).toBeNull();
  });

  test("a save failure after done becomes account_save_failed", async () => {
    const { reg, spawns, failNextSave } = registry();
    const started = reg.start("alice", "openai-codex", "Falha");
    spawns[0]?.push(code);
    const session = await started;
    failNextSave();
    spawns[0]?.push({ event: "done", createdId: "pool-9", label: "Falha" });
    await tick();
    await tick();
    expect(reg.get("alice", session.id)).toMatchObject({
      status: "failed",
      error: "account_save_failed",
    });
  });

  test("lines that are not events are ignored, and a bad error code is replaced", async () => {
    const { reg, spawns } = registry();
    const started = reg.start("alice", "openai-codex", "Ruido");
    spawns[0]?.pushRaw("not json at all");
    spawns[0]?.push(code);
    const session = await started;
    spawns[0]?.push({ event: "failed", error: "Bad Code With Spaces" });
    await tick();
    expect(reg.get("alice", session.id)).toMatchObject({
      status: "failed",
      error: "login_failed",
    });
  });

  test("a stream that ends without a result is a failed login", async () => {
    const { reg, spawns } = registry();
    const started = reg.start("alice", "openai-codex", "Morre");
    spawns[0]?.push(code);
    const session = await started;
    spawns[0]?.end();
    await tick();
    expect(reg.get("alice", session.id)?.status).toBe("failed");
  });

  test("only the relayed providers get a subscription login", () => {
    expect(supportsSubscriptionLogin("openai-codex")).toBe(true);
    expect(supportsSubscriptionLogin("xai-oauth")).toBe(true);
    expect(supportsSubscriptionLogin("minimax-oauth")).toBe(true);
    expect(supportsSubscriptionLogin("nous")).toBe(true);
    expect(supportsSubscriptionLogin("qwen-oauth")).toBe(true);
    /*
     * Claude is not relayed (CEO, 14/11; B4): its plan is signed in with the official Claude Code
     * CLI, one named account with its own folders, so it never enters the Hermes pool. The screen
     * still offers its Plan through `offersPlan`, which is where that decision shows.
     */
    expect(supportsSubscriptionLogin("anthropic")).toBe(false);
    expect(offersPlan("anthropic")).toBe(true);
    /*
     * Gemini's plan follows Claude's rule (CEO, 04/12): the agent is the official Antigravity CLI,
     * with the person's own Google account, so it never enters the Hermes pool either.
     */
    expect(supportsSubscriptionLogin("antigravity-plan")).toBe(false);
    expect(offersPlan("antigravity-plan")).toBe(true);
    expect(offersPlan("openai-codex")).toBe(true);
    expect(offersPlan("openai-api")).toBe(false);
    // A key provider's id is not a subscription provider, and unknown ids never are either.
    expect(supportsSubscriptionLogin("openai-api")).toBe(false);
    expect(supportsSubscriptionLogin("nope")).toBe(false);
  });
});

describe("subscription routes", () => {
  type Row = {
    id: string;
    owner: string;
    provider: string;
    label: string;
    kind: string;
    poolEntryId: string;
    priority: number;
    status: string;
    lastError: string | null;
  };

  function fixture() {
    const rows: Row[] = [];
    const entries = new Map<
      string,
      Array<{
        id: string;
        priority: number;
        status: string;
        lastErrorCode: null;
      }>
    >();
    const spawns: ReturnType<typeof scripted>[] = [];
    const owner = (scope: Scope) =>
      scope.kind === "company" ? "company" : scope.userId;
    const store = {
      list: async (scope: Scope) =>
        rows.filter((row) => row.owner === owner(scope)),
      get: async (scope: Scope, id: string) =>
        rows.find((row) => row.owner === owner(scope) && row.id === id) ?? null,
      create: async (
        scope: Scope,
        input: Omit<Row, "id" | "owner" | "status" | "lastError" | "kind"> & {
          kind?: string;
        },
      ) => {
        const row: Row = {
          ...input,
          id: crypto.randomUUID(),
          owner: owner(scope),
          kind: input.kind ?? "api_key",
          status: "ok",
          lastError: null,
        };
        rows.push(row);
        return row;
      },
      update: async () => [],
      remove: async () => [],
      strategies: async () => new Map(),
      setStrategy: async () => ({}),
    } as unknown as ModelAccountStore;
    const pool = {
      invoke: async (
        scope: Scope,
        _provider: string,
        op: string,
        body: Record<string, unknown>,
      ) => {
        if (op === "providers")
          return {
            providers: [
              { id: "openai-codex", label: "OpenAI Codex", keyUrl: null },
              { id: "anthropic", label: "Anthropic", keyUrl: null },
            ],
          };
        const key = owner(scope);
        const list = entries.get(key) ?? [];
        entries.set(key, list);
        if (op === "remove") {
          const index = list.findIndex((entry) => entry.id === body.accountId);
          if (index >= 0) list.splice(index, 1);
        }
        return { accounts: list, strategy: "fill_first", createdId: null };
      },
      spawnLogin: async () => {
        const stand = scripted();
        spawns.push(stand);
        return stand.handle;
      },
    } as unknown as ReturnType<typeof createModelAccountsPool>;
    function app(id: string, company = false) {
      const requireUser: MiddlewareHandler<{
        Variables: AppVariables;
      }> = async (c, next) => {
        c.set("actor", {
          id,
          email: `${id}@example.test`,
          role: company ? "admin" : "user",
        });
        await next();
      };
      return createModelAccountsRoutes({
        pool,
        // The pool is this suite's fake; the read must use it, not a real home (#415).
        readPool: async (scope, provider) =>
          (await pool.invoke(scope, provider, "list", {})) as never,
        store,
        requireUser,
        company,
        personalEnabled: () => true,
      });
    }
    const addPoolEntry = (scope: Scope, id: string) => {
      const key = owner(scope);
      const list = entries.get(key) ?? [];
      entries.set(key, list);
      list.push({
        id,
        priority: list.length,
        status: "ok",
        lastErrorCode: null,
      });
    };
    return { app, spawns, rows, addPoolEntry };
  }

  const start = (
    server: ReturnType<ReturnType<typeof fixture>["app"]>,
    provider: string,
    label = "ChatGPT",
  ) =>
    server.request("/subscriptions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider, label }),
    });

  /** The route answers once the relay shows its code; the test plays the relay. */
  async function startWithCode(
    f: ReturnType<typeof fixture>,
    server: ReturnType<ReturnType<typeof fixture>["app"]>,
    provider: string,
    label: string,
  ) {
    const pending = start(server, provider, label);
    for (let i = 0; i < 200 && f.spawns.length === 0; i += 1) await tick();
    f.spawns[f.spawns.length - 1]?.push(code);
    return pending;
  }

  test("a key provider and an unknown provider never start a subscription login", async () => {
    const f = fixture();
    const alice = f.app("alice");
    expect((await start(alice, "openai-api", "API")).status).toBe(422);
    expect((await start(alice, "nope", "Nada")).status).toBe(422);
    expect(f.spawns).toHaveLength(0);
  });

  test("invalid bodies are refused before anything runs", async () => {
    const f = fixture();
    const alice = f.app("alice");
    const res = await alice.request("/subscriptions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "openai-codex", label: "" }),
    });
    expect(res.status).toBe(400);
    expect(f.spawns).toHaveLength(0);
  });

  test("the code is returned, a second login is refused, and other people see nothing", async () => {
    const f = fixture();
    const alice = f.app("alice");
    const res = await startWithCode(f, alice, "openai-codex", "ChatGPT");
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.login.status).toBe("pending");
    expect(body.login.code).toBe("ABCD-1234");
    expect((await start(alice, "xai-oauth", "Outra")).status).toBe(409);
    const id = body.login.id;
    const bob = f.app("bob");
    expect((await bob.request(`/subscriptions/${id}`)).status).toBe(404);
    expect(
      (await bob.request(`/subscriptions/${id}`, { method: "DELETE" })).status,
    ).toBe(404);
    const company = f.app("boss", true);
    expect((await company.request(`/subscriptions/${id}`)).status).toBe(404);
    const cancelled = await alice.request(`/subscriptions/${id}`, {
      method: "DELETE",
    });
    expect(cancelled.status).toBe(200);
    expect(f.spawns[0]?.killed).toBe(1);
  });

  test("a finished login becomes one subscription row in the owner's pool", async () => {
    const f = fixture();
    const alice = f.app("alice");
    const res = await startWithCode(f, alice, "openai-codex", "Pessoal");
    const { login } = await res.json();
    f.addPoolEntry({ kind: "person", userId: "alice" }, "pool-entry-1");
    f.spawns[0]?.push({
      event: "done",
      createdId: "pool-entry-1",
      label: "Pessoal",
    });
    await tick();
    await tick();
    const status = await (
      await alice.request(`/subscriptions/${login.id}`)
    ).json();
    expect(status.login.status).toBe("done");
    expect(status.login.account).toMatchObject({
      provider: "openai-codex",
      label: "Pessoal",
      kind: "subscription",
      status: "ok",
      pausedUntil: null,
    });
    // The screen never receives pool or owner internals.
    expect(status.login.account).not.toHaveProperty("poolEntryId");
    expect(status.login.account).not.toHaveProperty("ownerUserId");
    expect(f.rows.filter((row) => row.owner === "alice")).toHaveLength(1);
    expect(JSON.stringify(status)).not.toContain("access_token");
    // One account is still a provider with a strategy, and it carries its status.
    const list = await (await alice.request("/")).json();
    // A default is not a choice: the person has not picked one, so the screen gets null.
    expect(list.strategies["openai-codex"]).toBeNull();
    expect(list.accounts).toHaveLength(1);
    expect(list.accounts[0]).toMatchObject({
      status: "ok",
      kind: "subscription",
    });
    expect(list.accounts[0]).not.toHaveProperty("poolEntryId");
  });

  /*
   * Claude's plan sign-in (CEO, 13/11): a browser flow, not a device code. The helper prints the
   * authorization URL, the person pastes the code the page showed, and only then does the pool entry
   * get written. The state lives in the helper; a mismatch is its refusal, never this registry's.
   */
  describe("a browser flow that asks the code back", () => {
    function submitting() {
      const submits: string[] = [];
      const reg = createLoginRegistry<string>({
        spawn: async () => ({
          lines: (async function* () {
            yield JSON.stringify({
              event: "authorize",
              url: "https://claude.ai/oauth/authorize?state=abc",
            });
            for (;;) await new Promise(() => {});
          })(),
          kill: () => {},
          submit: (code: string) => {
            submits.push(code);
            return true;
          },
        }),
        ownerOf: (scope) => `owner:${scope}`,
        onDone: async () => {},
        firstEventMs: 500,
      });
      return { reg, submits };
    }

    test("the session waits for the code, and submitting moves it on", async () => {
      const { reg, submits } = submitting();
      const session = await reg.start("alice", "anthropic", "Claude");
      expect(session.status).toBe("authorize");
      expect(session.url).toContain("claude.ai/oauth/authorize");
      expect(session.code).toBeNull();
      expect(reg.submitCode("alice", session.id, "abc#xyz")).toBe(true);
      expect(submits).toEqual(["abc#xyz"]);
      expect(reg.get("alice", session.id)?.status).toBe("starting");
    });

    test("another owner cannot submit a code into the flow", async () => {
      const { reg, submits } = submitting();
      const session = await reg.start("alice", "anthropic", "Claude");
      expect(reg.submitCode("bob", session.id, "abc#xyz")).toBe(false);
      expect(submits).toEqual([]);
    });

    test("a closed helper rejects the code instead of reporting success", async () => {
      const reg = createLoginRegistry<string>({
        spawn: async () => ({
          lines: (async function* () {
            yield JSON.stringify({
              event: "authorize",
              url: "https://claude.ai/oauth/authorize",
            });
            for (;;) await new Promise(() => {});
          })(),
          kill: () => {},
          submit: () => false,
        }),
        ownerOf: (owner) => owner,
        onDone: async () => {},
      });
      const session = await reg.start("alice", "anthropic", "Claude");
      expect(reg.submitCode("alice", session.id, "code#state")).toBe(false);
      expect(session.status).toBe("failed");
    });

    test("an expired authorization refuses a pasted code and stops its helper", async () => {
      let clock = 100;
      let killed = false;
      const submits: string[] = [];
      const reg = createLoginRegistry<string>({
        spawn: async () => ({
          lines: (async function* () {
            yield JSON.stringify({
              event: "authorize",
              url: "https://claude.ai/oauth/authorize",
            });
            for (;;) await new Promise(() => {});
          })(),
          kill: () => {
            killed = true;
          },
          submit: (code: string) => {
            submits.push(code);
            return true;
          },
        }),
        ownerOf: (owner) => owner,
        onDone: async () => {},
        now: () => clock,
        ttlMs: 10,
      });
      const session = await reg.start("alice", "anthropic", "Claude");
      clock = 110;
      expect(reg.submitCode("alice", session.id, "code#state")).toBe(false);
      expect(killed).toBe(true);
      expect(submits).toEqual([]);
      expect(session.status).toBe("expired");
    });

    test("a session past the code step accepts no second one", async () => {
      const { reg, submits } = submitting();
      const session = await reg.start("alice", "anthropic", "Claude");
      expect(reg.submitCode("alice", session.id, "one")).toBe(true);
      expect(reg.submitCode("alice", session.id, "two")).toBe(false);
      expect(submits).toEqual(["one"]);
    });
  });

  /*
   * What a browser flow must never put on the wire, in a response or in the store: the authorization
   * URL is the provider's and carries no token; the code the person pastes goes to the helper and is
   * not echoed back to the browser or saved as a row.
   */
  describe("Claude's flow keeps the credential out of every answer", () => {
    function fixture() {
      const submits: string[] = [];
      const reg = createLoginRegistry<string>({
        spawn: async () => ({
          lines: (async function* () {
            yield JSON.stringify({
              event: "authorize",
              url: "https://claude.ai/oauth/authorize?state=abc&code_challenge=xyz",
            });
            for (;;) await new Promise(() => {});
          })(),
          kill: () => {},
          submit: (code: string) => {
            submits.push(code);
            return true;
          },
        }),
        ownerOf: (scope) => `owner:${scope}`,
        onDone: async () => {},
        firstEventMs: 500,
      });
      return { reg, submits };
    }

    test("the started session, as a screen sees it, carries no token and no code", async () => {
      const { reg } = fixture();
      const session = await reg.start("alice", "anthropic", "Claude");
      const shown = JSON.stringify({
        id: session.id,
        provider: session.provider,
        status: session.status,
        url: session.url,
        code: session.code,
      });
      expect(shown).not.toContain("access_token");
      expect(shown).not.toContain("refresh_token");
      expect(session.code).toBeNull();
      expect(session.url).toContain("code_challenge=");
    });

    test("the pasted code reaches the helper only, and a foreign owner cannot send one", async () => {
      const { reg, submits } = fixture();
      const session = await reg.start("alice", "anthropic", "Claude");
      const code = "sensitive-code#state";
      expect(reg.submitCode("bob", session.id, code)).toBe(false);
      expect(submits).toEqual([]);
      expect(reg.submitCode("alice", session.id, code)).toBe(true);
      expect(submits).toEqual([code]);
    });
  });
});
