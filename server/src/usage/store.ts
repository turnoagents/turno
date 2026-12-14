import { and, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  agentBudgets,
  agents,
  knowledgeBases,
  modelAccounts,
  modelCalls,
  modelCostDaily,
  users,
} from "../db/schema";
import { vendorOf } from "../model-accounts/vendors";
import { usdText } from "./run-budget";
import type { BudgetRefusal } from "./run-refusal";

/** One model usage entry the harness reported for a run, per provider and model. */
export type UsageEntry = {
  provider: string;
  model: string;
  source: "person_key" | "company_key" | "hermes_plan" | "unknown";
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  reasoningTokens?: number | null;
  costMicroUsd?: number | null;
  priceId?: string | null;
  priced?: boolean;
  outcome?: "ok" | "refused" | "error";
  /** The pooled account that answered, and its label at the time (never a key). */
  accountId?: string | null;
  accountLabel?: string | null;
};

export type UsageRecordInput = {
  userId: string | null;
  agentId: string;
  threadId?: string | null;
  runId?: string | null;
  /** The root run whose ceiling this usage pays from; absent means `runId` itself. */
  budgetRunId?: string | null;
  fxE4: number | null;
  fxDay: string | null;
  entries: UsageEntry[];
};

export type UsageSummaryRow = {
  agentId: string;
  agentName: string | null;
  userId: string | null;
  provider: string;
  model: string;
  source: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Null for a subscription: it has no dollar price and must not be summed. */
  costMicroUsd: number | null;
  costBrlMicro: number | null;
  priced: boolean;
  /** How many of `calls` had a price; the rest are the "unknown price" part. */
  pricedCalls: number;
  unpricedCalls: number;
  userName: string | null;
  fxDay: string | null;
};

/**
 * What one agent, one run or one conversation spent, as the cost panel's drill-down reads it.
 *
 * THE CACHE HIT RATE IS THE POINT of this shape. Input tokens alone cannot tell a prefix that is
 * being reused from one that is being re-sent every turn, and the two cost very differently; the
 * rate is `cacheRead / (cacheRead + inputTokens)`, with the input count being the tokens the provider
 * did NOT serve from its cache. `null` when the provider reported no cache at all, which is not the
 * same fact as a zero rate and must not be shown as one.
 */
/**
 * One account's usage in the month, as "Meu uso" reads it: which account paid, the provider, the
 * calls and tokens, and a plan or a price. `accountId` is `model_accounts.id`; null means the call
 * had no account row (the installation's key, or an account removed since the call).
 */
export type UsageAccountRow = {
  /** `model_accounts.id`, or null for a call with no account. */
  accountId: string | null;
  /** The account's own name, or the label the proxy kept; null when neither exists. */
  label: string | null;
  provider: string;
  /** The vendor whose mark the screen draws, e.g. `openai` for `openai-codex`. */
  vendor: string;
  kind: "api_key" | "subscription" | "unknown";
  owner: "person" | "company";
  source: "person_key" | "company_key" | "hermes_plan" | "unknown";
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Null for a subscription: it has no dollar price and must not be summed. */
  costMicroUsd: number | null;
  costBrlMicro: number | null;
  priced: boolean;
  pricedCalls: number;
  unpricedCalls: number;
  /** A subscription is "included in the plan", never "unknown price". */
  plan: boolean;
};

export type UsageBreakdownRow = {
  /** What the row is: the agent's id, the run's id or the conversation's thread id. */
  key: string;
  /** The agent's name, for the by-agent view; null in the other two. */
  label: string | null;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Read tokens over all prompt tokens, 0..1, or null when nothing said what the cache did. */
  cacheHitRate: number | null;
  costMicroUsd: number | null;
  costBrlMicro: number | null;
  pricedCalls: number;
  unpricedCalls: number;
};

const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const monthStart = (date: Date) => `${dayOf(date).slice(0, 7)}-01`;

