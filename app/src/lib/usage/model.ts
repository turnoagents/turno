/**
 * What the cost screens read, and what they decide from it.
 *
 * MONEY ARRIVES AS WHOLE MICRO-UNITS (micro-dollars and micro-reais) and is divided once, here, so
 * no screen does arithmetic on floats. A cost the server could not price is `null` or flagged, never
 * zero: the difference is the whole reason these helpers exist, because R$ 0,00 on a row that was
 * simply never priced tells a person their agent is free.
 */

export type UsageSource =
  | "person_key"
  | "company_key"
  | "hermes_plan"
  | "unknown";

export type UsageRow = {
  agentId: string;
  agentName: string;
  userId: string;
  userName?: string | null;
  provider: string;
  model: string;
  source: UsageSource;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Null for plan usage; the priced calls' cost otherwise. */
  costMicroUsd: number | null;
  costBrlMicro: number | null;
  fxDay?: string | null;
  priced: boolean;
  unpricedCalls: number;
};

export type UsageBudget = {
  agentId: string;
  monthlyLimitMicroUsd: number | null;
  enabled: boolean;
  limitCurrency?: "usd" | "brl";
  limitOriginalMicro?: number | null;
  limitFxE4?: number | null;
  /** The ceiling on one run, in micro-dollars; null when there is none. */
  runLimitMicroUsd?: number | null;
  runLimitEnabled?: boolean;
  /** The month's known spend on this agent, across people, subscriptions excluded. */
  spentMicroUsd?: number;
  /**
   * Where the limit stands, decided by the server (the same figure that stops the agent): `ok`
   * below 80 %, `near` from 80 to under 100 %, `reached` from 100 %, `null` with no limit on.
   * Absent on a server that does not say, and then the screen works it out.
   */
  limitStatus?: "ok" | "near" | "reached" | null;
};

export type UsageFx = { day: string; brlPerUsdE4: number } | null;

export type UsageTotals = {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costMicroUsd: number;
  costBrlMicro: number;
  unpricedCalls: number;
};

export type UnpricedModel = { provider: string; model: string; calls: number };

/**
 * How much of a subscription's allowance an account has used, per window. It belongs to the
 * ACCOUNT, not to an agent: the agents that run on it are shown as "included in the plan".
 * `usedPercent` is null, never 0, when the provider did not say, and `unavailableReason` is the
 * server's own sentence for it.
 */
export type PlanQuotaWindow = {
  key: "session" | "week" | "week_model" | "month" | "other";
  usedPercent: number | null;
  resetAt: string | null;
  /** What the window is for, e.g. "Opus" on a per-model week. */
  scope?: "account" | "model" | null;
};

export type PlanQuota = {
  accountId?: string;
  provider: string;
  /** The vendor whose mark the screen draws, when the server names it. */
  vendor?: string;
  /** The account's own name, when the server gives one. */
  label?: string;
  plan?: string | null;
  windows: PlanQuotaWindow[];
  fetchedAt: string | null;
  unavailableReason?: string | null;
  /** The usage reader says the login itself is gone (#669): the row shows Reconnect. */
  needsReconnect?: boolean;
  /** The account the quota is read from, when the server names it. */
  account?: string | null;
};

/**
 * One account's usage in the month, as "Meu uso" draws it. `accountId` is the account row the
 * person connected; null is the installation's key or an account removed since the call.
 */
export type UsageAccountRow = {
  accountId: string | null;
  label: string | null;
  provider: string;
  /** The vendor whose mark the screen draws, e.g. `openai` for `openai-codex`. */
  vendor: string;
  kind: "api_key" | "subscription" | "unknown";
  owner: "person" | "company";
  source: UsageSource;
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
  quota?: PlanQuota | null;
};

export type UsageEnvelope = {
  month: string;
  months: string[];
  fx: UsageFx;
  rows: UsageRow[];
  /** Every Bot in the workspace, including one that has not spent yet (Admin only). */
  agents?: Array<{ agentId: string; agentName: string }>;
  /** One row per account that answered a call this month. Absent until the server sends it. */
  accounts?: UsageAccountRow[];
  totals: UsageTotals;
  budgets: UsageBudget[];
  /** Admin only. */
  unpriced?: UnpricedModel[];
  /** Subscription allowance per account. Absent until the server sends it. */
  planQuota?: PlanQuota[] | PlanQuota | null;
};

