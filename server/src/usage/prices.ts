import { and, desc, eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { modelPrices } from "../db/schema";

/**
 * A pricing tier that replaces the base per-million rates once a single call's prompt context
 * exceeds `size` input tokens (models.dev `cost.tiers` with `type: "context"`).
 */
export type ModelPriceTier = {
  type: "context";
  size: number;
  inputMicroUsdPerMillion: number;
  outputMicroUsdPerMillion: number;
  cacheReadMicroUsdPerMillion: number | null;
  cacheWriteMicroUsdPerMillion: number | null;
};

/**
 * What a million tokens cost, from models.dev, with an administrator's override.
 *
 * A SNAPSHOT, NOT A LIVE LOOKUP. A price read at panel time would make yesterday's cost change when
 * a vendor updates its page. Each refresh inserts a row with the day it took effect; a call stores
 * the row it used, so the number the person saw stays the number they saw.
 *
 * A FAILED REFRESH CHANGES NOTHING. The last snapshot stays; a call with no price is recorded as
 * unpriced, never as zero and never blocked.
 */
export type ModelPrice = {
  id: string;
  provider: string;
  model: string;
  inputMicroUsdPerMillion: number;
  outputMicroUsdPerMillion: number;
  cacheReadMicroUsdPerMillion: number | null;
  cacheWriteMicroUsdPerMillion: number | null;
  tiers?: ModelPriceTier[];
  source: "models.dev" | "admin";
  effectiveFrom: Date;
};

export type UsageTokenCounts = {
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
};

export type PricedCall = {
  costMicroUsd: number;
  /** The context tier applied to this call, or null when the base rate applied. */
  tier: ModelPriceTier | null;
  /** Total prompt context tokens used to select the tier, or null when unknown. */
  contextTokens: number | null;
};

export const MODELS_DEV_URL = "https://models.dev/api.json";

function micros(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value * 1_000_000)
    : null;
}

function parseTierSize(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : null;
}

function parseModelsDevTiers(
  raw: unknown,
  contextOver200k?: unknown,
): ModelPriceTier[] {
  const tiers: ModelPriceTier[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const entry = item as {
        type?: unknown;
        size?: unknown;
        tier?: unknown;
        input?: unknown;
        output?: unknown;
        cache_read?: unknown;
        cache_write?: unknown;
        cost?: unknown;
      };
      // models.dev nests `{ tier: { type: "context", size: 100000 }, input, output, ... }`;
      // also accept flat `{ type: "context", size, input, output, ... }` shapes.
      const meta =
        entry.tier && typeof entry.tier === "object"
          ? (entry.tier as { type?: unknown; size?: unknown })
          : entry;
      if (meta.type !== "context") continue;
      const size = parseTierSize(meta.size);
      if (size === null) continue;
      const rates =
        entry.cost && typeof entry.cost === "object"
          ? (entry.cost as {
              input?: unknown;
              output?: unknown;
              cache_read?: unknown;
              cache_write?: unknown;
            })
          : entry;
      const input = micros(rates.input);
      const output = micros(rates.output);
      if (input === null || output === null) continue;
      tiers.push({
        type: "context",
        size,
        inputMicroUsdPerMillion: input,
        outputMicroUsdPerMillion: output,
        cacheReadMicroUsdPerMillion: micros(rates.cache_read),
        cacheWriteMicroUsdPerMillion: micros(rates.cache_write),
      });
    }
  }
  // Fallback for legacy models.dev entries that only carry `cost.context_over_200k` without `tiers`.
  if (
    tiers.length === 0 &&
    contextOver200k &&
    typeof contextOver200k === "object"
  ) {
    const legacy = contextOver200k as {
      input?: unknown;
      output?: unknown;
      cache_read?: unknown;
      cache_write?: unknown;
    };
    const input = micros(legacy.input);
    const output = micros(legacy.output);
    if (input !== null && output !== null) {
      tiers.push({
        type: "context",
        size: 200_000,
        inputMicroUsdPerMillion: input,
        outputMicroUsdPerMillion: output,
        cacheReadMicroUsdPerMillion: micros(legacy.cache_read),
        cacheWriteMicroUsdPerMillion: micros(legacy.cache_write),
      });
    }
  }
  return tiers.sort((a, b) => a.size - b.size);
}

