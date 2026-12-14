import { parseSkillUsageDays } from "@openbot/shared/skill-usage";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import { requireAdmin } from "../auth/guards";
import type { PlanQuotaEntry } from "../delivery/commands";
import type { FxStore } from "./fx";
import type { PriceStore } from "./prices";
import type { SkillUsageStore } from "./skill-usage";
import type { UsageStore, UsageSummaryRow } from "./store";

/**
 * What the person and the admin read about model spend, and the two knobs an admin turns.
 *
 * A person sees only their own rows: the query is scoped by `user_id`, never by an id the browser
 * sends. The admin sees the deployment. Neither route returns a prompt, a response or a key.
 */
function monthOf(value: string | undefined, now: number): string {
  if (value && /^\d{4}-\d{2}$/.test(value)) return value;
  return new Date(now).toISOString().slice(0, 7);
}

function total(rows: UsageSummaryRow[]) {
  return rows.reduce(
    (sum, row) => ({
      calls: sum.calls + row.calls,
      inputTokens: sum.inputTokens + row.inputTokens,
      outputTokens: sum.outputTokens + row.outputTokens,
      cacheReadTokens: sum.cacheReadTokens + row.cacheReadTokens,
      cacheWriteTokens: sum.cacheWriteTokens + row.cacheWriteTokens,
      costMicroUsd:
        sum.costMicroUsd +
        (row.source === "hermes_plan" ? 0 : (row.costMicroUsd ?? 0)),
      costBrlMicro:
        sum.costBrlMicro +
        (row.source === "hermes_plan" ? 0 : (row.costBrlMicro ?? 0)),
      unpricedCalls: sum.unpricedCalls + row.unpricedCalls,
    }),
    {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicroUsd: 0,
      costBrlMicro: 0,
      unpricedCalls: 0,
    },
  );
}

function unpricedModels(rows: UsageSummaryRow[]) {
  const models = new Map<
    string,
    { provider: string; model: string; calls: number }
  >();
  for (const row of rows) {
    if (row.source === "hermes_plan" || row.unpricedCalls === 0) continue;
    const key = `${row.provider}\u0000${row.model}`;
    const current = models.get(key);
    models.set(key, {
      provider: row.provider,
      model: row.model,
      calls: (current?.calls ?? 0) + row.unpricedCalls,
    });
  }
  return [...models.values()];
}

function budgetState(
  budget: { enabled: boolean; monthlyLimitMicroUsd: number | null } | null,
  spent: number,
): "ok" | "near" | "reached" | null {
  if (!budget?.enabled || budget.monthlyLimitMicroUsd === null) return null;
  if (spent >= budget.monthlyLimitMicroUsd) return "reached";
  if (spent >= budget.monthlyLimitMicroUsd * 0.8) return "near";
  return "ok";
}

export function createUsageRoutes(deps: {
  usage: UsageStore;
  fx: FxStore;
  skillUsage?: SkillUsageStore;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  now?: () => number;
  planQuota?: (actorId: string) => Promise<PlanQuotaEntry[]>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser);
  const now = deps.now ?? Date.now;

  routes.get("/me", async (context) => {
    const month = monthOf(context.req.query("month"), now());
    const fx = await deps.fx.latest();
    const rows = await deps.usage.summaryForUser(context.var.actor.id, month);
    const agents = [...new Set(rows.map((row) => row.agentId))];
    const spentByAgent = await deps.usage.spentForMonth(agents, month);
    const budgets = await Promise.all(
      agents.map(async (agentId) => {
        const budget = await deps.usage.budget(agentId);
        const spentMicroUsd = spentByAgent.get(agentId) ?? 0;
        return {
          ...budget,
          agentId,
          spentMicroUsd,
          limitStatus: budgetState(budget, spentMicroUsd),
        };
      }),
    );
    // Plan quota of this person's own accounts; empty when none has a quota provider.
    const planQuota = deps.planQuota
      ? await deps.planQuota(context.var.actor.id)
      : [];
    const accounts = (
      await deps.usage.accountsForUser(context.var.actor.id, month)
    ).map((row) => ({
      ...row,
      /*
       * A subscription's quota belongs to the account, and the account row is where the person
       * acts on it. A provider the server did not read has no entry, and the row says so instead
       * of drawing a made-up zero.
       */
      quota: planQuota.find((item) => item.accountId === row.accountId) ?? null,
    }));
    return context.json({
      month,
      months: await deps.usage.monthsForUser(context.var.actor.id),
      fx,
      rows,
      accounts,
      totals: total(rows),
      budgets,
      unpriced: unpricedModels(rows),
      planQuota,
    });
  });

  /*
   * The drill-down: what each agent, each run and each conversation spent this month, and how much
   * of the prompt the provider served from its cache.
   *
   * NO SCREEN YET, deliberately: this is the measurement the token work starts from, and a view
   * built before there are numbers would be shaped by guesses. The shape is stable so a screen can
   * be built on it later.
   */
  routes.get("/breakdown", async (context) => {
    const month = monthOf(context.req.query("month"), now());
    return context.json({
      month,
      ...(await deps.usage.breakdown(context.var.actor.id, month)),
    });
  });

  routes.get("/skills", async (context) => {
    const days = parseSkillUsageDays(context.req.query("days"));
    if (!days) {
      return context.json(
        { error: 'Query parameter "days" must be 7 or 30.' },
        400,
      );
    }
    const agentId = context.req.query("agentId")?.trim() || null;
    if (!deps.skillUsage) {
      return context.json({
        days,
        agentId,
        skills: [],
        totalLoads: 0,
        totalEstimatedTokens: 0,
        estimated: true,
      });
    }
    return context.json(
      await deps.skillUsage.summaryForUser(context.var.actor.id, {
        days,
        agentId,
      }),
    );
  });

  return routes;
}

