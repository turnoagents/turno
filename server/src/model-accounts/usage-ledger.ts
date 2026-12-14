/**
 * Reads the proxy's ledger (one JSON object per line, written by hermes-profile-proxy.py) and maps
 * each answered attempt to a cost row that names the account that paid. Rotated attempts that were
 * never answered are not charged; they are kept in the ledger only.
 */

export type LedgerKind =
  | "chat"
  | "messages"
  | "responses"
  | "embeddings"
  | "models";

export type LedgerRow = {
  ts: string;
  /** The API shape of the call. Older lines (before embeddings) have no kind and are chat. */
  kind: LedgerKind;
  provider: string;
  /** The Bot whose call this was (from the proxy route); null when the route named none. */
  botId: string | null;
  accountId: string | null;
  accountLabel: string | null;
  model: string | null;
  status: number;
  stream: boolean;
  answered: boolean;
  promptTokens: number | null;
  completionTokens: number | null;
  /**
   * The prompt-cache counts the provider reported, when it reported any.
   *
   * Null rather than 0 when the provider said nothing: a deployment measuring cache has to be able
   * to tell "the cache was cold" from "nothing asked". See `costMicroUsd`, which prices these at the
   * read and write rates instead of the plain input rate.
   */
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
};

export function parseUsageLedger(text: string): LedgerRow[] {
  const rows: LedgerRow[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (!value || typeof value !== "object") continue;
    const row = value as Record<string, unknown>;
    if (typeof row.provider !== "string" || typeof row.status !== "number")
      continue;
    if (typeof row.answered !== "boolean") continue;
    rows.push({
      ts: typeof row.ts === "string" ? row.ts : "",
      kind:
        row.kind === "messages" ||
        row.kind === "responses" ||
        row.kind === "embeddings" ||
        row.kind === "models"
          ? row.kind
          : "chat",
      provider: row.provider,
      botId: typeof row.botId === "string" ? row.botId : null,
      accountId: typeof row.accountId === "string" ? row.accountId : null,
      accountLabel:
        typeof row.accountLabel === "string" ? row.accountLabel : null,
      model: typeof row.model === "string" ? row.model : null,
      status: row.status,
      stream: row.stream === true,
      answered: row.answered,
      promptTokens:
        typeof row.promptTokens === "number" ? row.promptTokens : null,
      completionTokens:
        typeof row.completionTokens === "number" ? row.completionTokens : null,
      cacheReadTokens:
        typeof row.cacheReadTokens === "number" ? row.cacheReadTokens : null,
      cacheWriteTokens:
        typeof row.cacheWriteTokens === "number" ? row.cacheWriteTokens : null,
    });
  }
  return rows;
}

export type AccountOwner = {
  kind: "api_key" | "subscription";
  ownerType: "person" | "company";
};

export type CostCallRow = {
  provider: string;
  model: string;
  source: "person_key" | "company_key" | "hermes_plan" | "unknown";
  botId: string | null;
  accountId: string;
  accountLabel: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  outcome: "ok" | "error";
  ts: string;
};

/**
 * One cost row per answered attempt. `accountFor` resolves an account id from the pool metadata;
 * an id it does not know is recorded as `unknown`, never dropped, so the money stays visible.
 * Embeddings are skipped: the knowledge base records their cost itself, under its own agent, so
 * counting them here too would charge the same call twice.
 */
export function ledgerToCostRows(
  rows: LedgerRow[],
  accountFor: (accountId: string) => AccountOwner | null,
): CostCallRow[] {
  const out: CostCallRow[] = [];
  for (const row of rows) {
    if (row.kind === "embeddings" || row.kind === "models") continue;
    if (!row.answered || !row.accountId) continue;
    const owner = accountFor(row.accountId);
    const source: CostCallRow["source"] = owner
      ? owner.kind === "subscription"
        ? "hermes_plan"
        : owner.ownerType === "company"
          ? "company_key"
          : "person_key"
      : "unknown";
    out.push({
      provider: row.provider,
      model: row.model ?? "unknown",
      source,
      botId: row.botId,
      accountId: row.accountId,
      accountLabel: row.accountLabel ?? "",
      inputTokens: row.promptTokens,
      outputTokens: row.completionTokens,
      cacheReadTokens: row.cacheReadTokens,
      cacheWriteTokens: row.cacheWriteTokens,
      outcome: row.status >= 200 && row.status < 300 ? "ok" : "error",
      ts: row.ts,
    });
  }
  return out;
}
