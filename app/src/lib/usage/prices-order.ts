/**
 * Ordering and filtering logic for the Prices tab (#36).
 *
 * Rules:
 * - Without a search query: show connected-account providers first, then official first-party
 *   providers; hide third-party resellers/aggregators (e.g., 302ai, openrouter) until searched,
 *   even when a reseller has an unpriced used model.
 * - With a search query: search across all providers (including resellers), still prioritizing
 *   connected > official > reseller.
 * - Unpriced models from visible (connected/official) providers stay at the top so admins can set
 *   their prices.
 */

export type PriceProviderTier = "connected" | "official" | "reseller";

/** First-party model makers (official providers in models.dev). */
export const OFFICIAL_PRICE_PROVIDERS: ReadonlySet<string> = new Set([
  "01-ai",
  "ai21",
  "alibaba",
  "alibaba-cn",
  "allenai",
  "amazon",
  "anthropic",
  "arcee",
  "baidu",
  "bytedance",
  "cohere",
  "deepcogito",
  "deepseek",
  "google",
  "ibm",
  "ibm-granite",
  "inception",
  "inflection",
  "jamba",
  "lg",
  "liquid",
  "meta",
  "microsoft",
  "minimax",
  "minimax-cn",
  "minimax-coding-plan",
  "mistral",
  "moonshotai",
  "moonshotai-cn",
  "naver",
  "nousresearch",
  "nvidia",
  "openai",
  "perplexity",
  "qwen",
  "reka",
  "sarvam",
  "stability",
  "stepfun",
  "tencent",
  "tii",
  "upstage",
  "writer",
  "xai",
  "xiaomi",
  "yi",
  "zai",
  "zai-coding-plan",
  "zhipuai",
  "zhipuai-coding-plan",
]);

const PROVIDER_ALIASES: Record<string, string> = {
  "openai-codex": "openai",
  "claude-code": "anthropic",
  "google-gemini": "google",
  "google-vertex": "google",
  gemini: "google",
  grok: "xai",
  "amazon-bedrock": "amazon",
  bedrock: "amazon",
};

export function normalizePriceProvider(provider: string): string {
  const clean = provider.trim().toLowerCase();
  return PROVIDER_ALIASES[clean] ?? clean;
}

export function classifyPriceProvider(
  provider: string,
  connectedProviders: ReadonlySet<string>,
): PriceProviderTier {
  const normalized = normalizePriceProvider(provider);
  if (connectedProviders.has(normalized)) return "connected";
  if (OFFICIAL_PRICE_PROVIDERS.has(normalized)) return "official";
  return "reseller";
}

const TIER_RANK: Record<PriceProviderTier, number> = {
  connected: 0,
  official: 1,
  reseller: 2,
};

export type PriceRowLike = {
  provider: string;
  model: string;
  priced: boolean;
};

export function orderAndFilterPriceRows<T extends PriceRowLike>(
  rows: readonly T[],
  options: {
    connectedProviders: Iterable<string>;
    search: string;
  },
): T[] {
  const connected = new Set<string>();
  for (const p of options.connectedProviders) {
    const norm = normalizePriceProvider(p);
    if (norm) connected.add(norm);
  }
  const needle = options.search.trim().toLowerCase();

  const filtered = needle
    ? rows.filter((row) =>
        `${row.provider} ${row.model}`.toLowerCase().includes(needle),
      )
    : rows.filter(
        (row) => classifyPriceProvider(row.provider, connected) !== "reseller",
      );

  return [...filtered].sort((a, b) => {
    if (a.priced !== b.priced) return a.priced ? 1 : -1;
    const tierA = TIER_RANK[classifyPriceProvider(a.provider, connected)];
    const tierB = TIER_RANK[classifyPriceProvider(b.provider, connected)];
    if (tierA !== tierB) return tierA - tierB;
    const provCmp = a.provider.localeCompare(b.provider);
    if (provCmp !== 0) return provCmp;
    return a.model.localeCompare(b.model);
  });
}
