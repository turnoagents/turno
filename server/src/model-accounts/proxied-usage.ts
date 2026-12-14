import { join } from "node:path";
import { readLedgerSince } from "./ledger-ingest";
import type { Scope } from "./pool";
import { ledgerToCostRows } from "./usage-ledger";

/** One cost entry, as the usage store records it (see usage/store.ts UsageEntry). */
export type ProxiedUsageEntry = {
  provider: string;
  model: string;
  source: "person_key" | "company_key" | "hermes_plan" | "unknown";
  inputTokens: number | null;
  outputTokens: number | null;
  /** The prompt tokens the provider served from its cache, and the ones it wrote there. */
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costMicroUsd: number | null;
  priceId: string | null;
  priced: boolean;
  outcome: "ok" | "error";
  /** `model_accounts.id`; null when the ledger named an account the scope no longer holds. */
  accountId: string | null;
  accountLabel: string;
};

export type ProxiedUsageDeps<P> = {
  /** The scope's profile home, where the proxy writes its ledger. */
  homeFor: (scope: Scope) => Promise<string>;
  /** The scope's accounts, for their kind (api key or subscription). */
  accountsOf: (
    scope: Scope,
  ) => Promise<Array<{ id: string; poolEntryId?: string; kind: string }>>;
  fx: () => Promise<{ brlPerUsdE4: number | null; day: string | null } | null>;
  priceOf: (
    provider: string,
    model: string,
  ) => Promise<(P & { id: string }) | null>;
  costOf: (
    price: P,
    tokens: {
      inputTokens: number | null;
      outputTokens: number | null;
      cacheReadTokens: number | null;
      cacheWriteTokens: number | null;
    },
  ) => number | null;
  record: (input: {
    userId: string | null;
    agentId: string;
    threadId: null;
    runId: null;
    fxE4: number | null;
    fxDay: string | null;
    entries: ProxiedUsageEntry[];
  }) => Promise<void>;
};

/**
 * Cost a proxied Bot's calls from the ledger of the scope that served them, one write per Bot, each
 * row naming the account that answered. The ledger cursor moves only after every write succeeds, so
 * a failed write is retried next time and no call is counted twice. Returns how many calls were
 * recorded.
 */
export async function recordProxiedUsage<P>(
  route: { ownerScope: Scope },
  deps: ProxiedUsageDeps<P>,
): Promise<number> {
  const home = await deps.homeFor(route.ownerScope);
  const { rows, commit } = await readLedgerSince(
    join(home, "openbot-proxy-usage.jsonl"),
    join(home, "openbot-proxy-usage.cursor"),
  );
  if (rows.length === 0) return 0;
  const ownerType = (
    route.ownerScope.kind === "company" ? "company" : "person"
  ) as "company" | "person";
  /*
   * The proxy's ledger names the POOL entry that answered; the platform's row keeps that id as
   * `poolEntryId` and has its own id. Both point at the same account, so a ledger line is matched
   * against either and the effective account (and its key/subscription kind) is never lost.
   */
  const accounts = new Map<
    string,
    {
      /** `model_accounts.id`: what `model_calls.account_id` stores. */
      id: string;
      kind: "subscription" | "api_key";
      ownerType: "company" | "person";
    }
  >();
  for (const row of await deps.accountsOf(route.ownerScope)) {
    const entry = {
      id: row.id,
      kind:
        row.kind === "subscription"
          ? ("subscription" as const)
          : ("api_key" as const),
      ownerType,
    };
    accounts.set(row.id, entry);
    /*
     * The ledger names the POOL entry that answered, which is not the row the platform stores:
     * `model_calls.account_id` is a uuid pointing at `model_accounts.id` (migration 0100). Match
     * either spelling, so a ledger line is never lost and never fails the uuid insert.
     */
    if (row.poolEntryId) accounts.set(row.poolEntryId, entry);
  }
  const costs = ledgerToCostRows(rows, (id) => accounts.get(id) ?? null);
  const fx = await deps.fx();
  const byBot = new Map<string, typeof costs>();
  for (const row of costs) {
    const key = row.botId ?? "unattributed-proxy";
    byBot.set(key, [...(byBot.get(key) ?? []), row]);
  }
  let recorded = 0;
  for (const [agentId, group] of byBot) {
    const entries: ProxiedUsageEntry[] = [];
    for (const row of group) {
      const price =
        row.source === "hermes_plan"
          ? null
          : await deps.priceOf(row.provider, row.model);
      const cost =
        price === null
          ? null
          : deps.costOf(price, {
              inputTokens: row.inputTokens,
              outputTokens: row.outputTokens,
              cacheReadTokens: row.cacheReadTokens,
              cacheWriteTokens: row.cacheWriteTokens,
            });
      entries.push({
        provider: row.provider,
        model: row.model,
        source: row.source,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        cacheReadTokens: row.cacheReadTokens,
        cacheWriteTokens: row.cacheWriteTokens,
        costMicroUsd: cost,
        priceId: price?.id ?? null,
        priced: cost !== null,
        outcome: row.outcome,
        accountId: accounts.get(row.accountId)?.id ?? null,
        accountLabel: row.accountLabel,
      });
    }
    await deps.record({
      userId:
        route.ownerScope.kind === "person" ? route.ownerScope.userId : null,
      agentId,
      threadId: null,
      runId: null,
      fxE4: fx?.brlPerUsdE4 ?? null,
      fxDay: fx?.day ?? null,
      entries,
    });
    recorded += entries.length;
  }
  await commit();
  return recorded;
}
