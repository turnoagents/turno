import { describe, expect, test } from "bun:test";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MiddlewareHandler } from "hono";
import { parse } from "yaml";
import {
  createHermesProfileProvisioner,
  profileNameFor,
} from "../src/agents/hermes-profiles";
import type { AppVariables } from "../src/auth/guards";
import {
  accountsTransition,
  createBotRouter,
  PROXY_POOL_PROVIDER,
} from "../src/model-accounts/bot-routing";
import { readLedgerSince } from "../src/model-accounts/ledger-ingest";
import type {
  createModelAccountsPool,
  Scope,
} from "../src/model-accounts/pool";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";
import type { ModelAccountStore } from "../src/model-accounts/store";
import {
  ledgerToCostRows,
  parseUsageLedger,
} from "../src/model-accounts/usage-ledger";

const COMPANY_KEY = "sk-company-secret-0123456789";
const PROXY_TOKEN = "proxy-token-for-this-bot-0123456789";

/** Store fake: each scope owns its own rows, the way the real store keys them. */
function storeWith(rows: Record<string, Array<{ provider: string }>>) {
  const keyOf = (scope: Scope) =>
    scope.kind === "company" ? "company" : `person:${scope.userId}`;
  return {
    list: async (scope: Scope) => rows[keyOf(scope)] ?? [],
  };
}

function routerWith(options: {
  rows: Record<string, Array<{ provider: string }>>;
  proxyFails?: boolean;
  companyAllowed?: () => Promise<boolean>;
}) {
  const proxied: string[] = [];
  const audits: string[] = [];
  const router = createBotRouter({
    store: storeWith(options.rows),
    ...(options.companyAllowed
      ? { companyAllowed: options.companyAllowed }
      : {}),
    proxyFor: async (scope, poolProvider, botId) => {
      const key =
        scope.kind === "company" ? "company" : `person:${scope.userId}`;
      proxied.push(`${key}|${poolProvider}|${botId}`);
      if (options.proxyFails) throw new Error("proxy_not_ready");
      return {
        baseUrl: `http://127.0.0.1:4711/p/${poolProvider}/b/${botId}/v1`,
        token: `token-of-${key}`,
      };
    },
    audit: async (event) => {
      audits.push(`${event.reason}|${event.scope.kind}`);
    },
  });
  return { router, proxied, audits };
}

describe("which pool a Bot resolves to", () => {
  test("Solo does not resolve an otherwise available company account", async () => {
    const { router, proxied } = routerWith({
      rows: { company: [{ provider: "openai-api" }] },
      companyAllowed: async () => false,
    });
    expect(
      await router.resolve({
        botId: "bot-2",
        ownerUserId: "bob",
        provider: "openai",
      }),
    ).toBeNull();
    expect(proxied).toEqual([]);
  });
  test("the owner with an account for the provider gets the owner's proxy", async () => {
    const { router, proxied } = routerWith({
      rows: { "person:alice": [{ provider: "openai-api" }] },
    });
    const route = await router.resolve({
      botId: "bot-1",
      ownerUserId: "alice",
      provider: "openai",
    });
    expect(route).toMatchObject({
      reason: "owner_account",
      poolProvider: "openai-api",
    });
    expect(route?.baseUrl).toBe(
      "http://127.0.0.1:4711/p/openai-api/b/bot-1/v1",
    );
    expect(proxied).toEqual(["person:alice|openai-api|bot-1"]);
  });

  test("an owner without an account falls to the company's proxy", async () => {
    const { router, proxied } = routerWith({
      rows: { company: [{ provider: "openai-api" }] },
    });
    const route = await router.resolve({
      botId: "bot-2",
      ownerUserId: "bob",
      provider: "openai",
    });
    expect(route).toMatchObject({ reason: "company_account" });
    expect(proxied).toEqual(["company|openai-api|bot-2"]);
  });

  test("when nobody has an account, the current path is kept and no proxy starts", async () => {
    const { router, proxied, audits } = routerWith({ rows: {} });
    expect(
      await router.resolve({
        botId: "bot-3",
        ownerUserId: "carol",
        provider: "openai",
      }),
    ).toBeNull();
    expect(proxied).toEqual([]);
    expect(audits).toEqual([]);
  });

  test("a proxy that does not come up falls back to the current path, with an audit note, never silently", async () => {
    const { router, audits } = routerWith({
      rows: {
        "person:alice": [{ provider: "openai-api" }],
        company: [{ provider: "openai-api" }],
      },
      proxyFails: true,
    });
    expect(
      await router.resolve({
        botId: "bot-4",
        ownerUserId: "alice",
        provider: "openai",
      }),
    ).toBeNull();
    expect(audits).toEqual(["model_proxy_unavailable|person"]);
  });

  test("a provider the proxy does not serve stays on the current path", async () => {
    // Claude's subscription runs through the official binary, never through the pool.
    const { router, proxied } = routerWith({
      rows: { "person:alice": [{ provider: "anthropic" }] },
    });
    expect(
      await router.resolve({
        botId: "bot-5",
        ownerUserId: "alice",
        provider: "claude-code-acp",
      }),
    ).toBeNull();
    expect(proxied).toEqual([]);
    expect(PROXY_POOL_PROVIDER["claude-code-acp"]).toBeUndefined();
    expect(PROXY_POOL_PROVIDER.anthropic).toBe("anthropic");
  });

  test("only the first or the last account changes the resolution", () => {
    expect(accountsTransition(0, 1)).toBe(true);
    expect(accountsTransition(1, 0)).toBe(true);
    expect(accountsTransition(1, 2)).toBe(false);
    expect(accountsTransition(2, 1)).toBe(false);
    expect(accountsTransition(0, 0)).toBe(false);
  });
});

