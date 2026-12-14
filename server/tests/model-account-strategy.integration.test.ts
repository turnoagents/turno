import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { modelAccounts, users } from "../src/db/schema";
import type {
  createModelAccountsPool,
  Scope,
} from "../src/model-accounts/pool";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";
import { createModelAccountStore } from "../src/model-accounts/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * A POOL DEFAULT IS NOT A CHOICE (#130).
 *
 * Hermes answers `fill_first` for every pool, so before this a new account looked exactly like one
 * whose owner had chosen fill_first, and the screen kept "not chosen" in localStorage. The server
 * now stores the choice (`model_account_strategies`) and reports `null` until there is one.
 *
 * The run-time path does not change: with no row the server sends no strategy to the pool, and the
 * pool keeps its own `fill_first`. The test asserts the pool was not told a strategy on a fresh
 * account — the default is what runs.
 */
const configured = process.env.TEST_DATABASE_URL?.trim();

describe.skipIf(!configured)("model account strategies", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const store = createModelAccountStore(database);
  const prefix = `account-strategy-${randomUUID()}`;
  const alice = `${prefix}-alice`;
  const bob = `${prefix}-bob`;
  const carol = `${prefix}-carol`;
  const strategiesByScope = new Map<string, string>();
  const strategyCalls: Array<{ provider: string; strategy: string }> = [];
  const fakeFetch = (async () =>
    new Response(null, { status: 200 })) as typeof fetch;

  const scopeKey = (scope: Scope) =>
    scope.kind === "company" ? "company" : scope.userId;

  const pool = {
    invoke: async (
      scope: Scope,
      _provider: string,
      operation: string,
      body: Record<string, unknown>,
    ) => {
      if (operation === "providers")
        return {
          providers: [
            {
              id: "openrouter",
              label: "OpenRouter",
              keyUrl: "https://openrouter.ai/keys",
            },
          ],
        };
      const key = scopeKey(scope);
      if (operation === "strategy") {
        strategyCalls.push({
          provider: _provider,
          strategy: String(body.strategy),
        });
        strategiesByScope.set(key, String(body.strategy));
        return {
          accounts: [],
          strategy: String(body.strategy),
          createdId: null,
        };
      }
      return {
        accounts: [],
        strategy: strategiesByScope.get(key) ?? "fill_first",
        createdId: null,
      };
    },
  } as unknown as ReturnType<typeof createModelAccountsPool>;

  function app(id: string) {
    const requireUser: MiddlewareHandler<{
      Variables: AppVariables;
    }> = async (c, next) => {
      c.set("actor", { id, email: `${id}@example.test`, role: "user" });
      await next();
    };
    return createModelAccountsRoutes({
      pool,
      store,
      requireUser,
      company: false,
      personalEnabled: () => true,
      request: fakeFetch,
    });
  }

  afterAll(async () => {
    await database.delete(users).where(inArray(users.id, [alice, bob, carol]));
  });

  afterAll(async () => {
    await database.$client.close();
  });

  test("null until chosen; PUT saves; a legacy non-default pool value survives", async () => {
    await database.insert(users).values([
      { id: alice, email: `${alice}@example.test` },
      { id: bob, email: `${bob}@example.test` },
      { id: carol, email: `${carol}@example.test` },
    ]);
    await database.insert(modelAccounts).values(
      [alice, bob, carol].map((owner) => ({
        ownerType: "person" as const,
        ownerUserId: owner,
        provider: "openrouter",
        label: "Conta",
        kind: "api_key" as const,
        poolEntryId: `${owner}-entry`,
        priority: 0,
        status: "ok",
      })),
    );

    const first = await (await app(alice).request("/")).json();
    expect(first.strategies.openrouter).toBeNull();
    // No choice means no strategy was sent to the pool, so its own fill_first is what runs.
    expect(strategyCalls).toHaveLength(0);

    const saved = await app(alice).request("/strategy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openrouter",
        strategy: "round_robin",
      }),
    });
    expect(saved.status).toBe(200);
    expect((await saved.json()).strategy).toBe("round_robin");
    expect(strategyCalls).toHaveLength(1);
    expect(await store.strategies({ kind: "person", userId: alice })).toEqual(
      new Map([["openrouter", "round_robin"]]),
    );

    const after = await (await app(alice).request("/")).json();
    expect(after.strategies.openrouter).toBe("round_robin");

    // Bob is new too: the pool's default is fill_first, and the answer is still null.
    expect(
      (await (await app(bob).request("/")).json()).strategies.openrouter,
    ).toBeNull();

    // Carol's pool was already set to least_used before this table existed. It was a decision;
    // reporting null would tell the screen the person had not chosen.
    strategiesByScope.set(carol, "least_used");
    expect(
      (await (await app(carol).request("/")).json()).strategies.openrouter,
    ).toBe("least_used");

    const invalid = await app(alice).request("/strategy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "openrouter", strategy: "random" }),
    });
    expect(invalid.status).toBe(400);
  }, 20000);
});
