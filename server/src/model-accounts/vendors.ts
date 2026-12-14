/**
 * The screen thinks in vendors: one card per company, with a key path and/or a subscription path.
 * Each pool provider belongs to exactly one vendor, so a vendor's account lists can be merged.
 */
export type VendorSpec = {
  vendor: string;
  label: string;
  keyProvider: string | null;
  subscriptionProvider: string | null;
};

export const VENDORS: readonly VendorSpec[] = [
  {
    vendor: "openai",
    label: "ChatGPT / OpenAI",
    keyProvider: "openai-api",
    subscriptionProvider: "openai-codex",
  },
  {
    vendor: "xai",
    label: "xAI / Grok",
    keyProvider: "xai",
    subscriptionProvider: "xai-oauth",
  },
  {
    vendor: "minimax",
    label: "MiniMax",
    keyProvider: "minimax",
    subscriptionProvider: "minimax-oauth",
  },
  {
    // Claude's plan sign-in uses the same account pool as other subscriptions.
    vendor: "anthropic",
    label: "Claude / Anthropic",
    keyProvider: "anthropic",
    subscriptionProvider: "anthropic",
  },
  {
    /*
     * Gemini has two doors: a key from AI Studio, and the Google AI Pro/Ultra plan. The plan is
     * signed in with the official Antigravity CLI, one named account with its own folders, never
     * through the Hermes pool (see `agents/antigravity-plan.ts`), so its id is not in
     * `SUBSCRIPTION_PROVIDERS`.
     */
    vendor: "gemini",
    label: "Gemini / Google",
    keyProvider: "gemini",
    subscriptionProvider: "antigravity-plan",
  },
  {
    vendor: "qwen",
    label: "Qwen",
    keyProvider: null,
    subscriptionProvider: "qwen-oauth",
  },
  {
    vendor: "zai",
    label: "Z.AI / GLM",
    keyProvider: "zai",
    subscriptionProvider: null,
  },
  {
    vendor: "kimi",
    label: "Kimi / Moonshot",
    keyProvider: "kimi-coding",
    subscriptionProvider: null,
  },
  {
    vendor: "nous",
    label: "Nous Portal",
    keyProvider: null,
    subscriptionProvider: "nous",
  },
];

const vendorByProvider = new Map<string, string>();
for (const spec of VENDORS) {
  if (spec.keyProvider) vendorByProvider.set(spec.keyProvider, spec.vendor);
  if (spec.subscriptionProvider)
    vendorByProvider.set(spec.subscriptionProvider, spec.vendor);
}

/** The vendor an account's real provider belongs to; a provider with no listed vendor is its own. */
export function vendorOf(provider: string): string {
  return vendorByProvider.get(provider) ?? provider;
}

export type KeyProviderInfo = {
  id: string;
  label: string;
  keyUrl: string | null;
};

export type VendorItem = {
  vendor: string;
  label: string;
  keyProvider: string | null;
  subscriptionProvider: string | null;
  keyUrl: string | null;
  perPersonKey: boolean;
  acceptsSubscription: boolean;
};

/**
 * One item per vendor. Every vendor in VENDORS is listed even when Hermes does not list its key
 * provider (a subscription-only vendor). A key provider that no vendor claims gets its own item.
 * Vendor ids are unique; the function never returns the same vendor twice.
 */
export function groupProviders(
  keyProviders: KeyProviderInfo[],
  subscriptions = true,
): VendorItem[] {
  const keyById = new Map(keyProviders.map((item) => [item.id, item]));
  const items: VendorItem[] = [];
  const seen = new Set<string>();
  const claimed = new Set<string>();
  for (const spec of VENDORS) {
    const key = spec.keyProvider ? keyById.get(spec.keyProvider) : undefined;
    if (key) claimed.add(key.id);
    seen.add(spec.vendor);
    items.push({
      vendor: spec.vendor,
      label: spec.label,
      keyProvider: key ? key.id : null,
      subscriptionProvider: subscriptions ? spec.subscriptionProvider : null,
      keyUrl: key?.keyUrl ?? null,
      perPersonKey: key !== undefined,
      acceptsSubscription: subscriptions && spec.subscriptionProvider !== null,
    });
  }
  for (const provider of keyProviders) {
    if (claimed.has(provider.id) || seen.has(provider.id)) continue;
    seen.add(provider.id);
    items.push({
      vendor: provider.id,
      label: provider.label,
      keyProvider: provider.id,
      subscriptionProvider: null,
      keyUrl: provider.keyUrl,
      perPersonKey: true,
      acceptsSubscription: false,
    });
  }
  return items;
}