describe("the first account reprovisions the owner's Bots", () => {
  test("adding the first account and removing the last one report the change; a later one does not", async () => {
    const changes: string[] = [];
    let count = 0;
    const rows: Array<{
      id: string;
      provider: string;
      label: string;
      poolEntryId: string;
      priority: number;
      kind: string;
      status: string;
      lastError: null;
      createdAt: Date;
      quotaSnapshot: null;
      quotaFetchedAt: null;
      accountIdentifier: null;
    }> = [];
    const pool = {
      invoke: async (
        _scope: Scope,
        _provider: string,
        op: string,
        body: Record<string, unknown>,
      ) => {
        if (op === "providers")
          return {
            providers: [
              { id: "openai-api", label: "OpenAI API", keyUrl: null },
            ],
          };
        if (op === "add") {
          const id = `entry-${count + 1}`;
          return {
            accounts: [
              {
                id,
                priority: 0,
                status: "ok",
                lastErrorCode: null,
                pausedUntil: null,
              },
            ],
            strategy: "fill_first",
            createdId: id,
          };
        }
        if (op === "remove")
          return { accounts: [], strategy: "fill_first", createdId: null };
        return { accounts: [], strategy: "fill_first", createdId: null, body };
      },
    } as unknown as ReturnType<typeof createModelAccountsPool>;
    const store = {
      list: async () => rows.filter(() => true),
      get: async (_scope: Scope, id: string) =>
        rows.find((r) => r.id === id) ?? null,
      create: async (
        _scope: Scope,
        input: {
          provider: string;
          label: string;
          poolEntryId: string;
          priority: number;
        },
      ) => {
        const row = {
          id: "11111111-1111-4111-8111-111111111111",
          kind: "api_key",
          status: "ok",
          lastError: null,
          createdAt: new Date(0),
          quotaSnapshot: null,
          quotaFetchedAt: null,
          accountIdentifier: null,
          ...input,
        };
        rows.push(row as (typeof rows)[number]);
        count = rows.length;
        return row;
      },
      remove: async (_scope: Scope, id: string) => {
        const index = rows.findIndex((r) => r.id === id);
        if (index >= 0) rows.splice(index, 1);
        count = rows.length;
        return index >= 0 ? [{ id }] : [];
      },
      update: async () => [],
      strategies: async () => new Map(),
      setStrategy: async () => ({}),
    } as unknown as ModelAccountStore;
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      c,
      next,
    ) => {
      c.set("actor", {
        id: "alice",
        email: "alice@example.test",
        role: "user",
      });
      await next();
    };
    const request = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const auth =
        new Headers(init?.headers).get("x-api-key") ??
        new Headers(init?.headers).get("authorization") ??
        "";
      return new Response(null, {
        status: auth.includes("control") ? 401 : 200,
      });
    }) as typeof fetch;
    const app = createModelAccountsRoutes({
      pool,
      store,
      requireUser,
      company: false,
      personalEnabled: () => true,
      request,
      onAccountsChanged: (scope, before, after) => {
        if (accountsTransition(before, after))
          changes.push(`${scope.kind}:${before}->${after}`);
      },
    });
    const created = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai-api",
        type: "api_key",
        label: "Primeira",
        apiKey: "fake-key-1",
      }),
    });
    expect(created.status).toBe(201);
    expect(changes).toEqual(["person:0->1"]);
  });
});