export function createUsageStore(options: {
  database: Database;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;

  return {
    /**
     * Write the run's usage: one raw row per model entry, and one upsert into the day's rollup.
     *
     * Never throws at the caller: a failed accounting write must not fail the answer a person is
     * already reading. The error is logged by the caller.
     */
    async record(input: UsageRecordInput): Promise<void> {
      const created = new Date(now());
      const day = dayOf(created);
      const fxE4 = input.fxE4;
      await options.database.transaction(async (tx) => {
        for (const entry of input.entries) {
          const cost = entry.costMicroUsd ?? null;
          const priced = entry.priced === true && cost !== null;
          const brl =
            priced && fxE4 !== null ? Math.round((cost * fxE4) / 10_000) : 0;
          await tx.insert(modelCalls).values({
            userId: input.userId,
            agentId: input.agentId,
            threadId: input.threadId ?? null,
            runId: input.budgetRunId ?? input.runId ?? null,
            provider: entry.provider,
            model: entry.model,
            source: entry.source,
            inputTokens: entry.inputTokens ?? null,
            outputTokens: entry.outputTokens ?? null,
            cacheReadTokens: entry.cacheReadTokens ?? null,
            cacheWriteTokens: entry.cacheWriteTokens ?? null,
            reasoningTokens: entry.reasoningTokens ?? null,
            costMicroUsd: cost,
            priceId: entry.priceId ?? null,
            fxE4,
            fxDay: input.fxDay,
            priced,
            outcome: entry.outcome ?? "ok",
            accountId: entry.accountId ?? null,
            accountLabel: entry.accountLabel ?? null,
            createdAt: created,
          });
          await tx
            .insert(modelCostDaily)
            .values({
              day,
              userId: input.userId ?? "",
              agentId: input.agentId,
              provider: entry.provider,
              model: entry.model,
              source: entry.source,
              calls: 1,
              inputTokens: entry.inputTokens ?? 0,
              outputTokens: entry.outputTokens ?? 0,
              cacheReadTokens: entry.cacheReadTokens ?? 0,
              cacheWriteTokens: entry.cacheWriteTokens ?? 0,
              costMicroUsd: priced ? (cost ?? 0) : 0,
              costBrlMicro: brl,
              fxDay: input.fxDay,
            })
            .onConflictDoUpdate({
              target: [
                modelCostDaily.day,
                modelCostDaily.userId,
                modelCostDaily.agentId,
                modelCostDaily.provider,
                modelCostDaily.model,
                modelCostDaily.source,
              ],
              set: {
                calls: sql`${modelCostDaily.calls} + 1`,
                inputTokens: sql`${modelCostDaily.inputTokens} + ${entry.inputTokens ?? 0}`,
                outputTokens: sql`${modelCostDaily.outputTokens} + ${entry.outputTokens ?? 0}`,
                cacheReadTokens: sql`${modelCostDaily.cacheReadTokens} + ${entry.cacheReadTokens ?? 0}`,
                cacheWriteTokens: sql`${modelCostDaily.cacheWriteTokens} + ${entry.cacheWriteTokens ?? 0}`,
                costMicroUsd: sql`${modelCostDaily.costMicroUsd} + ${priced ? (cost ?? 0) : 0}`,
                costBrlMicro: sql`${modelCostDaily.costBrlMicro} + ${brl}`,
                fxDay: sql`coalesce(${modelCostDaily.fxDay}, ${input.fxDay ?? null})`,
              },
            });
        }
      });
    },

    async spentThisMonthMicroUsd(agentId: string): Promise<number> {
      const since = monthStart(new Date(now()));
      const [row] = await options.database
        .select({
          total: sql<number>`coalesce(sum(${modelCostDaily.costMicroUsd}), 0)::bigint`,
        })
        .from(modelCostDaily)
        .where(
          and(
            eq(modelCostDaily.agentId, agentId),
            gte(modelCostDaily.day, since),
            // A subscription has no dollar cost; it must not consume a dollar budget either.
            sql`${modelCostDaily.source} <> 'hermes_plan'`,
          ),
        );
      return Number(row?.total ?? 0);
    },

    /**
     * What one run of one Bot has spent so far, from the raw call rows.
     *
     * A run id is minted by the client or the headless runner and is the accounting boundary the
     * browser, the runtime and the usage view already share. Only priced calls count: a plan call
     * has no dollars to add, and an unpriced one is unknown rather than zero.
     */
    async spentForRun(agentId: string, runId: string): Promise<number> {
      const [row] = await options.database
        .select({
          total: sql<number>`coalesce(sum(${modelCalls.costMicroUsd}), 0)::bigint`,
        })
        .from(modelCalls)
        .where(
          and(
            eq(modelCalls.agentId, agentId),
            eq(modelCalls.runId, runId),
            sql`${modelCalls.source} <> 'hermes_plan'`,
          ),
        );
      return Number(row?.total ?? 0);
    },

    /** Total tokens and USD cost recorded for one run (#704 goal continuation budget). */
    async usageForRun(
      agentId: string,
      runId: string,
    ): Promise<{ tokensUsed: number; costUsd: number }> {
      const [row] = await options.database
        .select({
          tokens: sql<number>`coalesce(sum(coalesce(${modelCalls.inputTokens}, 0) + coalesce(${modelCalls.outputTokens}, 0)), 0)::bigint`,
          costMicroUsd: sql<number>`coalesce(sum(case when ${modelCalls.source} <> 'hermes_plan' then coalesce(${modelCalls.costMicroUsd}, 0) else 0 end), 0)::bigint`,
        })
        .from(modelCalls)
        .where(
          and(eq(modelCalls.agentId, agentId), eq(modelCalls.runId, runId)),
        );
      return {
        tokensUsed: Number(row?.tokens ?? 0),
        costUsd: Number(
          (Number(row?.costMicroUsd ?? 0) / 1_000_000).toFixed(6),
        ),
      };
    },

    async spentForMonth(
      agentIds: string[],
      month: string,
    ): Promise<Map<string, number>> {
      if (agentIds.length === 0) return new Map();
      const rows = await options.database
        .select({
          agentId: modelCostDaily.agentId,
          total: sql<number>`coalesce(sum(${modelCostDaily.costMicroUsd}), 0)::bigint`,
        })
        .from(modelCostDaily)
        .where(
          and(
            inArray(modelCostDaily.agentId, agentIds),
            gte(modelCostDaily.day, `${month}-01`),
            sql`${modelCostDaily.day} < ${nextMonth(month)}`,
            sql`${modelCostDaily.source} <> 'hermes_plan'`,
          ),
        )
        .groupBy(modelCostDaily.agentId);
      return new Map(rows.map((row) => [row.agentId, Number(row.total)]));
    },

    /** Every Bot in the workspace, so an admin can set a ceiling before the first call. */
    async agentsForUsage(): Promise<
      Array<{ agentId: string; agentName: string }>
    > {
      const rows = await options.database
        .select({ agentId: agents.id, agentName: agents.name })
        .from(agents)
        .orderBy(agents.name);
      return rows;
    },

    async budget(agentId: string) {
      const [row] = await options.database
        .select()
        .from(agentBudgets)
        .where(eq(agentBudgets.agentId, agentId))
        .limit(1);
      return row ?? null;
    },

    async setBudget(
      agentId: string,
      input: {
        monthlyLimitMicroUsd: number | null;
        enabled: boolean;
        limitCurrency: "usd" | "brl";
        limitOriginalMicro: number | null;
        limitFxE4: number | null;
        runLimitMicroUsd: number | null;
        runLimitEnabled: boolean;
      },
      by: string,
    ): Promise<void> {
      await options.database
        .insert(agentBudgets)
        .values({
          agentId,
          monthlyLimitMicroUsd: input.monthlyLimitMicroUsd,
          limitCurrency: input.limitCurrency,
          limitOriginalMicro: input.limitOriginalMicro,
          limitFxE4: input.limitFxE4,
          enabled: input.enabled,
          runLimitMicroUsd: input.runLimitMicroUsd,
          runLimitEnabled: input.runLimitEnabled,
          updatedBy: by,
          updatedAt: new Date(now()),
        })
        .onConflictDoUpdate({
          target: agentBudgets.agentId,
          set: {
            monthlyLimitMicroUsd: input.monthlyLimitMicroUsd,
            limitCurrency: input.limitCurrency,
            limitOriginalMicro: input.limitOriginalMicro,
            limitFxE4: input.limitFxE4,
            enabled: input.enabled,
            runLimitMicroUsd: input.runLimitMicroUsd,
            runLimitEnabled: input.runLimitEnabled,
            updatedBy: by,
            updatedAt: new Date(now()),
          },
        });
    },

    /**
     * The refusal a run takes for spend, or null. Read before the model call, so the person is not
     * charged for a step the budget does not allow. A subscription is never refused here.
     *
     * The monthly ceiling applies to the agent; the per-run ceiling applies to the run named by
     * `runId`, which a new run does not have yet and therefore starts at zero. Both are checked in
     * one call so a path cannot remember one and forget the other.
     */
    async budgetRefusal(
      agentId: string,
      modelSource: "person_key" | "company_key" | "hermes_plan" | "unknown",
      runId?: string | null,
    ): Promise<BudgetRefusal | null> {
      if (modelSource === "hermes_plan") return null;
      const budget = await this.budget(agentId);

      if (budget?.enabled && budget.monthlyLimitMicroUsd !== null) {
        const spent = await this.spentThisMonthMicroUsd(agentId);
        if (spent >= budget.monthlyLimitMicroUsd) {
          const usd = usdText(budget.monthlyLimitMicroUsd);
          return {
            scope: "monthly",
            spendingCode: "spending_limit_month",
            message: `This task stopped because it reached this month's spending limit of ${usd}. Ask an admin to raise the limit, or try again with a smaller request.`,
            messagePt: `Esta tarefa parou porque chegou ao limite de gasto do mês de ${usd}. Peça a um administrador para aumentar o limite, ou tente de novo com um pedido menor.`,
            limitMicroUsd: budget.monthlyLimitMicroUsd,
            spentMicroUsd: spent,
          };
        }
      }

      if (
        runId &&
        budget?.runLimitEnabled &&
        budget.runLimitMicroUsd !== null
      ) {
        const spent = await this.spentForRun(agentId, runId);
        if (spent >= budget.runLimitMicroUsd) {
          const usd = usdText(budget.runLimitMicroUsd);
          return {
            scope: "run",
            spendingCode: "spending_limit_run",
            message: `This task stopped because it reached its spending limit of ${usd}. Ask an admin to raise the limit, or try again with a smaller request.`,
            messagePt: `Esta tarefa parou porque chegou ao limite de gasto de ${usd}. Peça a um administrador para aumentar o limite, ou tente de novo com um pedido menor.`,
            limitMicroUsd: budget.runLimitMicroUsd,
            spentMicroUsd: spent,
          };
        }
      }

      return null;
    },

    async summaryForUser(
      userId: string,
      month: string,
    ): Promise<UsageSummaryRow[]> {
      return summarize(
        options.database,
        and(
          eq(modelCostDaily.userId, userId),
          gte(modelCostDaily.day, `${month}-01`),
          sql`${modelCostDaily.day} < ${nextMonth(month)}`,
        ),
      );
    },

    async summaryForAdmin(month: string): Promise<UsageSummaryRow[]> {
      return summarize(
        options.database,
        and(
          gte(modelCostDaily.day, `${month}-01`),
          sql`${modelCostDaily.day} < ${nextMonth(month)}`,
        ),
      );
    },

    /**
     * The month's calls grouped by the account that answered, for "Meu uso".
     *
     * The person sees the calls they made, on their own accounts and on the company's; a call on
     * another person's personal account is not theirs to see, even if a stale row named it. A plan
     * account's calls have no dollar price: they are "included in the plan", never "unknown price".
     */
    async accountsForUser(
      userId: string,
      month: string,
    ): Promise<UsageAccountRow[]> {
      return accountUsage(options.database, month, {
        kind: "person",
        userId,
      });
    },

    /**
     * The same grouping for the admin, restricted to the company's accounts. A person's personal
     * account never appears here; the installation's own key does, because the company pays it.
     */
    async accountsForAdmin(month: string): Promise<UsageAccountRow[]> {
      return accountUsage(options.database, month, { kind: "admin" });
    },

    /** The months that have usage, newest first, so the picker never offers an empty one. */
    async monthsForUser(userId: string): Promise<string[]> {
      const rows = await options.database
        .selectDistinct({
          month: sql<string>`substr(${modelCostDaily.day}, 1, 7)`,
        })
        .from(modelCostDaily)
        .where(eq(modelCostDaily.userId, userId))
        .orderBy(sql`substr(${modelCostDaily.day}, 1, 7) desc`);
      return rows.map((row) => row.month);
    },

    async monthsForAdmin(): Promise<string[]> {
      const rows = await options.database
        .selectDistinct({
          month: sql<string>`substr(${modelCostDaily.day}, 1, 7)`,
        })
        .from(modelCostDaily)
        .orderBy(sql`substr(${modelCostDaily.day}, 1, 7) desc`);
      return rows.map((row) => row.month);
    },

    /**
     * The month's spend split three ways — by agent, by run, by conversation — from the raw call
     * rows rather than the daily rollup.
     *
     * WHY THE RAW ROWS. The rollup is keyed by day, person, agent, provider, model and source: it
     * cannot answer "what did THIS run cost" or "what did this conversation cost", and adding those
     * to its key would multiply every row by the number of conversations in a month. The call rows
     * already carry `run_id` and `thread_id`, so this is a grouping rather than a new ledger.
     *
     * A row is skipped when it has nothing to say: no tokens, no cost. That keeps the plan quota and
     * the refused calls out of a view about spend.
     */
    async breakdown(
      userId: string | null,
      month: string,
    ): Promise<{
      byAgent: UsageBreakdownRow[];
      byRun: UsageBreakdownRow[];
      byThread: UsageBreakdownRow[];
    }> {
      const from = new Date(`${month}-01T00:00:00.000Z`);
      const until = new Date(`${nextMonth(month)}T00:00:00.000Z`);
      const rows = await options.database
        .select({
          agentId: modelCalls.agentId,
          agentName: agents.name,
          runId: modelCalls.runId,
          threadId: modelCalls.threadId,
          provider: modelCalls.provider,
          model: modelCalls.model,
          source: modelCalls.source,
          inputTokens: modelCalls.inputTokens,
          outputTokens: modelCalls.outputTokens,
          cacheReadTokens: modelCalls.cacheReadTokens,
          cacheWriteTokens: modelCalls.cacheWriteTokens,
          costMicroUsd: modelCalls.costMicroUsd,
          fxE4: modelCalls.fxE4,
          priced: modelCalls.priced,
        })
        .from(modelCalls)
        .leftJoin(agents, eq(agents.id, modelCalls.agentId))
        .where(
          and(
            userId === null ? undefined : eq(modelCalls.userId, userId),
            gte(modelCalls.createdAt, from),
            sql`${modelCalls.createdAt} < ${until}`,
          ),
        );
      const group = (
        keyOf: (row: (typeof rows)[number]) => string | null,
        labelOf: (row: (typeof rows)[number]) => string | null = () => null,
      ): UsageBreakdownRow[] => {
        const by = new Map<string, UsageBreakdownRow>();
        for (const row of rows) {
          const key = keyOf(row);
          if (!key) continue;
          const current =
            by.get(key) ??
            ({
              key,
              label: labelOf(row),
              calls: 0,
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              cacheHitRate: null,
              costMicroUsd: 0,
              costBrlMicro: 0,
              pricedCalls: 0,
              unpricedCalls: 0,
            } satisfies UsageBreakdownRow);
          current.calls += 1;
          current.inputTokens += row.inputTokens ?? 0;
          current.outputTokens += row.outputTokens ?? 0;
          current.cacheReadTokens += row.cacheReadTokens ?? 0;
          current.cacheWriteTokens += row.cacheWriteTokens ?? 0;
          /*
           * A SUBSCRIPTION HAS NO DOLLAR PRICE. `source = hermes_plan` is a flat plan, so summing
           * its null cost into a total would report the plan as free; the row keeps the count and
           * leaves the money out, as the summary does.
           */
          if (row.source !== "hermes_plan") {
            current.costMicroUsd =
              (current.costMicroUsd ?? 0) + (row.costMicroUsd ?? 0);
            /*
             * Reais are worked out here rather than read: `model_calls` keeps the day's rate but not
             * a reais column, and the rollup's is a different key. The rate is the one the row was
             * priced with, so a month that spans a move in the dollar still adds up honestly.
             */
            current.costBrlMicro =
              (current.costBrlMicro ?? 0) +
              Math.round(((row.costMicroUsd ?? 0) * (row.fxE4 ?? 0)) / 10_000);
            if (row.priced) current.pricedCalls += 1;
            else current.unpricedCalls += 1;
          }
          by.set(key, current);
        }
        for (const row of by.values()) {
          const prompt = row.inputTokens + row.cacheReadTokens;
          row.cacheHitRate = prompt > 0 ? row.cacheReadTokens / prompt : null;
          // A subscription's spend is not a number this view can add up.
          if (row.pricedCalls === 0 && row.unpricedCalls === 0) {
            row.costMicroUsd = null;
            row.costBrlMicro = null;
          }
        }
        return [...by.values()].sort(
          (a, b) =>
            (b.costMicroUsd ?? 0) - (a.costMicroUsd ?? 0) || b.calls - a.calls,
        );
      };
      return {
        byAgent: group(
          (row) => row.agentId,
          (row) => row.agentName,
        ),
        byRun: group((row) => row.runId),
        byThread: group((row) => row.threadId),
      };
    },

    async budgets(): Promise<
      Array<{
        agentId: string;
        agentName: string | null;
        monthlyLimitMicroUsd: number | null;
        limitCurrency: "usd" | "brl";
        limitOriginalMicro: number | null;
        limitFxE4: number | null;
        enabled: boolean;
        runLimitMicroUsd: number | null;
        runLimitEnabled: boolean;
      }>
    > {
      const rows = await options.database
        .select({
          agentId: agentBudgets.agentId,
          agentName: agents.name,
          monthlyLimitMicroUsd: agentBudgets.monthlyLimitMicroUsd,
          limitCurrency: agentBudgets.limitCurrency,
          limitOriginalMicro: agentBudgets.limitOriginalMicro,
          limitFxE4: agentBudgets.limitFxE4,
          enabled: agentBudgets.enabled,
          runLimitMicroUsd: agentBudgets.runLimitMicroUsd,
          runLimitEnabled: agentBudgets.runLimitEnabled,
        })
        .from(agentBudgets)
        .leftJoin(agents, eq(agents.id, agentBudgets.agentId))
        .orderBy(desc(agentBudgets.updatedAt));
      return rows;
    },
  };
}

function nextMonth(month: string): string {
  const [year, value] = month.split("-").map(Number);
  const next = new Date(Date.UTC(year ?? 0, value ?? 1, 1));
  return next.toISOString().slice(0, 10);
}

/** The mark a usage provider draws: `openai-codex` and `openai.responses` are both OpenAI. */
function usageVendor(provider: string): string {
  if (
    provider === "openai" ||
    provider.startsWith("openai-") ||
    provider.startsWith("openai.")
  )
    return "openai";
  if (provider === "anthropic" || provider.startsWith("anthropic-"))
    return "anthropic";
  if (provider === "xai" || provider.startsWith("xai-")) return "xai";
  if (provider === "gemini" || provider.startsWith("google")) return "gemini";
  return vendorOf(provider);
}

/**
 * Group a month's calls by the account that paid. It reads `model_calls`, not the daily rollup:
 * the rollup has no account column, and adding one would multiply every row by the number of
 * accounts a month touches.
 *
 * A call whose account row was deleted keeps its `account_id` and the label the proxy recorded, so
 * the money stays visible. A call with no account at all is the installation's key (or a direct
 * key), and the screen names it by its source.
 */
async function accountUsage(
  database: Database,
  month: string,
  scope: { kind: "person"; userId: string } | { kind: "admin" },
): Promise<UsageAccountRow[]> {
  const from = new Date(`${month}-01T00:00:00.000Z`);
  const until = new Date(`${nextMonth(month)}T00:00:00.000Z`);
  const reach =
    scope.kind === "person"
      ? or(
          isNull(modelAccounts.id),
          eq(modelAccounts.ownerType, "company"),
          eq(modelAccounts.ownerUserId, scope.userId),
        )
      : or(
          eq(modelAccounts.ownerType, "company"),
          and(isNull(modelAccounts.id), eq(modelCalls.source, "company_key")),
        );
  const conditions = [
    gte(modelCalls.createdAt, from),
    sql`${modelCalls.createdAt} < ${until}`,
    ...(scope.kind === "person" ? [eq(modelCalls.userId, scope.userId)] : []),
    ...(reach ? [reach] : []),
  ];
  const rows = await database
    .select({
      accountId: modelCalls.accountId,
      accountLabel: sql<string | null>`max(${modelCalls.accountLabel})`,
      callProvider: modelCalls.provider,
      source: modelCalls.source,
      accountProvider: modelAccounts.provider,
      accountKind: modelAccounts.kind,
      accountOwner: modelAccounts.ownerType,
      accountLabelName: modelAccounts.label,
      calls: sql<number>`count(*)::int`,
      inputTokens: sql<number>`coalesce(sum(${modelCalls.inputTokens}), 0)::bigint`,
      outputTokens: sql<number>`coalesce(sum(${modelCalls.outputTokens}), 0)::bigint`,
      cacheReadTokens: sql<number>`coalesce(sum(${modelCalls.cacheReadTokens}), 0)::bigint`,
      cacheWriteTokens: sql<number>`coalesce(sum(${modelCalls.cacheWriteTokens}), 0)::bigint`,
      // Null, not zero, when no call had a price: the screen must not report a free call.
      costMicroUsd: sql<number | null>`sum(${modelCalls.costMicroUsd})::bigint`,
      costBrlMicro: sql<
        number | null
      >`sum(round(${modelCalls.costMicroUsd} * coalesce(${modelCalls.fxE4}, 0) / 10000.0))::bigint`,
      pricedCalls: sql<number>`count(*) filter (where ${modelCalls.costMicroUsd} > 0)::int`,
    })
    .from(modelCalls)
    .leftJoin(modelAccounts, eq(modelCalls.accountId, modelAccounts.id))
    .where(and(...conditions))
    .groupBy(
      modelCalls.accountId,
      modelCalls.provider,
      modelCalls.source,
      modelAccounts.id,
      modelAccounts.provider,
      modelAccounts.kind,
      modelAccounts.ownerType,
      modelAccounts.label,
    );
  return rows.map((row) => {
    const calls = Number(row.calls);
    const plan =
      row.accountKind === "subscription" || row.source === "hermes_plan";
    const pricedCalls = plan ? 0 : Number(row.pricedCalls);
    const provider = row.accountProvider ?? row.callProvider;
    return {
      accountId: row.accountId ?? null,
      label: row.accountLabelName ?? row.accountLabel,
      provider,
      vendor: usageVendor(provider),
      kind:
        row.accountKind ??
        (row.source === "hermes_plan"
          ? ("subscription" as const)
          : row.source === "person_key" || row.source === "company_key"
            ? ("api_key" as const)
            : ("unknown" as const)),
      owner:
        scope.kind === "person"
          ? (row.accountOwner ?? "person")
          : ("company" as const),
      source: row.source,
      calls,
      inputTokens: Number(row.inputTokens),
      outputTokens: Number(row.outputTokens),
      cacheReadTokens: Number(row.cacheReadTokens),
      cacheWriteTokens: Number(row.cacheWriteTokens),
      costMicroUsd:
        plan || row.costMicroUsd === null ? null : Number(row.costMicroUsd),
      costBrlMicro:
        plan || row.costBrlMicro === null ? null : Number(row.costBrlMicro),
      priced: !plan && pricedCalls > 0,
      pricedCalls,
      unpricedCalls: plan ? 0 : Math.max(0, calls - pricedCalls),
      plan,
    };
  });
}

async function summarize(
  database: Database,
  where: ReturnType<typeof and>,
): Promise<UsageSummaryRow[]> {
  const rows = await database
    .select({
      agentId: modelCostDaily.agentId,
      agentName: sql<string | null>`coalesce(
        ${agents.name},
        case
          when ${modelCostDaily.agentId} like 'knowledge:%'
          then 'Conhecimento — ' || coalesce(${knowledgeBases.name}, 'removido')
        end
      )`,
      userId: sql<string | null>`nullif(${modelCostDaily.userId}, '')`,
      userName: sql<string | null>`coalesce(${users.name}, ${users.email})`,
      provider: modelCostDaily.provider,
      model: modelCostDaily.model,
      source: modelCostDaily.source,
      calls: sql<number>`sum(${modelCostDaily.calls})::int`,
      inputTokens: sql<number>`sum(${modelCostDaily.inputTokens})::bigint`,
      outputTokens: sql<number>`sum(${modelCostDaily.outputTokens})::bigint`,
      cacheReadTokens: sql<number>`sum(${modelCostDaily.cacheReadTokens})::bigint`,
      cacheWriteTokens: sql<number>`sum(${modelCostDaily.cacheWriteTokens})::bigint`,
      costMicroUsd: sql<number>`sum(${modelCostDaily.costMicroUsd})::bigint`,
      costBrlMicro: sql<number>`sum(${modelCostDaily.costBrlMicro})::bigint`,
      callsWithPrice: sql<number>`count(*) filter (where ${modelCostDaily.costMicroUsd} > 0)::int`,
      fxDay: sql<string | null>`max(${modelCostDaily.fxDay})`,
    })
    .from(modelCostDaily)
    .leftJoin(agents, eq(agents.id, modelCostDaily.agentId))
    .leftJoin(
      knowledgeBases,
      sql`${modelCostDaily.agentId} = 'knowledge:' || ${knowledgeBases.id}::text`,
    )
    .leftJoin(users, eq(users.id, sql`nullif(${modelCostDaily.userId}, '')`))
    .where(where)
    .groupBy(
      modelCostDaily.agentId,
      agents.name,
      knowledgeBases.name,
      modelCostDaily.userId,
      modelCostDaily.provider,
      modelCostDaily.model,
      modelCostDaily.source,
      users.name,
      users.email,
    )
    .orderBy(sql`sum(${modelCostDaily.costMicroUsd}) desc`);
  return rows.map(({ callsWithPrice, ...row }) => {
    const plan = row.source === "hermes_plan";
    return {
      ...row,
      inputTokens: Number(row.inputTokens),
      outputTokens: Number(row.outputTokens),
      cacheReadTokens: Number(row.cacheReadTokens),
      cacheWriteTokens: Number(row.cacheWriteTokens),
      costMicroUsd: plan ? null : Number(row.costMicroUsd),
      costBrlMicro: plan ? null : Number(row.costBrlMicro),
      priced: plan ? false : callsWithPrice > 0,
      pricedCalls: callsWithPrice,
      unpricedCalls: plan ? 0 : Math.max(0, row.calls - callsWithPrice),
    };
  });
}

export type UsageStore = ReturnType<typeof createUsageStore>;
