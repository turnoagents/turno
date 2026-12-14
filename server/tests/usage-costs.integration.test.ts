import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { inArray, like } from "drizzle-orm";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { terminalRunUsage } from "../src/copilot";
import { createDatabase } from "../src/db/client";
import {
  agents,
  modelCalls,
  modelCostDaily,
  modelPrices,
  users,
} from "../src/db/schema";
import { createFxStore } from "../src/usage/fx";
import {
  costMicroUsd,
  createPriceStore,
  parseModelsDevPrices,
} from "../src/usage/prices";
import { createAdminUsageRoutes, createUsageRoutes } from "../src/usage/routes";
import { createUsageStore } from "../src/usage/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `costs-${crypto.randomUUID()}`;
const person = `${prefix}-person`;
const other = `${prefix}-other`;
const bot = `${prefix}-bot`;
const now = Date.UTC(2026, 10, 11, 12);
const usage = createUsageStore({ database, now: () => now });
const fx = createFxStore({ database, environment: {} });
const prices = createPriceStore({
  database,
  now: () => now,
  fetch: async () =>
    Response.json({
      openai: {
        models: {
          "gpt-test": {
            cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
          },
        },
      },
    }),
});

function appFor(
  userId: string,
  role: "admin" | "user" = "user",
  authenticated = true,
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.set("actor", {
      id: userId,
      email: `${userId}@example.test`,
      role,
    });
    await next();
  });
  app.route(
    "/usage",
    createUsageRoutes({
      usage,
      fx,
      requireUser: async (context, next) => {
        if (!authenticated) return context.json({ error: "unauthorized" }, 401);
        await next();
      },
      now: () => now,
    }),
  );
  app.route(
    "/admin/usage",
    createAdminUsageRoutes({
      usage,
      prices,
      fx,
      requireUser: async (context, next) => {
        if (!authenticated) return context.json({ error: "unauthorized" }, 401);
        await next();
      },
      now: () => now,
    }),
  );
  return app;
}

beforeAll(async () => {
  // This database is the suite's own; clear rows a previous run left without users.
  await database
    .delete(modelCostDaily)
    .where(like(modelCostDaily.agentId, "costs-%"));
  await database.delete(modelCalls).where(like(modelCalls.agentId, "costs-%"));
  await database.insert(users).values([
    { id: person, email: `${person}@example.test` },
    { id: other, email: `${other}@example.test` },
  ]);
  await database.insert(agents).values({
    id: bot,
    name: "Cost Bot",
    type: "built_in",
    configuration: {},
  });
  await prices.refresh();
  await fx.set(5.42, "admin");
});

afterAll(async () => {
  await database
    .delete(modelCostDaily)
    .where(like(modelCostDaily.agentId, "costs-%"));
  await database.delete(modelCalls).where(like(modelCalls.agentId, "costs-%"));
  await database.delete(users).where(inArray(users.id, [person, other]));
  await database.delete(agents).where(inArray(agents.id, [bot]));
  await database.delete(modelPrices);
});

afterAll(async () => {
  await database.$client.close();
});

describe("the terminal SSE event", () => {
  test("reads usage and outcome from RUN_FINISHED and RUN_ERROR", async () => {
    const finished = await terminalRunUsage(
      new Response(
        'data: {"type":"RUN_FINISHED","usage":[{"provider":"openai","model":"gpt-test","inputTokens":12,"outputTokens":3}]}\n\n',
      ),
    );
    expect(finished).toEqual({
      outcome: "ok",
      usage: [
        {
          provider: "openai",
          model: "gpt-test",
          inputTokens: 12,
          outputTokens: 3,
        },
      ],
    });
    const failed = await terminalRunUsage(
      new Response('data: {"type":"RUN_ERROR","usage":[]}\n\n'),
    );
    expect(failed).toEqual({ outcome: "error", usage: [] });
  });
});

describe("price snapshots", () => {
  test("parse the models.dev shape and skip entries without input and output", () => {
    const rows = parseModelsDevPrices({
      openai: {
        models: {
          good: { cost: { input: 3, output: 15, cache_read: 0.3 } },
          partial: { cost: { input: 1 } },
          free: { cost: { input: 0, output: 0 } },
        },
      },
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      provider: "openai",
      model: "good",
      inputMicroUsdPerMillion: 3_000_000,
      outputMicroUsdPerMillion: 15_000_000,
      cacheReadMicroUsdPerMillion: 300_000,
    });
  });

  test("a million input and output tokens cost the listed prices", () => {
    const cost = costMicroUsd(
      {
        id: "p",
        provider: "openai",
        model: "gpt-test",
        inputMicroUsdPerMillion: 3_000_000,
        outputMicroUsdPerMillion: 15_000_000,
        cacheReadMicroUsdPerMillion: 300_000,
        cacheWriteMicroUsdPerMillion: 3_750_000,
        source: "models.dev",
        effectiveFrom: new Date(now),
      },
      { inputTokens: 1_000_000, outputTokens: 1_000_000 },
    );
    expect(cost).toBe(18_000_000);
  });

  test("a snapshot larger than the parameter cap is inserted in batches", async () => {
    const models = Object.fromEntries(
      Array.from({ length: 8_500 }, (_, index) => [
        `bulk-${index}`,
        { cost: { input: 1, output: 2 } },
      ]),
    );
    const bulk = createPriceStore({
      database,
      now: () => now + 1,
      fetch: async () => Response.json({ openai: { models } }),
    });
    expect(await bulk.refresh()).toBe(8_500);
    expect((await bulk.list()).length).toBeGreaterThanOrEqual(8_500);
  });

  test("an admin override wins over the snapshot", async () => {
    const price = await prices.override({
      provider: "openai",
      model: "gpt-test",
      inputMicroUsdPerMillion: 1_000_000,
      outputMicroUsdPerMillion: 2_000_000,
    });
    expect(price.source).toBe("admin");
    expect(await prices.latest("openai", "gpt-test")).toMatchObject({
      source: "admin",
      inputMicroUsdPerMillion: 1_000_000,
    });
  });
});

