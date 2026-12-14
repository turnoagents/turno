import type { SkillLoadSource } from "@openbot/shared/skill-usage";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { ModelPriceTier } from "../../usage/prices";
import { agents, users } from "./core";

/**
 * What a model call cost, one row per model and run, and the daily rollup the panels read.
 *
 * MONEY IS MICRO-DOLLARS, AN INTEGER. A float column makes a sum of a thousand rows drift, and a
 * currency whose smallest unit is a cent cannot represent a call that costs a fraction of one. The
 * screen divides by one million; nothing else does.
 */
export const modelPrices = pgTable(
  "model_prices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    /** Micro-dollars per million tokens. */
    inputMicroUsdPerMillion: integer("input_micro_usd_per_million").notNull(),
    outputMicroUsdPerMillion: integer("output_micro_usd_per_million").notNull(),
    cacheReadMicroUsdPerMillion: integer("cache_read_micro_usd_per_million"),
    cacheWriteMicroUsdPerMillion: integer("cache_write_micro_usd_per_million"),
    /** Context-window pricing tiers (e.g. long-context rates above a token threshold). */
    tiers: jsonb("tiers").$type<ModelPriceTier[]>().notNull().default([]),
    /** `models.dev` or `admin`: an administrator's override wins for its effective date. */
    source: text("source").$type<"models.dev" | "admin">().notNull(),
    effectiveFrom: timestamp("effective_from", {
      withTimezone: true,
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("model_prices_lookup_idx").on(
      table.provider,
      table.model,
      table.effectiveFrom,
    ),
    uniqueIndex("model_prices_key_idx").on(
      table.provider,
      table.model,
      table.source,
      table.effectiveFrom,
    ),
  ],
);

export const modelCalls = pgTable(
  "model_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    agentId: text("agent_id").notNull(),
    threadId: text("thread_id"),
    runId: text("run_id"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    /** Whose credential paid: the person's, the company's, or a subscription plan. */
    source: text("source")
      .$type<"person_key" | "company_key" | "hermes_plan" | "unknown">()
      .notNull(),
    /** The pooled account that answered (model_accounts.id), kept after the account is removed. */
    accountId: uuid("account_id"),
    /** The account's label at the time of the call. Never a key. */
    accountLabel: text("account_label"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cacheReadTokens: integer("cache_read_tokens"),
    cacheWriteTokens: integer("cache_write_tokens"),
    reasoningTokens: integer("reasoning_tokens"),
    /** Null when no price was known; `priced: false` says the difference. */
    costMicroUsd: bigint("cost_micro_usd", { mode: "number" }),
    priceId: uuid("price_id"),
    fxE4: integer("fx_e4"),
    /** The day of the rate used above, so the panel can label the real. */
    fxDay: text("fx_day"),
    priced: boolean("priced").notNull().default(false),
    outcome: text("outcome")
      .$type<"ok" | "refused" | "error">()
      .notNull()
      .default("ok"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("model_calls_created_idx").on(table.createdAt),
    index("model_calls_agent_idx").on(table.agentId, table.createdAt),
    index("model_calls_user_idx").on(table.userId, table.createdAt),
    index("model_calls_model_idx").on(
      table.provider,
      table.model,
      table.createdAt,
    ),
  ],
);

/**
 * The rollup the panels read: one row per day, person, agent, provider, model and source.
 *
 * A sum over `model_calls` for a 24-month panel would read millions of rows; the rollup is one
 * upsert per run and keeps the panel cheap. It is rebuilt from the raw rows if a day is ever wrong.
 */
export const modelCostDaily = pgTable(
  "model_cost_daily",
  {
    day: text("day").notNull(), // YYYY-MM-DD, UTC
    userId: text("user_id").notNull().default(""),
    agentId: text("agent_id").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    source: text("source").notNull(),
    calls: integer("calls").notNull().default(0),
    inputTokens: bigint("input_tokens", { mode: "number" })
      .notNull()
      .default(0),
    outputTokens: bigint("output_tokens", { mode: "number" })
      .notNull()
      .default(0),
    cacheReadTokens: bigint("cache_read_tokens", { mode: "number" })
      .notNull()
      .default(0),
    cacheWriteTokens: bigint("cache_write_tokens", { mode: "number" })
      .notNull()
      .default(0),
    costMicroUsd: bigint("cost_micro_usd", { mode: "number" })
      .notNull()
      .default(0),
    costBrlMicro: bigint("cost_brl_micro", { mode: "number" })
      .notNull()
      .default(0),
    /** The rate day this row's real was computed with; absent when nothing was priced. */
    fxDay: text("fx_day"),
  },
  (table) => [
    primaryKey({
      columns: [
        table.day,
        table.userId,
        table.agentId,
        table.provider,
        table.model,
        table.source,
      ],
    }),
    index("model_cost_daily_agent_idx").on(table.agentId, table.day),
    index("model_cost_daily_user_idx").on(table.userId, table.day),
  ],
);

export const agentBudgets = pgTable("agent_budgets", {
  agentId: text("agent_id")
    .primaryKey()
    .references(() => agents.id, { onDelete: "cascade" }),
  /** Micro-dollars per month. Null means no limit; `enabled` says whether it is enforced. */
  monthlyLimitMicroUsd: bigint("monthly_limit_micro_usd", { mode: "number" }),
  /** The currency the admin typed (`usd` or `brl`), and the amount as typed, in micros. */
  limitCurrency: text("limit_currency")
    .$type<"usd" | "brl">()
    .notNull()
    .default("usd"),
  limitOriginalMicro: bigint("limit_original_micro", { mode: "number" }),
  /** The rate used to compute the USD cap, so the screen can show the pair it saved. */
  limitFxE4: integer("limit_fx_e4"),
  enabled: boolean("enabled").notNull().default(false),
  /**
   * Micro-dollars one run of this Bot may spend, checked before each model request. Null means no
   * per-run limit; `runLimitEnabled` says whether it is enforced. USD only: a run is short, and a
   * second currency would need a rate captured at its start to mean anything.
   */
  runLimitMicroUsd: bigint("run_limit_micro_usd", { mode: "number" }),
  runLimitEnabled: boolean("run_limit_enabled").notNull().default(false),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** The day's dollar rate, kept as 4 decimal places in an integer (5.4231 → 54231). */
export const fxRates = pgTable("fx_rates", {
  day: text("day").primaryKey(),
  brlPerUsdE4: integer("brl_per_usd_e4").notNull(),
  source: text("source").$type<"bcb" | "admin">().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Per-skill load counts and estimated tokens (#794).
 * Stores counts and metadata only — never the content of the skill that was read.
 */
export const skillUsageLoads = pgTable(
  "skill_usage_loads",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull(),
    threadId: text("thread_id"),
    runId: text("run_id"),
    slug: text("slug").notNull(),
    source: text("source").$type<SkillLoadSource>().notNull(),
    estimatedTokens: integer("estimated_tokens").notNull().default(0),
    loadedAt: timestamp("loaded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("skill_usage_loads_owner_loaded_idx").on(
      table.ownerUserId,
      table.loadedAt,
    ),
    index("skill_usage_loads_agent_loaded_idx").on(
      table.agentId,
      table.loadedAt,
    ),
    index("skill_usage_loads_slug_loaded_idx").on(table.slug, table.loadedAt),
    uniqueIndex("skill_usage_loads_run_slug_idx")
      .on(table.runId, table.slug)
      .where(sql`${table.runId} IS NOT NULL`),
    check(
      "skill_usage_loads_source_check",
      sql`${table.source} IN ('tool', 'shell', 'auto')`,
    ),
    check("skill_usage_loads_tokens_check", sql`${table.estimatedTokens} >= 0`),
  ],
);