function normalizeStoredTiers(raw: unknown): ModelPriceTier[] {
  if (!Array.isArray(raw)) return [];
  const tiers: ModelPriceTier[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Partial<ModelPriceTier>;
    if (entry.type !== "context") continue;
    const size = parseTierSize(entry.size);
    if (
      size === null ||
      typeof entry.inputMicroUsdPerMillion !== "number" ||
      !Number.isFinite(entry.inputMicroUsdPerMillion) ||
      entry.inputMicroUsdPerMillion < 0 ||
      typeof entry.outputMicroUsdPerMillion !== "number" ||
      !Number.isFinite(entry.outputMicroUsdPerMillion) ||
      entry.outputMicroUsdPerMillion < 0
    )
      continue;
    const cacheRead =
      typeof entry.cacheReadMicroUsdPerMillion === "number" &&
      Number.isFinite(entry.cacheReadMicroUsdPerMillion) &&
      entry.cacheReadMicroUsdPerMillion >= 0
        ? Math.round(entry.cacheReadMicroUsdPerMillion)
        : null;
    const cacheWrite =
      typeof entry.cacheWriteMicroUsdPerMillion === "number" &&
      Number.isFinite(entry.cacheWriteMicroUsdPerMillion) &&
      entry.cacheWriteMicroUsdPerMillion >= 0
        ? Math.round(entry.cacheWriteMicroUsdPerMillion)
        : null;
    tiers.push({
      type: "context",
      size,
      inputMicroUsdPerMillion: Math.round(entry.inputMicroUsdPerMillion),
      outputMicroUsdPerMillion: Math.round(entry.outputMicroUsdPerMillion),
      cacheReadMicroUsdPerMillion: cacheRead,
      cacheWriteMicroUsdPerMillion: cacheWrite,
    });
  }
  return tiers.sort((a, b) => a.size - b.size);
}

