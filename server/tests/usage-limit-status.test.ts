import { describe, expect, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type { FxStore } from "../src/usage/fx";
import type { PriceStore } from "../src/usage/prices";
import { createAdminUsageRoutes, createUsageRoutes } from "../src/usage/routes";
import type { UsageStore } from "../src/usage/store";

function appFor(spent: number, enabled = true) {
  const budget = {
    agentId: "a",
    enabled,
    monthlyLimitMicroUsd: 100,
    limitCurrency: "brl",
    limitOriginalMicro: 150000000,
    limitFxE4: 50000,
  };
  const row = {
    agentId: "a",
    agentName: "A",
    userId: "u",
    userName: "User",
    provider: "p",
    model: "m",
    source: "person_key",
    calls: 1,
    inputTokens: 1,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costMicroUsd: null,
    costBrlMicro: null,
    unpricedCalls: 1,
    priced: false,
    fxDay: null,
  };
  const usage = {
    summaryForUser: async () => [row],
    summaryForAdmin: async () => [row],
    budget: async () => budget,
    budgets: async () => [budget],
    agentsForUsage: async () => [
      { agentId: "a", agentName: "A" },
      { agentId: "b", agentName: "B" },
    ],
    spentForMonth: async (ids: string[], month: string) => {
      expect(ids).toEqual(["a"]);
      expect(month).toBe("2026-10");
      return new Map([["a", spent]]);
    },
    monthsForUser: async () => ["2026-10"],
    monthsForAdmin: async () => ["2026-10"],
    // The per-account rows (#195) are not what this file checks; both views read them now.
    accountsForUser: async () => [],
    accountsForAdmin: async () => [],
  } as unknown as UsageStore;
  const fx = { latest: async () => null } as unknown as FxStore;
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", { id: "u", email: "u@example.test", role: "admin" });
    await next();
  };
  const app = new Hono<{ Variables: AppVariables }>();
  app.route("/usage", createUsageRoutes({ usage, fx, requireUser }));
  app.route(
    "/admin",
    createAdminUsageRoutes({
      usage,
      fx,
      prices: {} as PriceStore,
      requireUser,
    }),
  );
  return app;
}

describe("monthly budget status", () => {
  for (const [spent, status] of [
    [79, "ok"],
    [80, "near"],
    [99, "near"],
    [100, "reached"],
    [120, "reached"],
  ] as const) {
    test(`${spent}% is ${status} in both views`, async () => {
      for (const path of ["/usage/me", "/admin"]) {
        const result = await appFor(spent).request(`${path}?month=2026-10`);
        const body = (await result.json()) as {
          budgets: Array<{ limitStatus: string | null }>;
          agents: Array<{ agentId: string; agentName: string }>;
          unpriced: unknown[];
          rows: unknown[];
          months: string[];
        };
        expect(result.status).toBe(200);
        expect(body.budgets[0]).toMatchObject({
          spentMicroUsd: spent,
          limitStatus: status,
          limitCurrency: "brl",
          limitOriginalMicro: 150000000,
        });
        expect(body.unpriced).toEqual([
          { provider: "p", model: "m", calls: 1 },
        ]);
        expect(body.rows[0]).toMatchObject({
          userName: "User",
          unpricedCalls: 1,
        });
        expect(body.months).toEqual(["2026-10"]);
        if (path === "/admin")
          expect(body.agents).toEqual([
            { agentId: "a", agentName: "A" },
            { agentId: "b", agentName: "B" },
          ]);
      }
    });
  }
  test("a disabled limit has no status", async () => {
    const body = (await (
      await appFor(100, false).request("/admin?month=2026-10")
    ).json()) as {
      budgets: Array<{ limitStatus: string | null }>;
      unpriced: unknown[];
      rows: unknown[];
      months: string[];
    };
    expect(body.budgets[0].limitStatus).toBeNull();
  });
});

describe("saving a budget", () => {
  const saved: unknown[] = [];
  const existing = {
    agentId: "a",
    enabled: true,
    monthlyLimitMicroUsd: 1_000_000,
    limitCurrency: "usd",
    limitOriginalMicro: 1_000_000,
    limitFxE4: null,
    runLimitMicroUsd: 5_000_000,
    runLimitEnabled: true,
  };
  const usage = {
    budget: async () => existing,
    setBudget: async (...args: unknown[]) => {
      saved.push(args);
    },
  } as unknown as UsageStore;
  const fx = { latest: async () => null } as unknown as FxStore;
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", { id: "u", email: "u@example.test", role: "admin" });
    await next();
  };
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/admin",
    createAdminUsageRoutes({
      usage,
      fx,
      prices: {} as PriceStore,
      requireUser,
    }),
  );

  test("a screen that only knows the month keeps the per-run ceiling", async () => {
    saved.length = 0;
    const response = await app.request("/admin/budgets/a", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, monthlyLimitUsd: 10 }),
    });
    expect(response.status).toBe(200);
    expect(saved[0]).toEqual([
      "a",
      expect.objectContaining({
        monthlyLimitMicroUsd: 10_000_000,
        runLimitMicroUsd: 5_000_000,
        runLimitEnabled: true,
      }),
      "u@example.test",
    ]);
  });

  test("the per-run ceiling is saved when the request names it", async () => {
    saved.length = 0;
    const response = await app.request("/admin/budgets/a", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        enabled: true,
        monthlyLimitUsd: 10,
        runLimitUsd: 2.5,
        runLimitEnabled: true,
      }),
    });
    expect(response.status).toBe(200);
    expect(saved[0]).toEqual([
      "a",
      expect.objectContaining({
        runLimitMicroUsd: 2_500_000,
        runLimitEnabled: true,
      }),
      "u@example.test",
    ]);
  });

  test("a sub-cent ceiling keeps its exact micros", async () => {
    saved.length = 0;
    const response = await app.request("/admin/budgets/a", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        enabled: true,
        monthlyLimitUsd: 0.003,
        runLimitUsd: 0.003,
        runLimitEnabled: true,
      }),
    });
    expect(response.status).toBe(200);
    expect(saved[0]).toEqual([
      "a",
      expect.objectContaining({
        monthlyLimitMicroUsd: 3_000,
        runLimitMicroUsd: 3_000,
      }),
      "u@example.test",
    ]);
  });

  test("a negative per-run ceiling is refused", async () => {
    saved.length = 0;
    const response = await app.request("/admin/budgets/a", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        enabled: true,
        monthlyLimitUsd: 10,
        runLimitUsd: -1,
      }),
    });
    expect(response.status).toBe(400);
    expect(saved).toEqual([]);
  });
});