export function createAdminUsageRoutes(deps: {
  usage: UsageStore;
  prices: PriceStore;
  fx: FxStore;
  skillUsage?: SkillUsageStore;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  now?: () => number;
  planQuota?: () => Promise<PlanQuotaEntry[]>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser);
  routes.use("*", async (context, next) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    await next();
  });
  const now = deps.now ?? Date.now;

  routes.get("/", async (context) => {
    const month = monthOf(context.req.query("month"), now());
    const fx = await deps.fx.latest();
    const rows = await deps.usage.summaryForAdmin(month);
    const configuredBudgets = await deps.usage.budgets();
    const spentByAgent = await deps.usage.spentForMonth(
      configuredBudgets.map((budget) => budget.agentId),
      month,
    );
    const budgets = configuredBudgets.map((budget) => {
      const spentMicroUsd = spentByAgent.get(budget.agentId) ?? 0;
      return {
        ...budget,
        spentMicroUsd,
        limitStatus: budgetState(budget, spentMicroUsd),
      };
    });
    // Plan quota of the company's accounts; empty when none has a quota provider.
    const planQuota = deps.planQuota ? await deps.planQuota() : [];
    const accounts = (await deps.usage.accountsForAdmin(month)).map((row) => ({
      ...row,
      quota: planQuota.find((item) => item.accountId === row.accountId) ?? null,
    }));
    return context.json({
      month,
      months: await deps.usage.monthsForAdmin(),
      fx,
      rows,
      agents: await deps.usage.agentsForUsage?.(),
      accounts,
      totals: total(rows),
      budgets,
      unpriced: unpricedModels(rows),
      planQuota,
    });
  });

  routes.get("/breakdown", async (context) => {
    const month = monthOf(context.req.query("month"), now());
    return context.json({
      month,
      ...(await deps.usage.breakdown(null, month)),
    });
  });

  routes.get("/skills", async (context) => {
    const days = parseSkillUsageDays(context.req.query("days"));
    if (!days) {
      return context.json(
        { error: 'Query parameter "days" must be 7 or 30.' },
        400,
      );
    }
    const agentId = context.req.query("agentId")?.trim() || null;
    if (!deps.skillUsage) {
      return context.json({
        days,
        agentId,
        skills: [],
        totalLoads: 0,
        totalEstimatedTokens: 0,
        estimated: true,
      });
    }
    return context.json(
      await deps.skillUsage.summaryForAdmin({ days, agentId }),
    );
  });

  routes.get("/prices", async (context) =>
    context.json({ prices: await deps.prices.list() }),
  );

  routes.post("/prices/refresh", async (context) => {
    try {
      return context.json({ refreshed: await deps.prices.refresh() });
    } catch {
      return context.json({ error: "price_refresh_failed" }, 503);
    }
  });

  routes.put("/prices", async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      provider?: unknown;
      model?: unknown;
      inputPerMillionUsd?: unknown;
      outputPerMillionUsd?: unknown;
      cacheReadPerMillionUsd?: unknown;
      cacheWritePerMillionUsd?: unknown;
    } | null;
    if (
      !body ||
      typeof body.provider !== "string" ||
      !body.provider.trim() ||
      typeof body.model !== "string" ||
      !body.model.trim() ||
      typeof body.inputPerMillionUsd !== "number" ||
      typeof body.outputPerMillionUsd !== "number" ||
      body.inputPerMillionUsd < 0 ||
      body.outputPerMillionUsd < 0
    )
      return context.json({ error: "provider_model_and_prices_required" }, 400);
    const optional = (value: unknown) =>
      typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.round(value * 1_000_000)
        : null;
    const price = await deps.prices.override({
      provider: body.provider.trim(),
      model: body.model.trim(),
      inputMicroUsdPerMillion: Math.round(body.inputPerMillionUsd * 1_000_000),
      outputMicroUsdPerMillion: Math.round(
        body.outputPerMillionUsd * 1_000_000,
      ),
      cacheReadMicroUsdPerMillion: optional(body.cacheReadPerMillionUsd),
      cacheWriteMicroUsdPerMillion: optional(body.cacheWritePerMillionUsd),
    });
    return context.json({ price });
  });

  routes.put("/budgets/:agentId", async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      enabled?: unknown;
      monthlyLimitUsd?: unknown;
      monthlyLimitBrl?: unknown;
      runLimitUsd?: unknown;
      runLimitEnabled?: unknown;
    } | null;
    if (!body || typeof body.enabled !== "boolean")
      return context.json({ error: "enabled_required" }, 400);
    let micros: number | null = null;
    let limitCurrency: "usd" | "brl" = "usd";
    let limitOriginalMicro: number | null = null;
    let limitFxE4: number | null = null;
    let runLimitMicroUsd: number | null = null;
    let runLimitEnabled = false;
    // A screen that only knows the monthly figure must not switch off the per-run ceiling it never
    // showed: what the request leaves out keeps what the row already has.
    const existing = await deps.usage.budget(context.req.param("agentId"));
    if (existing) {
      runLimitMicroUsd = existing.runLimitMicroUsd;
      runLimitEnabled = existing.runLimitEnabled;
    }
    if (body.runLimitEnabled !== undefined) {
      if (typeof body.runLimitEnabled !== "boolean")
        return context.json({ error: "invalid_run_limit" }, 400);
      runLimitEnabled = body.runLimitEnabled;
    }
    if (body.runLimitUsd !== undefined && body.runLimitUsd !== null) {
      if (
        typeof body.runLimitUsd !== "number" ||
        !Number.isFinite(body.runLimitUsd) ||
        body.runLimitUsd < 0
      )
        return context.json({ error: "invalid_run_limit" }, 400);
      runLimitMicroUsd = Math.round(body.runLimitUsd * 1_000_000);
    }
    if (body.monthlyLimitUsd !== undefined && body.monthlyLimitUsd !== null) {
      if (
        typeof body.monthlyLimitUsd !== "number" ||
        !Number.isFinite(body.monthlyLimitUsd) ||
        body.monthlyLimitUsd < 0
      )
        return context.json({ error: "invalid_limit" }, 400);
      micros = Math.round(body.monthlyLimitUsd * 1_000_000);
      limitOriginalMicro = micros;
    } else if (
      body.monthlyLimitBrl !== undefined &&
      body.monthlyLimitBrl !== null
    ) {
      if (
        typeof body.monthlyLimitBrl !== "number" ||
        !Number.isFinite(body.monthlyLimitBrl) ||
        body.monthlyLimitBrl < 0
      )
        return context.json({ error: "invalid_limit" }, 400);
      const fx = await deps.fx.latest();
      if (!fx) return context.json({ error: "fx_unavailable" }, 422);
      micros = Math.round(
        (body.monthlyLimitBrl / (fx.brlPerUsdE4 / 10_000)) * 1_000_000,
      );
      limitCurrency = "brl";
      limitOriginalMicro = Math.round(body.monthlyLimitBrl * 1_000_000);
      limitFxE4 = fx.brlPerUsdE4;
    }
    try {
      await deps.usage.setBudget(
        context.req.param("agentId"),
        {
          monthlyLimitMicroUsd: micros,
          enabled: body.enabled,
          limitCurrency,
          limitOriginalMicro,
          limitFxE4,
          runLimitMicroUsd,
          runLimitEnabled,
        },
        context.var.actor.email,
      );
    } catch {
      return context.json({ error: "agent_not_found" }, 404);
    }
    return context.json({
      budget: await deps.usage.budget(context.req.param("agentId")),
    });
  });

  routes.put("/fx", async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      brlPerUsd?: unknown;
    } | null;
    if (
      !body ||
      typeof body.brlPerUsd !== "number" ||
      !Number.isFinite(body.brlPerUsd) ||
      body.brlPerUsd <= 0
    )
      return context.json({ error: "invalid_rate" }, 400);
    await deps.fx.set(body.brlPerUsd, "admin");
    return context.json({ fx: await deps.fx.latest() });
  });

  routes.get("/fx", async (context) =>
    context.json({ fx: await deps.fx.latest() }),
  );

  return routes;
}