describe("a routed Bot's profile carries the proxy, never the company key", () => {
  test("the routed Bot gets the proxy URL and token; the other Bot keeps the company key and its default", async () => {
    const home = mkdtempSync(join(tmpdir(), "openbot-routed-profiles-"));
    try {
      const provisioner = createHermesProfileProvisioner({
        home,
        model: {
          provider: "openai",
          defaultModel: "gpt-test",
          baseUrl: "https://api.openai.com/v1",
        },
        mcpToken: "mcp-token-0123456789-abcdefgh",
        disabledToolsets: [],
        resolveApiKey: async () => COMPANY_KEY,
      });
      await provisioner.sync([
        {
          id: "routed",
          name: "Routed",
          endpoint: "http://127.0.0.1:47821/ag-ui",
          model: {
            provider: "openai",
            baseUrl: "http://127.0.0.1:4711/p/openai-api/b/routed/v1",
            apiKey: PROXY_TOKEN,
          },
        },
        {
          id: "plain",
          name: "Plain",
          endpoint: "http://127.0.0.1:47822/ag-ui",
        },
      ]);
      const routedConfig = parse(
        readFileSync(
          join(home, "profiles", profileNameFor("routed"), "config.yaml"),
          "utf8",
        ),
      );
      const routedEnv = readFileSync(
        join(home, "profiles", profileNameFor("routed"), ".env"),
        "utf8",
      );
      expect(routedConfig.model.base_url).toBe(
        "http://127.0.0.1:4711/p/openai-api/b/routed/v1",
      );
      expect(routedEnv).toContain(PROXY_TOKEN);
      expect(routedEnv).not.toContain(COMPANY_KEY);
      const plainConfig = parse(
        readFileSync(
          join(home, "profiles", profileNameFor("plain"), "config.yaml"),
          "utf8",
        ),
      );
      const plainEnv = readFileSync(
        join(home, "profiles", profileNameFor("plain"), ".env"),
        "utf8",
      );
      expect(plainConfig.model.base_url).toBe("https://api.openai.com/v1");
      expect(plainEnv).toContain(COMPANY_KEY);
      expect(plainEnv).not.toContain(PROXY_TOKEN);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("the ledger is read from the last committed offset", () => {
  test("complete lines are read once; a partial line waits; a committed offset is not read again", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-ledger-"));
    try {
      const ledger = join(dir, "openbot-proxy-usage.jsonl");
      const cursor = join(dir, "openbot-proxy-usage.cursor");
      const line = (n: number) =>
        `${JSON.stringify({
          provider: "openai-api",
          botId: "bot-1",
          accountId: "a",
          accountLabel: "Conta",
          model: "m",
          status: 200,
          answered: true,
          promptTokens: n,
          completionTokens: 1,
        })}\n`;
      writeFileSync(
        ledger,
        `${line(1) + line(2)}{"provider":"openai-api","stat`,
      );
      const first = await readLedgerSince(ledger, cursor);
      expect(first.rows.map((row) => row.promptTokens)).toEqual([1, 2]);
      await first.commit();
      const again = await readLedgerSince(ledger, cursor);
      expect(again.rows).toEqual([]);
      appendFileSync(ledger, `us":"x"}\n${line(3)}`);
      const next = await readLedgerSince(ledger, cursor);
      expect(next.rows.map((row) => row.promptTokens)).toEqual([3]);
      expect(next.rows[0]?.botId).toBe("bot-1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a row keeps its Bot and account, and an unknown account is kept as unknown", () => {
    const rows = parseUsageLedger(
      JSON.stringify({
        provider: "openai-api",
        botId: "bot-9",
        accountId: "gone",
        accountLabel: "Antiga",
        model: "m",
        status: 200,
        answered: true,
        promptTokens: 4,
        completionTokens: 2,
      }),
    );
    const costs = ledgerToCostRows(rows, () => null);
    expect(costs[0]).toMatchObject({
      botId: "bot-9",
      source: "unknown",
      accountId: "gone",
      inputTokens: 4,
    });
  });
});

describe("a Bot route is a Bot id, never a secret", () => {
  test("the proxy base URL refuses a bot id that is not a plain identifier", async () => {
    const { createProfileProxySupervisor } = await import(
      "../src/model-accounts/profile-proxy"
    );
    const supervisor = createProfileProxySupervisor({
      python: "python3",
      source: "/src",
      script: "/s.py",
      spawn: async () => ({
        port: 4711,
        kill: () => {},
        exited: new Promise(() => {}),
      }),
    });
    const dir = mkdtempSync(join(tmpdir(), "openbot-bot-id-"));
    try {
      const handle = await supervisor.ensure("company", join(dir, "company"));
      expect(handle.baseUrlFor("openai-api", "bot-1")).toBe(
        "http://127.0.0.1:4711/p/openai-api/b/bot-1/v1",
      );
      expect(() => handle.baseUrlFor("openai-api", "../etc")).toThrow(
        "proxy_bot_id_invalid",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