/** The models.dev file, flattened into rows. Unknown shapes are skipped, not guessed. */
export function parseModelsDevPrices(
  body: unknown,
): Array<Omit<ModelPrice, "id" | "effectiveFrom" | "source">> {
  if (!body || typeof body !== "object") return [];
  const rows: Array<Omit<ModelPrice, "id" | "effectiveFrom" | "source">> = [];
  for (const [provider, vendor] of Object.entries(
    body as Record<string, unknown>,
  )) {
    if (!vendor || typeof vendor !== "object") continue;
    const models = (vendor as { models?: unknown }).models;
    if (!models || typeof models !== "object") continue;
    for (const [model, entry] of Object.entries(
      models as Record<string, unknown>,
    )) {
      if (!entry || typeof entry !== "object") continue;
      const cost = (entry as { cost?: unknown }).cost;
      if (!cost || typeof cost !== "object") continue;
      const input = micros((cost as { input?: unknown }).input);
      const output = micros((cost as { output?: unknown }).output);
      if (input === null || output === null) continue;
      const tiers = parseModelsDevTiers(
        (cost as { tiers?: unknown }).tiers,
        (cost as { context_over_200k?: unknown }).context_over_200k,
      );
      rows.push({
        provider,
        model,
        inputMicroUsdPerMillion: input,
        outputMicroUsdPerMillion: output,
        cacheReadMicroUsdPerMillion: micros(
          (cost as { cache_read?: unknown }).cache_read,
        ),
        cacheWriteMicroUsdPerMillion: micros(
          (cost as { cache_write?: unknown }).cache_write,
        ),
        ...(tiers.length > 0 ? { tiers } : {}),
      });
    }
  }
  return rows;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function createPriceStore(options: {
  database: Database;
  fetch?: typeof fetch;
  now?: () => number;
}) {
  const request = options.fetch ?? fetch;
  const now = options.now ?? Date.now;

  const asPrice = (row: typeof modelPrices.$inferSelect): ModelPrice => {
    const tiers = normalizeStoredTiers(row.tiers);
    return {
      id: row.id,
      provider: row.provider,
      model: row.model,
      inputMicroUsdPerMillion: row.inputMicroUsdPerMillion,
      outputMicroUsdPerMillion: row.outputMicroUsdPerMillion,
      cacheReadMicroUsdPerMillion: row.cacheReadMicroUsdPerMillion,
      cacheWriteMicroUsdPerMillion: row.cacheWriteMicroUsdPerMillion,
      ...(tiers.length > 0 ? { tiers } : {}),
      source: row.source,
      effectiveFrom: row.effectiveFrom,
    };
  };

  return {
    /** The price a call at `at` uses: an administrator's latest, else the last models.dev row. */
    async latest(
      provider: string,
      model: string,
      at: Date = new Date(now()),
    ): Promise<ModelPrice | null> {
      // The ledger and the run guard both pass the AI SDK surface (`anthropic.messages`,
      // `openai.chat`); the price table is keyed by vendor (`anthropic`, `openai`). Try the
      // exact key first, so a price an administrator set for a surface still wins, then the vendor.
      const dot = provider.indexOf(".");
      const keys = dot > 0 ? [provider, provider.slice(0, dot)] : [provider];
      for (const key of keys) {
        for (const source of ["admin", "models.dev"] as const) {
          const [row] = await options.database
            .select()
            .from(modelPrices)
            .where(
              and(
                eq(modelPrices.provider, key),
                eq(modelPrices.model, model),
                eq(modelPrices.source, source),
              ),
            )
            .orderBy(desc(modelPrices.effectiveFrom))
            .limit(1);
          if (row && row.effectiveFrom <= at) return asPrice(row);
        }
      }
      return null;
    },

    async override(input: {
      provider: string;
      model: string;
      inputMicroUsdPerMillion: number;
      outputMicroUsdPerMillion: number;
      cacheReadMicroUsdPerMillion?: number | null;
      cacheWriteMicroUsdPerMillion?: number | null;
      tiers?: ModelPriceTier[];
    }): Promise<ModelPrice> {
      const tiers = normalizeStoredTiers(input.tiers);
      const [row] = await options.database
        .insert(modelPrices)
        .values({
          provider: input.provider,
          model: input.model,
          inputMicroUsdPerMillion: input.inputMicroUsdPerMillion,
          outputMicroUsdPerMillion: input.outputMicroUsdPerMillion,
          cacheReadMicroUsdPerMillion:
            input.cacheReadMicroUsdPerMillion ?? null,
          cacheWriteMicroUsdPerMillion:
            input.cacheWriteMicroUsdPerMillion ?? null,
          tiers,
          source: "admin",
          effectiveFrom: new Date(now()),
        })
        .onConflictDoUpdate({
          target: [
            modelPrices.provider,
            modelPrices.model,
            modelPrices.source,
            modelPrices.effectiveFrom,
          ],
          set: {
            inputMicroUsdPerMillion: input.inputMicroUsdPerMillion,
            outputMicroUsdPerMillion: input.outputMicroUsdPerMillion,
            cacheReadMicroUsdPerMillion:
              input.cacheReadMicroUsdPerMillion ?? null,
            cacheWriteMicroUsdPerMillion:
              input.cacheWriteMicroUsdPerMillion ?? null,
            tiers,
          },
        })
        .returning();
      if (!row) throw new Error("The price could not be saved.");
      return asPrice(row);
    },

    /** One snapshot per day. A second refresh on the same day is a no-op. */
    async refresh(): Promise<number> {
      const response = await request(MODELS_DEV_URL, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`models.dev answered ${response.status}`);
      }
      const rows = parseModelsDevPrices(await response.json());
      if (rows.length === 0)
        throw new Error("models.dev returned no usable prices");
      const effectiveFrom = new Date(Math.floor(now() / DAY_MS) * DAY_MS);
      /*
       * The file is thousands of models and Postgres caps a statement at 65,535 parameters
       * (rows × columns). One insert of the whole file failed here, silently leaving the table
       * empty; batches of 1,000 stay well below the cap.
       */
      const values = rows.map((row) => ({
        ...row,
        tiers: row.tiers ?? [],
        source: "models.dev" as const,
        effectiveFrom,
      }));
      for (let index = 0; index < values.length; index += 1_000) {
        await options.database
          .insert(modelPrices)
          .values(values.slice(index, index + 1_000))
          .onConflictDoNothing();
      }
      return rows.length;
    },

    /** Latest known row for each model, for the admin price screen. */
    async list(): Promise<ModelPrice[]> {
      const rows = await options.database
        .select()
        .from(modelPrices)
        .orderBy(
          modelPrices.provider,
          modelPrices.model,
          desc(modelPrices.effectiveFrom),
        );
      const seen = new Set<string>();
      const latest: ModelPrice[] = [];
      for (const row of rows) {
        const key = `${row.provider}\u0000${row.model}`;
        if (seen.has(key)) continue;
        seen.add(key);
        latest.push(asPrice(row));
      }
      return latest;
    },
  };
}

