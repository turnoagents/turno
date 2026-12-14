import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  type createModelAccountsPool,
  ModelAccountOperationError,
  type Scope,
} from "../src/model-accounts/pool";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";
import type { ModelAccountStore } from "../src/model-accounts/store";

describe("model accounts routes", () => {
  function fixture() {
    type Row = {
      id: string;
      owner: string;
      provider: string;
      label: string;
      poolEntryId: string;
      priority: number;
      status: string;
      lastError: string | null;
      kind: "api_key" | "subscription";
    };
    const rows: Row[] = [];
    const pools = new Map<
      string,
      Array<{
        id: string;
        priority: number;
        status: string;
        lastErrorCode: null;
      }>
    >();
    const owner = (scope: Scope) =>
      scope.kind === "company" ? "company" : scope.userId;
    const store = {
      list: async (scope: Scope) =>
        rows.filter((r) => r.owner === owner(scope)),
      get: async (scope: Scope, id: string) =>
        rows.find((r) => r.owner === owner(scope) && r.id === id) ?? null,
      create: async (
        scope: Scope,
        input: Pick<Row, "provider" | "label" | "poolEntryId" | "priority"> & {
          kind?: Row["kind"];
        },
      ) => {
        const row = {
          ...input,
          id: crypto.randomUUID(),
          owner: owner(scope),
          status: "ok",
          lastError: null,
          kind: input.kind ?? "api_key",
        };
        rows.push(row);
        return row;
      },
      replacePoolEntry: async (
        scope: Scope,
        id: string,
        poolEntryId: string,
      ) => {
        const row = rows.find((r) => r.owner === owner(scope) && r.id === id);
        if (!row) return [];
        Object.assign(row, { poolEntryId, status: "ok", lastError: null });
        return [row];
      },
      update: async (_scope: Scope, id: string, input: Partial<Row>) => {
        const row = rows.find((r) => r.id === id);
        if (row) Object.assign(row, input);
        return row ? [row] : [];
      },
      remove: async (scope: Scope, id: string) => {
        const i = rows.findIndex(
          (r) => r.id === id && r.owner === owner(scope),
        );
        return i < 0 ? [] : rows.splice(i, 1);
      },
      strategies: async () => new Map(),
      setStrategy: async () => ({}),
    } as unknown as ModelAccountStore;
    let providersFail = false;
    const pool = {
      invoke: async (
        scope: Scope,
        _provider: string,
        op: string,
        body: Record<string, unknown>,
      ) => {
        if (op === "providers" && providersFail)
          throw new ModelAccountOperationError("EACCES", null, "providers");
        if (op === "providers")
          return {
            providers: [
              {
                id: "openrouter",
                label: "OpenRouter",
                keyUrl: "https://openrouter.ai/keys",
              },
            ],
          };
        const key = owner(scope);
        const entries = pools.get(key) ?? [];
        pools.set(key, entries);
        let createdId: string | null = null;
        if (op === "add") {
          createdId = crypto.randomUUID();
          entries.push({
            id: createdId,
            priority: entries.length,
            status: "ok",
            lastErrorCode: null,
          });
        }
        if (op === "move") {
          const index = entries.findIndex((e) => e.id === body.accountId);
          const priority = Number(body.priority);
          if (index >= 0 && Number.isSafeInteger(priority)) {
            const [moved] = entries.splice(index, 1);
            if (moved) entries.splice(priority, 0, moved);
            entries.forEach((e, position) => {
              e.priority = position;
            });
          }
        }
        if (op === "remove") {
          const index = entries.findIndex((e) => e.id === body.accountId);
          if (index >= 0) entries.splice(index, 1);
          entries.forEach((e, position) => {
            e.priority = position;
          });
        }
        return { accounts: entries, strategy: "fill_first", createdId };
      },
    } as unknown as ReturnType<typeof createModelAccountsPool>;
    let status = 200;
    let publicEndpoint = false;
    const request = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(null, {
        status: publicEndpoint
          ? 200
          : auth.includes("openbot-invalid-control-key")
            ? 401
            : status,
      });
    }) as typeof fetch;
    function app(id: string, company = false, role: "admin" | "user" = "user") {
      const requireUser: MiddlewareHandler<{
        Variables: AppVariables;
      }> = async (c, next) => {
        c.set("actor", { id, email: `${id}@example.test`, role });
        await next();
      };
      return createModelAccountsRoutes({
        pool,
        // The pool is this suite's fake, so the read goes through it rather than to a real home.
        readPool: async (scope, provider) =>
          (await pool.invoke(scope, provider, "list", {})) as never,
        store,
        requireUser,
        company,
        personalEnabled: () => true,
        request,
      });
    }
    return {
      app,
      rows: () => rows,
      poolEntries: (id: string) => pools.get(id) ?? [],
      failProviders: () => {
        providersFail = true;
      },
      setStatus: (next: number) => {
        status = next;
      },
      makePublic: () => {
        publicEndpoint = true;
      },
    };
  }
  const post = (
    app: ReturnType<ReturnType<typeof fixture>["app"]>,
    label: string,
  ) =>
    app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openrouter",
        type: "api_key",
        label,
        apiKey: "fake-secret",
      }),
    });

  test("provider list failure has its own message and logs a safe code and exit status", async () => {
    const f = fixture();
    f.failProviders();
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
    let response: Response;
    try {
      response = await f.app("alice").request("/providers");
    } finally {
      console.error = original;
    }
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: "providers_unavailable",
      message:
        "Não foi possível carregar a lista de provedores de IA. Tente novamente.",
    });
    const line = logged.join("\n");
    expect(line).toContain('"type":"model-account-providers-failed"');
    expect(line).toContain('"code":"EACCES"');
    expect(line).toContain('"exitCode":null');
    expect(line).not.toContain("missing runtime");
  });

  test("two accounts, personal isolation, company isolation and no secret in responses", async () => {
    const f = fixture();
    const alice = f.app("alice");
    const first = await post(alice, "First");
    const text = await first.text();
    expect(first.status).toBe(201);
    expect(text).not.toContain("fake-secret");
    expect((await post(alice, "Second")).status).toBe(201);
    expect((await (await alice.request("/")).json()).accounts).toHaveLength(2);
    expect(
      (await (await f.app("bob").request("/")).json()).accounts,
    ).toHaveLength(0);
    expect(
      (await (await f.app("boss", true, "admin").request("/")).json()).accounts,
    ).toHaveLength(0);
    expect(
      (
        await f
          .app("bob")
          .request(`/${JSON.parse(text).account.id}`, { method: "DELETE" })
      ).status,
    ).toBe(404);
    expect((await f.app("bob", true).request("/")).status).toBe(403);
  });
  test.each([
    [401, 400],
    [402, 402],
    [503, 502],
  ])("validation %i yields %i without secret", async (upstream, expected) => {
    const f = fixture();
    f.setStatus(upstream);
    const res = await post(f.app("alice"), "Test");
    expect(res.status).toBe(expected);
    expect(await res.text()).not.toContain("fake-secret");
  });
  test("public model listing cannot validate a key", async () => {
    const f = fixture();
    f.makePublic();
    expect((await post(f.app("alice"), "Test")).status).toBe(502);
  });

  const reconnect = (
    app: ReturnType<ReturnType<typeof fixture>["app"]>,
    id: string,
    provider = "openrouter",
  ) =>
    app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider,
        type: "api_key",
        label: "Ignored name",
        apiKey: "fresh-fake-secret",
        replaces: id,
      }),
    });

  test("reconnecting a key keeps the row, its name and its place", async () => {
    const f = fixture();
    const alice = f.app("alice");
    const created = (await (await post(alice, "First")).json()) as {
      account: { id: string; priority: number; label: string };
    };
    const [oldEntry] = f.poolEntries("alice");
    const response = await reconnect(alice, created.account.id);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      account: {
        id: string;
        label: string;
        priority: number;
        kind: string;
        provider: string;
      };
    };
    expect(body.account).toMatchObject({
      id: created.account.id,
      label: "First",
      priority: created.account.priority,
      kind: "api_key",
      provider: "openrouter",
    });
    expect(f.rows()).toHaveLength(1);
    const [row] = f.rows();
    expect(row?.poolEntryId).not.toBe(oldEntry?.id);
    expect(f.poolEntries("alice")).toHaveLength(1);
    expect(f.poolEntries("alice")[0]?.id).toBe(row?.poolEntryId);
  });

  test("another person's account id is a 404 and changes nothing", async () => {
    const f = fixture();
    const created = (await (await post(f.app("alice"), "First")).json()) as {
      account: { id: string };
    };
    const before = f.rows().map((row) => ({ ...row }));
    const response = await reconnect(f.app("bob"), created.account.id);
    expect(response.status).toBe(404);
    expect(f.rows()).toEqual(before);
    expect(f.poolEntries("alice")).toHaveLength(1);
    expect(f.poolEntries("bob")).toHaveLength(0);
  });

  test("an account of another provider is a 404 and changes nothing", async () => {
    const f = fixture();
    const created = (await (await post(f.app("alice"), "First")).json()) as {
      account: { id: string };
    };
    const before = f.rows().map((row) => ({ ...row }));
    const response = await reconnect(
      f.app("alice"),
      created.account.id,
      "anthropic",
    );
    expect(response.status).toBe(404);
    expect(f.rows()).toEqual(before);
    expect(f.poolEntries("alice")).toHaveLength(1);
  });

  test("a key the provider refuses does not touch the old row or pool entry", async () => {
    const f = fixture();
    const alice = f.app("alice");
    const created = (await (await post(alice, "First")).json()) as {
      account: { id: string };
    };
    const before = f.rows().map((row) => ({ ...row }));
    f.setStatus(401);
    const response = await reconnect(alice, created.account.id);
    expect(response.status).toBe(400);
    expect(f.rows()).toEqual(before);
    expect(f.poolEntries("alice")).toHaveLength(1);
  });

  test("a malformed replacement id is refused before the provider is asked", async () => {
    const f = fixture();
    const alice = f.app("alice");
    const response = await reconnect(alice, "not-an-account-id");
    expect(response.status).toBe(400);
    expect(f.rows()).toHaveLength(0);
    expect(f.poolEntries("alice")).toHaveLength(0);
  });
});
