import { expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type { createModelAccountsPool } from "../src/model-accounts/pool";
import {
  type ClaudeCodeSource,
  createModelAccountsRoutes,
  sameAccount,
} from "../src/model-accounts/routes";
import type { ModelAccountStore } from "../src/model-accounts/store";

/*
 * CEO, 14/11: an authorized Claude account appeared nowhere (not in My AI accounts, not in the usage
 * rings), and authorizing the same account again listed it twice. These pin both.
 */

const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
  c,
  next,
) => {
  c.set("actor", {
    id: "ana",
    email: "ana@example.test",
    role: "admin",
  } as never);
  await next();
};

const emptyStore = {
  list: async () => [],
  update: async () => [],
  strategies: async () => new Map(),
  setStrategy: async () => ({}),
} as unknown as ModelAccountStore;
const emptyPool = {
  invoke: async () => ({ accounts: [], strategy: "fill_first" }),
} as unknown as ReturnType<typeof createModelAccountsPool>;

function claudeFor(owner: string): ClaudeCodeSource & { removed: string[] } {
  const removed: string[] = [];
  return {
    removed,
    list: async (ownerUserId) => ({
      accounts:
        ownerUserId === owner
          ? [
              {
                id: "cc-1",
                label: "Claude",
                email: "ana@example.test",
                plan: "pro",
                connected: true,
                createdAt: "2026-11-14T20:00:00.000Z",
              },
            ]
          : [],
    }),
    usage: async (ownerUserId, accountId) => {
      if (ownerUserId !== owner || accountId !== "cc-1")
        throw new Error("account_not_found");
      return {
        plan: "pro",
        source: "oauth_usage_api",
        windows: [
          {
            key: "session",
            usedPercent: 40,
            resetAt: "2026-11-14T23:00:00.000Z",
            scope: "account",
          },
        ],
        unavailableReason: null,
      };
    },
    remove: async (ownerUserId, accountId) => {
      if (ownerUserId !== owner) return false;
      removed.push(accountId);
      return true;
    },
  };
}

function routes(
  claudeCode: ClaudeCodeSource,
  company = false,
  companyAlone?: () => Promise<boolean>,
) {
  return createModelAccountsRoutes({
    pool: emptyPool,
    store: emptyStore,
    requireUser,
    company,
    ...(companyAlone ? { companyAlone } : {}),
    personalEnabled: () => true,
    claudeCode,
    request: (async () => new Response(null, { status: 200 })) as typeof fetch,
  });
}

test("a connected Claude Plan account is listed in My AI accounts, under Claude, by its e-mail", async () => {
  const response = await routes(claudeFor("ana")).request("/");
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    accounts: Array<Record<string, unknown>>;
  };
  expect(body.accounts).toHaveLength(1);
  expect(body.accounts[0]).toMatchObject({
    id: "claude-code:cc-1",
    provider: "claude-code",
    vendor: "anthropic",
    label: "ana@example.test",
    kind: "subscription",
    status: "ok",
  });
});

test("its plan usage is read for the usage rings, and only for its owner", async () => {
  const mine = await routes(claudeFor("ana")).request(
    "/claude-code:cc-1/quota",
    { method: "POST" },
  );
  expect(mine.status).toBe(200);
  const body = (await mine.json()) as {
    quota: { provider: string; windows: Array<{ usedPercent: number }> };
  };
  expect(body.quota.provider).toBe("claude-code");
  expect(body.quota.windows[0]?.usedPercent).toBe(40);

  const someoneElse = await routes(claudeFor("bia")).request(
    "/claude-code:cc-1/quota",
    { method: "POST" },
  );
  expect(someoneElse.status).toBe(404);
});

test("removing it from the list removes the Claude Plan account, and nobody else's", async () => {
  const claude = claudeFor("ana");
  const response = await routes(claude).request("/claude-code:cc-1", {
    method: "DELETE",
  });
  expect(response.status).toBe(200);
  expect(claude.removed).toEqual(["cc-1"]);
  const other = claudeFor("bia");
  expect(
    (await routes(other).request("/claude-code:cc-1", { method: "DELETE" }))
      .status,
  ).toBe(404);
  expect(other.removed).toEqual([]);
});

test("a one-person company lists the person's Claude Plan; two people do not", async () => {
  const one = await routes(claudeFor("ana"), true, async () => true).request(
    "/",
  );
  const body = (await one.json()) as {
    accounts: Array<{ provider: string }>;
  };
  expect(
    body.accounts.some((account) => account.provider === "claude-code"),
  ).toBe(true);

  const two = await routes(claudeFor("ana"), true, async () => false).request(
    "/",
  );
  expect(await two.text()).not.toContain("claude-code:");
});

test("a one-person company may remove the plan; a two-person one cannot", async () => {
  const alone = claudeFor("ana");
  expect(
    (
      await routes(alone, true, async () => true).request("/claude-code:cc-1", {
        method: "DELETE",
      })
    ).status,
  ).toBe(200);
  expect(alone.removed).toEqual(["cc-1"]);

  const shared = claudeFor("ana");
  expect(
    (
      await routes(shared, true, async () => false).request(
        "/claude-code:cc-1",
        { method: "DELETE" },
      )
    ).status,
  ).toBe(404);
  expect(shared.removed).toEqual([]);
});

test("a plan authorized again with the same e-mail is the account the person already has", () => {
  const rows = [
    {
      id: "acc-1",
      provider: "openai-codex",
      kind: "subscription",
      poolEntryId: "old",
      accountIdentifier: "Ana@Example.test",
    },
    {
      id: "acc-2",
      provider: "openai-codex",
      kind: "subscription",
      poolEntryId: "other",
      accountIdentifier: "bia@example.test",
    },
    {
      id: "acc-3",
      provider: "openrouter",
      kind: "api_key",
      poolEntryId: "key",
      accountIdentifier: "ana@example.test",
    },
  ];
  expect(sameAccount(rows, "openai-codex", " ana@example.test ")?.id).toBe(
    "acc-1",
  );
  expect(sameAccount(rows, "openai-codex", "carla@example.test")).toBeNull();
  // A key, or another provider, is never "the same plan".
  expect(sameAccount(rows, "openrouter", "ana@example.test")).toBeNull();
  // No e-mail known: never guessed.
  expect(sameAccount(rows, "openai-codex", null)).toBeNull();
});