/** The quota as a list, whichever shape the server sent. */
export function planQuotas(envelope: UsageEnvelope | undefined): PlanQuota[] {
  const quota = envelope?.planQuota;
  if (!quota) return [];
  return Array.isArray(quota) ? quota : [quota];
}

/**
 * Why the server has no reading for an account, said in a sentence.
 *
 * The server names the reason with a stable code (`not_read_yet`, `helper_failed`) because the
 * screens are not its only reader. A code is a word for the logs, not for a person: it used to
 * reach the quota card as it was written (`not_read_yet`). Every code we know gets a sentence here,
 * and an unknown one falls back to the same sentence the card used before. Text that already reads
 * as a sentence is the helper's own answer and is left alone.
 */
const QUOTA_REASON_KEYS: Record<string, string> = {
  not_read_yet: "Not read yet",
  not_read: "Not read yet",
  helper_failed: "The usage could not be read now",
  usage_helper_not_configured: "Usage reading is not set up",
  not_connected: "This account is not connected",
  not_signed_in: "This account is not connected",
  credentials_empty: "This account is not connected",
  token_refused: "This account is not connected",
  login_expired: "This account's login expired",
  read_timeout: "The usage could not be read now",
  read_failed: "The usage could not be read now",
  unreadable: "The provider's answer could not be read",
  unavailable: "Not available now",
  no_billing_config: "This account does not report a quota",
  no_usage_percent: "The provider did not report usage",
  account_not_found: "The account was not found",
  invalid_account: "The account was not found",
  invalid_request: "The check could not be done",
  unsupported_provider: "This provider does not report a plan quota",
  no_credentials_or_fetch_failed: "The usage could not be read now",
};

/** True for a server code (`not_read_yet`), false for a sentence a helper wrote. */
function looksLikeReasonCode(text: string): boolean {
  return /^[a-z][a-z0-9_]*$/.test(text);
}

/**
 * The catalogue key to show for a quota reason, or null when the reason is already a sentence and
 * should be shown as it arrived.
 */
export function quotaReasonKey(
  reason: string | null | undefined,
): string | null {
  const text = reason?.trim();
  if (!text) return null;
  if (!looksLikeReasonCode(text)) return null;
  return QUOTA_REASON_KEYS[text] ?? "Quota not available for this account.";
}

/** Where a window stands: `quiet` below 80 %, `near` from 80, `full` at 100, `unknown` with no reading. */
export function quotaState(
  usedPercent: number | null,
): "unknown" | "quiet" | "near" | "full" {
  if (usedPercent === null || Number.isNaN(usedPercent)) return "unknown";
  if (usedPercent >= 100) return "full";
  return usedPercent >= NEAR_LIMIT * 100 ? "near" : "quiet";
}

export type ModelPrice = {
  provider: string;
  model: string;
  inputMicroUsdPerMillion: number;
  outputMicroUsdPerMillion: number;
  cacheReadMicroUsdPerMillion: number | null;
  cacheWriteMicroUsdPerMillion: number | null;
  source: string;
  effectiveFrom?: string;
};

/** Where a limit stands. `off` is no limit or one turned off. */
export type BudgetState = "off" | "ok" | "near" | "reached";

/** The share of the limit at which the screen starts to warn. Provisional: the server will own it. */
export const NEAR_LIMIT = 0.8;

export function budgetState(
  budget:
    | Pick<UsageBudget, "enabled" | "monthlyLimitMicroUsd" | "limitStatus">
    | undefined,
  spentMicroUsd: number,
): { state: BudgetState; share: number } {
  const limit = budget?.monthlyLimitMicroUsd;
  if (!budget?.enabled || limit === null || limit === undefined || limit <= 0)
    return { state: "off", share: 0 };
  const share = spentMicroUsd / limit;
  // The server's word wins: it is the figure that stops the agent. Working it out here is only for
  // a server that does not say.
  if (budget.limitStatus === null) return { state: "off", share };
  if (budget.limitStatus) return { state: budget.limitStatus, share };
  return {
    share,
    state: share >= 1 ? "reached" : share >= NEAR_LIMIT ? "near" : "ok",
  };
}

