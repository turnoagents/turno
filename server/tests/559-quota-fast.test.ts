import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type {
  createModelAccountsPool,
  Scope,
} from "../src/model-accounts/pool";
import { createModelAccountsRoutes } from "../src/model-accounts/routes";
import type { ModelAccountStore } from "../src/model-accounts/store";

/*
 * #559: a quota POST waited for the provider, 17–20 s in production. The screen opens on the
 * held answer; a first read gets a short grace and then says `not_read_yet` while the refresh
 * continues. One slow account is capped alone and recorded as `read_timeout`.
 */

const ID = "44444444-4444-4444-8444-444444444444";

function fixture(slowMs: number) {
  const rows = [
    {
      id: ID,
      ownerType: "person",
      ownerUserId: "alice",
      provider: "commandcode",
      label: "CommandCode",
      kind: "api_key",
      poolEntryId: "entry-cc",
      priority: 0,
      status: "ok",
      lastError: null,
      accountIdentifier: null,
      quotaSnapshot: null as Record<string, unknown> | null,
      quotaFetchedAt: null as Date | null,
      createdAt: new Date(),
    },
  ];
  const store = {
    async get(scope: Scope, id: string) {
      return scope.kind === "person" && scope.userId === "alice"
        ? (rows.find((row) => row.id === id) ?? null)
        : null;
    },
    async setQuota(
      _scope: Scope,
      id: string,
      quota: { snapshot: Record<string, unknown>; fetchedAt: Date },
    ) {
      const row = rows.find((item) => item.id === id);
      if (row) {
        row.quotaSnapshot = quota.snapshot;
        row.quotaFetchedAt = quota.fetchedAt;
      }
      return row ? [row] : [];
    },
    async list() {
      return rows;
    },
    strategies: async () => new Map(),
    setStrategy: async () => ({}),
  } as unknown as ModelAccountStore;
  const pool = {
    async invoke() {
      return { accounts: [], strategy: "fill_first", createdId: null };
    },
    async readAccountUsage() {
      await Bun.sleep(slowMs);
      return JSON.stringify({
        ok: true,
        provider: "commandcode",
        plan: "goat",
        source: "commandcode_alpha",
        fetchedAt: new Date().toISOString(),
        windows: [{ key: "session", usedPercent: 10 }],
      });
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
    pool,
    store,
    requireUser,
    company: false,
    personalEnabled: () => true,
    quotaWaitMs: 30,
    quotaAccountTimeoutMs: 100,
  });
  return { app, rows };
}

describe("a quota answer does not wait for a slow provider (#559)", () => {
  test("a first read answers quickly with not_read_yet, and the slow account alone is capped", async () => {
    const f = fixture(400);
    const started = performance.now();
    const response = await f.app.request(`/${ID}/quota`, { method: "POST" });
    const elapsed = performance.now() - started;
    const answer = (await response.json()) as {
      refreshed: boolean;
      quota: { windows: unknown[]; unavailableReason: string | null };
    };

    expect(elapsed).toBeLessThan(200);
    expect(response.status).toBe(200);
    expect(answer.refreshed).toBe(false);
    expect(answer.quota.windows).toEqual([]);
    expect(answer.quota.unavailableReason).toBe("not_read_yet");

    // When the account's own cap expires the background read is recorded for that account only.
    await Bun.sleep(250);
    expect(f.rows[0]?.quotaSnapshot).toMatchObject({
      unavailableReason: "read_timeout",
    });
  });
});