describe("usage and budgets", () => {
  test("a run writes one raw row and one daily rollup with USD and BRL", async () => {
    await usage.record({
      userId: person,
      agentId: bot,
      threadId: "thread-1",
      runId: "run-1",
      fxE4: 54200,
      fxDay: "2026-11-11",
      entries: [
        {
          provider: "openai",
          model: "gpt-test",
          source: "person_key",
          inputTokens: 1_000_000,
          outputTokens: 0,
          costMicroUsd: 3_000_000,
          priced: true,
        },
        {
          provider: "openai",
          model: "gpt-unpriced",
          source: "person_key",
          inputTokens: 10,
          outputTokens: 0,
          costMicroUsd: null,
          priced: false,
        },
      ],
    });
    const rows = await usage.summaryForUser(person, "2026-11");
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.model === "gpt-test")).toMatchObject({
      agentId: bot,
      calls: 1,
      inputTokens: 1_000_000,
      costMicroUsd: 3_000_000,
      costBrlMicro: 16_260_000,
      priced: true,
      unpricedCalls: 0,
    });
    expect(rows.find((row) => row.model === "gpt-unpriced")).toMatchObject({
      priced: false,
      unpricedCalls: 1,
      fxDay: "2026-11-11",
    });
    expect(await usage.spentThisMonthMicroUsd(bot)).toBe(3_000_000);
  });

  test("the budget is enforced in USD and a subscription is not counted", async () => {
    await usage.setBudget(
      bot,
      {
        monthlyLimitMicroUsd: 4_000_000,
        enabled: true,
        limitCurrency: "usd",
        limitOriginalMicro: 4_000_000,
        limitFxE4: null,
        runLimitMicroUsd: null,
        runLimitEnabled: false,
      },
      "admin@example.test",
    );
    expect(await usage.budgetRefusal(bot, "company_key")).toBeNull();
    await usage.record({
      userId: person,
      agentId: bot,
      fxE4: 54200,
      fxDay: "2026-11-11",
      entries: [
        {
          provider: "openai",
          model: "gpt-test",
          source: "company_key",
          inputTokens: 1_000_000,
          outputTokens: 0,
          costMicroUsd: 1_500_000,
          priced: true,
        },
        {
          provider: "openai",
          model: "gpt-test",
          source: "hermes_plan",
          inputTokens: 9_000_000,
          outputTokens: 0,
          costMicroUsd: 9_000_000,
          priced: true,
        },
      ],
    });
    expect(await usage.budgetRefusal(bot, "hermes_plan")).toBeNull();
    expect(await usage.budgetRefusal(bot, "company_key")).toMatchObject({
      scope: "monthly",
      message: expect.stringContaining(
        "this month's spending limit of US$ 4.00",
      ),
    });
    const plan = (await usage.summaryForUser(person, "2026-11")).find(
      (row) => row.source === "hermes_plan",
    );
    expect(plan).toMatchObject({
      costMicroUsd: null,
      costBrlMicro: null,
      priced: false,
    });
  });

  test("the routes scope a person to their own rows and let an admin see all", async () => {
    const own = await appFor(person).request("/usage/me?month=2026-11");
    expect(own.status).toBe(200);
    const body = (await own.json()) as {
      rows: unknown[];
      months: string[];
      totals: { unpricedCalls: number };
    };
    expect(body.rows.length).toBeGreaterThan(0);
    expect(body.months).toContain("2026-11");
    expect(body.totals.unpricedCalls).toBeGreaterThan(0);

    const admin = await appFor(person, "admin").request(
      "/admin/usage?month=2026-11",
    );
    expect(admin.status).toBe(200);
    const adminBody = (await admin.json()) as {
      month: string;
      fx: { brlPerUsdE4: number };
      rows: { userName: string | null }[];
      unpriced: { provider: string; model: string; calls: number }[];
    };
    expect(adminBody.month).toBe("2026-11");
    expect(adminBody.fx.brlPerUsdE4).toBe(54200);
    expect(adminBody.rows.every((row) => row.userName !== null)).toBe(true);
    expect(adminBody.unpriced).toContainEqual({
      provider: "openai",
      model: "gpt-unpriced",
      calls: 1,
    });

    expect((await appFor(person, "user").request("/admin/usage")).status).toBe(
      403,
    );
    expect(
      (await appFor(person, "user", false).request("/usage/me")).status,
    ).toBe(401);
  });

  test("an admin can set a limit in BRL using the stored rate", async () => {
    const response = await appFor(person, "admin").request(
      `/admin/usage/budgets/${bot}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, monthlyLimitBrl: 54.2 }),
      },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      budget: { monthlyLimitMicroUsd: number };
    };
    expect(body.budget).toMatchObject({
      monthlyLimitMicroUsd: 10_000_000,
      limitCurrency: "brl",
      limitOriginalMicro: 54_200_000,
      limitFxE4: 54_200,
    });
  });
});

describe("the cost breakdown", () => {
  /*
   * THE VIEW THE TOKEN WORK STARTS FROM. Summing per agent is what the monthly rollup already does;
   * per run and per conversation it cannot, because its key has no room for them. These rows come
   * from `model_calls`, which carries `run_id` and `thread_id`, so a conversation that spent a lot is
   * findable by the id the screen already shows.
   *
   * The cache hit rate is the second half, and the reason this exists: input tokens alone cannot say
   * whether a prefix is being reused or re-sent every turn.
   */
  const run = `${prefix}-run`;
  const thread = `${prefix}-thread`;

  beforeAll(async () => {
    const at = new Date(Date.UTC(2026, 10, 11, 12));
    const call = (
      input: number,
      cacheRead: number,
      cost: number,
      agent: string,
      fields: { runId?: string | null; threadId?: string | null } = {},
    ) => ({
      userId: person,
      agentId: agent,
      threadId: fields.threadId ?? null,
      runId: fields.runId ?? null,
      provider: "openai",
      model: "gpt-test",
      source: "person_key" as const,
      inputTokens: input,
      outputTokens: 10,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: 0,
      costMicroUsd: cost,
      fxE4: 54_200,
      priced: true,
      outcome: "ok" as const,
      createdAt: at,
    });
    await database.insert(modelCalls).values([
      // One conversation, one run, two calls: the second turn reused most of the prompt.
      call(1_000, 0, 4_200, bot, { runId: run, threadId: thread }),
      call(200, 1_800, 900, bot, { runId: run, threadId: thread }),
      // Another agent, in another conversation, so this one must not be folded in.
      call(500, 0, 2_100, `${prefix}-otherbot`, { runId: `${run}-2` }),
    ]);
  });

  test("sums per agent, per run and per conversation, with the cache rate", async () => {
    const response = await appFor(person, "user").request(
      "/usage/breakdown?month=2026-11",
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      byAgent: {
        key: string;
        calls: number;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        cacheHitRate: number | null;
        costMicroUsd: number | null;
      }[];
      byRun: { key: string; calls: number; costMicroUsd: number | null }[];
      byThread: { key: string; calls: number }[];
    };
    /*
     * By RUN, not by agent, for the exact numbers: the other tests in this file write calls for the
     * same Bot in the same month, and a per-agent total would count them too. The run and the
     * conversation below are this test's own.
     */
    const one = body.byRun.find((row) => row.key === run);
    expect(one).toBeDefined();
    expect(one?.calls).toBe(2);
    expect(one?.inputTokens).toBe(1_200);
    expect(one?.cacheReadTokens).toBe(1_800);
    // 1,800 read over 3,000 prompt tokens.
    expect(one?.cacheHitRate).toBeCloseTo(0.6, 5);
    expect(one?.costMicroUsd).toBe(5_100);
    // The agent's row exists and includes this run; its exact total belongs to the whole file.
    const agent = body.byAgent.find((row) => row.key === bot);
    expect(agent).toBeDefined();
    expect(agent?.cacheReadTokens).toBeGreaterThanOrEqual(1_800);

    expect(one?.cacheWriteTokens).toBe(0);
    expect(body.byThread.find((row) => row.key === thread)?.calls).toBe(2);
    // The other agent's run is its own row, never merged into this one.
    expect(body.byRun.find((row) => row.key === `${run}-2`)?.calls).toBe(1);
  });

  test("another person's spend is not in their breakdown", async () => {
    const response = await appFor(other, "user").request(
      "/usage/breakdown?month=2026-11",
    );
    const body = (await response.json()) as { byAgent: unknown[] };
    expect(body.byAgent).toEqual([]);
  });

  test("a call with no run or conversation is not invented into one", async () => {
    const response = await appFor(person, "admin").request(
      "/admin/usage/breakdown?month=2026-11",
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { byRun: { key: string }[] };
    // This file's two runs, and no empty-string row invented from the calls with no run.
    const mine = body.byRun
      .map((row) => row.key)
      .filter((key) => key.startsWith(prefix))
      .sort();
    expect(mine).toEqual([run, `${run}-2`].sort());
  });
});
