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

const ROW_A = "11111111-1111-4111-8111-111111111111";
const ROW_B = "22222222-2222-4222-8222-222222222222";

/**
 * A pool and a metadata store that can each fail on demand. Row A has its pool entry; row B is an
 * orphan: its pool entry is gone, the way an interrupted removal leaves it.
 */
function fixture() {
  const flags = {
    failStoreRemove: false,
    failPoolList: false,
    timeoutsLeft: 0,
  };
  const rows = [
    {
      id: ROW_A,
      owner: "alice",
      provider: "openrouter",
      label: "A",
      poolEntryId: "pool-a",
      priority: 0,
      status: "ok",
      lastError: null,
      kind: "api_key",
      createdAt: new Date(0),
      quotaSnapshot: null,
      quotaFetchedAt: null,
    },
    {
      id: ROW_B,
      owner: "alice",
      provider: "openrouter",
      label: "B",
      poolEntryId: "pool-b",
      priority: 1,
      status: "ok",
      lastError: null,
      kind: "api_key",
      createdAt: new Date(0),
      quotaSnapshot: null,
      quotaFetchedAt: null,
    },
  ];
  const pool = [
    {
      id: "pool-a",
      priority: 0,
      status: "ok",
      lastErrorCode: null,
      pausedUntil: null,
    },
  ];
  const owner = (scope: Scope) =>
    scope.kind === "company" ? "company" : scope.userId;
  const store = {
    list: async (scope: Scope) =>
      rows.filter((row) => row.owner === owner(scope)),
    get: async (scope: Scope, id: string) =>
      rows.find((row) => row.owner === owner(scope) && row.id === id) ?? null,
    remove: async (scope: Scope, id: string) => {
      if (flags.failStoreRemove) throw new Error("database unavailable");
      const index = rows.findIndex(
        (row) => row.owner === owner(scope) && row.id === id,
      );
      if (index >= 0) rows.splice(index, 1);
      return index >= 0 ? [{ id }] : [];
    },
    update: async () => [],
    strategies: async () => new Map(),
    setStrategy: async () => ({}),
  } as unknown as ModelAccountStore;
  const poolFake = {
    invoke: async (
      _scope: Scope,
      _provider: string,
      op: string,
      body: Record<string, unknown>,
    ) => {
      if (op === "list" && flags.failPoolList)
        throw new Error("hermes unavailable");
      if (op === "remove" && flags.timeoutsLeft > 0) {
        flags.timeoutsLeft--;
        throw new ModelAccountOperationError("hermes_timeout", null, "remove");
      }
      if (op === "remove") {
        const index = pool.findIndex((entry) => entry.id === body.accountId);
        // Hermes exits non-zero when the entry is already gone, as it does in production.
        if (index < 0) throw new Error("hermes_account_operation_failed");
        pool.splice(index, 1);
      }
      return { accounts: [...pool], strategy: "fill_first", createdId: null };
    },
  } as unknown as ReturnType<typeof createModelAccountsPool>;
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", { id: "alice", email: "alice@example.test", role: "user" });
    await next();
  };
  const app = createModelAccountsRoutes({
    pool: poolFake,
    // Orphan rows only exist in this fake pool; reading a real home would hide them (#415).
    readPool: async (scope, provider) =>
      (await poolFake.invoke(scope, provider, "list", {})) as never,
    store,
    requireUser,
    company: false,
    personalEnabled: () => true,
  });
  return { app, rows, pool, flags };
}

describe("orphan accounts", () => {
  /*
   * A list never deletes a person's account (83573dcc): the pool can be empty for a reason that is
   * not the account's (a Hermes profile not mounted, the runtime not installed). A row whose pool
   * entry is gone is shown as needing attention (`invalid`) so the person can reconnect or remove it.
   */
  test("a removal whose metadata delete fails still answers deleted, and the leftover row is shown as needing attention, never deleted by the list", async () => {
    const f = fixture();
    f.flags.failStoreRemove = true;
    const removed = await f.app.request(`/${ROW_A}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ deleted: true });
    expect(f.pool.map((entry) => entry.id)).toEqual([]);
    f.flags.failStoreRemove = false;
    const rowsBefore = f.rows.map((row) => row.id);
    const list = await (await f.app.request("/")).json();
    const leftover = list.accounts.find(
      (account: { id: string }) => account.id === ROW_A,
    );
    expect(leftover?.status).toBe("reconnect");
    expect(f.rows.map((row) => row.id)).toEqual(rowsBefore);
  });

  test("a row whose pool entry is gone is kept and shown as needing to reconnect", async () => {
    const f = fixture();
    const list = await (await f.app.request("/")).json();
    const byId = new Map(
      list.accounts.map((account: { id: string; status: string }) => [
        account.id,
        account.status,
      ]),
    );
    expect(byId.get(ROW_A)).not.toBe("reconnect");
    expect(byId.get(ROW_B)).toBe("reconnect");
    expect(f.rows.map((row) => row.id)).toEqual([ROW_A, ROW_B]);
  });

  test("removing an orphan whose pool entry is gone deletes the row and answers 200", async () => {
    const f = fixture();
    const removed = await f.app.request(`/${ROW_B}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ deleted: true });
    expect(f.rows.map((row) => row.id)).toEqual([ROW_A]);
  });

  test("a failed pool read removes nothing: the list answers 502 and keeps every row", async () => {
    const f = fixture();
    f.flags.failPoolList = true;
    const res = await f.app.request("/");
    expect(res.status).toBe(502);
    expect(f.rows.map((row) => row.id)).toEqual([ROW_A, ROW_B]);
  });

  test("a normal removal leaves nothing behind", async () => {
    const f = fixture();
    const removed = await f.app.request(`/${ROW_A}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(f.rows.map((row) => row.id)).toEqual([ROW_B]);
    expect(f.pool.map((entry) => entry.id)).toEqual([]);
  });

  test("a removal that timed out once is tried again and succeeds (#365)", async () => {
    const f = fixture();
    f.flags.timeoutsLeft = 1;
    const removed = await f.app.request(`/${ROW_A}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(f.pool.map((entry) => entry.id)).toEqual([]);
  });

  test("a removal that times out twice answers 502 and keeps the row (#365)", async () => {
    const f = fixture();
    f.flags.timeoutsLeft = 2;
    const removed = await f.app.request(`/${ROW_A}`, { method: "DELETE" });
    expect(removed.status).toBe(502);
    expect(f.rows.map((row) => row.id)).toContain(ROW_A);
  });
});