export type PriceStore = ReturnType<typeof createPriceStore>;

function validTokenCount(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

/**
 * Total prompt context size for one call.
 *
 * In Turno, `inputTokens` is the AI SDK total input count (plain + cacheRead + cacheWrite), so
 * `plainInput = max(0, inputTokens - cacheRead - cacheWrite)` and the total prompt context billed
 * is `plainInput + cacheRead + cacheWrite = max(inputTokens, cacheRead + cacheWrite)`.
 *
 * Returns `null` when the provider did not report enough input token data to know the context size.
 */
export function callContextTokens(usage: UsageTokenCounts): number | null {
  const input = validTokenCount(usage.inputTokens);
  if (input === null) return null;
  const cacheRead = validTokenCount(usage.cacheReadTokens) ?? 0;
  const cacheWrite = validTokenCount(usage.cacheWriteTokens) ?? 0;
  const total = Math.max(input, cacheRead + cacheWrite);
  return total > 0 ? total : null;
}

/**
 * Pick the highest context tier whose `size` is strictly exceeded by `contextTokens`, or `null`
 * when the base rate applies.
 */
export function selectContextTier(
  price: ModelPrice,
  contextTokens: number,
): ModelPriceTier | null {
  const tiers = normalizeStoredTiers(price.tiers);
  let matched: ModelPriceTier | null = null;
  for (const tier of tiers) {
    if (contextTokens > tier.size) matched = tier;
  }
  return matched;
}

/**
 * Price one model call, returning both the micro-dollar cost and the applied context tier (if any).
 *
 * Returns `null` (unpriced, never zero) when no billable tokens were reported, or when the model
 * has context-window tiers and the call does not report enough input tokens to pick a tier.
 */
export function priceCall(
  price: ModelPrice,
  usage: UsageTokenCounts,
): PricedCall | null {
  const contextTiers = normalizeStoredTiers(price.tiers);
  const rawInput = validTokenCount(usage.inputTokens);
  const rawOutput = validTokenCount(usage.outputTokens);
  const input = rawInput ?? 0;
  const output = rawOutput ?? 0;
  const cacheRead = validTokenCount(usage.cacheReadTokens) ?? 0;
  const cacheWrite = validTokenCount(usage.cacheWriteTokens) ?? 0;
  if (
    (contextTiers.length === 0 && input === 0 && output === 0) ||
    (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0)
  )
    return null;

  const contextTokens = callContextTokens(usage);
  if (contextTiers.length > 0 && contextTokens === null) {
    // A tiered model without known prompt context cannot safely assume the base rate.
    return null;
  }

  const tier =
    contextTiers.length > 0 && contextTokens !== null
      ? selectContextTier(price, contextTokens)
      : null;

  const rates = tier ?? price;
  const plainInput = Math.max(0, input - cacheRead - cacheWrite);
  const cacheReadPrice =
    rates.cacheReadMicroUsdPerMillion ?? rates.inputMicroUsdPerMillion;
  const cacheWritePrice =
    rates.cacheWriteMicroUsdPerMillion ?? rates.inputMicroUsdPerMillion;
  const cost = Math.round(
    (plainInput * rates.inputMicroUsdPerMillion +
      cacheRead * cacheReadPrice +
      cacheWrite * cacheWritePrice +
      output * rates.outputMicroUsdPerMillion) /
      1_000_000,
  );
  return { costMicroUsd: cost, tier, contextTokens };
}

/** Cost of one usage entry, in micro-dollars. Null when no price is known. */
export function costMicroUsd(
  price: ModelPrice,
  usage: UsageTokenCounts,
): number | null {
  return priceCall(price, usage)?.costMicroUsd ?? null;
}
