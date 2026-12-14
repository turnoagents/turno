import { expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type {
  createModelAccountsPool,
  Scope,
} from "../src/model-accounts/pool";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";
import type { ModelAccountStore } from "../src/model-accounts/store";

// The pool answers with no entries (its Hermes profile is not mounted, say). The listing must show the
// account as needing attention and must NOT delete the row that holds it.
test("a listing whose pool does not know an account shows it as needing to reconnect and keeps its row", async () => {
  const rows = [
    {
      id: "acc-1",
      owner: "ana",
      provider: "openrouter",
      label: "Minha chave",
      poolEntryId: "entry-gone",
      priority: 0,
      status: "ok",
      lastError: null,
      kind: "api_key",
      accountIdentifier: null,
      createdAt: new Date("2026-11-01T00:00:00Z"),
    },
  ];
  const removed: string[] = [];
  const store = {
    list: async (scope: Scope) =>
      rows.filter(
        (r) =>
          r.owner === (scope.kind === "company" ? "company" : scope.userId),
      ),
    remove: async (_scope: Scope, id: string) => {
      removed.push(id);
      return [];
    },
    update: async () => [],
    strategies: async () => new Map(),
    setStrategy: async () => ({}),
  } as unknown as ModelAccountStore;
  const pool = {
    invoke: async (_scope: Scope, _provider: string, op: string) => {
      if (op === "list") return { accounts: [], strategy: "fill_first" };
      return { accounts: [], strategy: "fill_first" };
    },
  } as unknown as ReturnType<typeof createModelAccountsPool>;
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", {
      id: "ana",
      email: "ana@example.test",
      role: "user",
    } as never);
    await next();
  };
  const app = createModelAccountsRoutes({
    pool,
    /*
     * THE FAKE IS THE POOL HERE (#415). This suite's pool only exists behind `invoke`; without this
     * the route would read the real `auth.json`, find no home, and answer from an empty pool. Doing
     * the read through the same fake keeps the test measuring the listing rule it is about.
     */
    readPool: async (scope, provider) =>
      (await pool.invoke(scope, provider, "list", {})) as never,
    store,
    requireUser,
    company: false,
    personalEnabled: () => true,
    request: (async () => new Response(null, { status: 200 })) as typeof fetch,
  });
  const response = await app.request("/");
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    accounts: Array<{ id: string; status: string }>;
  };
  expect(body.accounts.map((a) => [a.id, a.status])).toEqual([
    ["acc-1", "reconnect"],
  ]);
  expect(removed).toEqual([]);
  expect(rows).toHaveLength(1);
});