/** One agent's month, summed over the models and keys it ran on. */
export type AgentUsage = {
  agentId: string;
  agentName: string;
  userName: string | null;
  /** "Provider · model" for each, most used first. */
  models: { provider: string; model: string; source: UsageSource }[];
  calls: number;
  tokens: number;
  /** Priced, non-plan spend. Plan usage never counts here. */
  costMicroUsd: number;
  costBrlMicro: number;
  /** Calls on a plan: shown as tokens, never as money, never against a limit. */
  planCalls: number;
  planTokens: number;
  unpricedCalls: number;
  /** Whether any call could be priced, so a row of nothing but unknowns is not shown as zero. */
  anyPriced: boolean;
  budget: UsageBudget | undefined;
  spentMicroUsd: number;
};

export function byAgent(
  rows: UsageRow[],
  budgets: UsageBudget[],
  everyAgent: ReadonlyArray<{ agentId: string; agentName: string }> = [],
): AgentUsage[] {
  const out = new Map<string, AgentUsage>();
  /*
   * A Bot with no call yet has no usage row, but an admin must be able to give it a ceiling before
   * its first run. The server sends the roster; these entries only fill the gaps.
   */
  for (const agent of everyAgent) {
    if (out.has(agent.agentId)) continue;
    out.set(agent.agentId, {
      agentId: agent.agentId,
      agentName: agent.agentName,
      userName: null,
      models: [],
      calls: 0,
      tokens: 0,
      costMicroUsd: 0,
      costBrlMicro: 0,
      planCalls: 0,
      planTokens: 0,
      unpricedCalls: 0,
      anyPriced: false,
      budget: budgets.find((budget) => budget.agentId === agent.agentId),
      spentMicroUsd:
        budgets.find((budget) => budget.agentId === agent.agentId)
          ?.spentMicroUsd ?? 0,
    });
  }
  for (const row of rows) {
    let agent = out.get(row.agentId);
    if (!agent) {
      agent = {
        agentId: row.agentId,
        agentName: row.agentName,
        userName: row.userName ?? null,
        models: [],
        calls: 0,
        tokens: 0,
        costMicroUsd: 0,
        costBrlMicro: 0,
        planCalls: 0,
        planTokens: 0,
        unpricedCalls: 0,
        anyPriced: false,
        budget: budgets.find((budget) => budget.agentId === row.agentId),
        spentMicroUsd: 0,
      };
      // The limit's spend is the server's, across people, when it says.
      agent.spentMicroUsd = agent.budget?.spentMicroUsd ?? 0;
      out.set(row.agentId, agent);
    }
    const tokens = row.inputTokens + row.outputTokens;
    agent.models.push({
      provider: row.provider,
      model: row.model,
      source: row.source,
    });
    agent.calls += row.calls;
    if (row.source === "hermes_plan") {
      agent.planCalls += row.calls;
      agent.planTokens += tokens;
      continue;
    }
    agent.tokens += tokens;
    agent.unpricedCalls += row.unpricedCalls;
    if (row.calls - row.unpricedCalls > 0 && row.costMicroUsd !== null)
      agent.anyPriced = true;
    agent.costMicroUsd += row.costMicroUsd ?? 0;
    agent.costBrlMicro += row.costBrlMicro ?? 0;
    if (agent.budget?.spentMicroUsd === undefined)
      agent.spentMicroUsd += row.costMicroUsd ?? 0;
  }
  return [...out.values()].sort(
    (a, b) => b.costMicroUsd - a.costMicroUsd || b.calls - a.calls,
  );
}

/** How a row is shown: what the money cell says, decided in one place. */
export type CostKind = "plan" | "unknown" | "partial" | "priced";

export function costKind(agent: AgentUsage): CostKind {
  const onPlanOnly = agent.planCalls > 0 && agent.calls === agent.planCalls;
  if (onPlanOnly) return "plan";
  if (!agent.anyPriced) return "unknown";
  return agent.unpricedCalls > 0 ? "partial" : "priced";
}

export function monthLabel(month: string, locale: string): string {
  const [year, number] = month.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year ?? 1970, (number ?? 1) - 1, 1)));
}

/** The limit as the administrator typed it: in reais if they typed reais. */
export function limitAsTyped(budget: UsageBudget): {
  currency: "usd" | "brl";
  micro: number;
} | null {
  if (budget.monthlyLimitMicroUsd === null) return null;
  if (budget.limitCurrency === "brl" && budget.limitOriginalMicro)
    return { currency: "brl", micro: budget.limitOriginalMicro };
  return { currency: "usd", micro: budget.monthlyLimitMicroUsd };
}
