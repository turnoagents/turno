import { FEATURED } from "@/lib/accounts/catalogue";
import type { AvailableModels, ModelOption } from "./queries";

/**
 * The models of a listing, grouped by the vendor whose accounts serve them.
 *
 * Each model names the pool that serves it (`openai-api`, `openai-codex`); the page groups by the
 * vendor of that pool, so a company's ChatGPT plan and its OpenAI key sit under one heading. A
 * listing from the installation's own AI names no pool on a model, so they all fall under the
 * listing's own. Groups follow the order the accounts screen uses (the CEO's six first), then the
 * rest by name, so the page never reshuffles.
 */
export type ProviderGroup = { provider: string; models: ModelOption[] };

type Listing = Pick<AvailableModels, "provider" | "models">;

/** The pool a model is served from, which is also the first half of its allowlist name. */
export const providerOfModel = (
  listing: Pick<Listing, "provider">,
  model: ModelOption,
) => model.provider ?? listing.provider;

/** `provider/model`, the spelling the allowlist and the usage view share. */
export const fullModelName = (
  listing: Pick<Listing, "provider">,
  model: ModelOption,
) => `${providerOfModel(listing, model)}/${model.id}`;

const RANK = new Map(FEATURED.map((item, index) => [item.id, index]));
export const vendorRank = (vendor: string | null) =>
  (vendor ? RANK.get(vendor) : undefined) ?? FEATURED.length;

export function groupModelsByProvider(
  listing: Listing,
  /** The vendor a pool belongs to. Identity when the caller knows no better. */
  vendorOf: (pool: string) => string = (pool) => pool,
): ProviderGroup[] {
  const groups = new Map<string, ModelOption[]>();
  for (const model of listing.models) {
    const vendor = vendorOf(providerOfModel(listing, model));
    groups.set(vendor, [...(groups.get(vendor) ?? []), model]);
  }
  return [...groups.entries()]
    .map(([provider, models]) => ({ provider, models }))
    .sort(
      (a, b) =>
        vendorRank(a.provider) - vendorRank(b.provider) ||
        a.provider.localeCompare(b.provider),
    );
}

/**
 * What the default-model route takes. A model from a company account saves its vendor (the first
 * half of the allowlist name); an OpenAI subscription is the ChatGPT route the server already
 * knows. Without an account the installation's own providers keep their old names.
 */
export function defaultRoute(
  listing: Pick<Listing, "provider">,
  model: ModelOption,
): { provider: string; model: string } | null {
  const provider = providerOfModel(listing, model);
  const bare = provider.replace(/-(api|oauth|codex)$/, "");
  if (model.account) {
    if (bare === "openai" && model.account.via === "subscription")
      return { provider: "openai-chatgpt", model: model.id };
    if (bare === "anthropic") return { provider: "anthropic", model: model.id };
    if (bare === "gemini" || bare === "google") return null;
    return { provider, model: model.id };
  }
  if (bare === "anthropic") return { provider: "anthropic", model: model.id };
  if (bare === "gemini" || bare === "google")
    return { provider: "google", model: model.id };
  if (provider === "openai-chatgpt")
    return { provider: "openai-chatgpt", model: model.id };
  if (bare === "openai") return { provider: "openai", model: model.id };
  return null;
}
