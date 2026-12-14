import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, users } from "./core";
import { jsonb } from "./json";

/**
 * The model one person runs their Bots on, when they brought their own key.
 *
 * Absent means "use the installation's model and key". A row is a choice, never a copy of the
 * deployment's: the fallback is resolved at run time so an administrator changing the deployment's
 * model changes it for everybody who has not chosen one.
 *
 * The key itself is not here. It lives in `credentials`, encrypted, under
 * `kind=model, provider=<provider>, key_id=user:<user_id>`, and this row only says which provider
 * and model the person chose. Deleting the row revokes that credential.
 */
export const userModelSettings = pgTable(
  "user_model_settings",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    /** `openai` or `anthropic`: the two providers the runtime can drive with a key per run. */
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // One row per person is the primary key; this index serves the "who chose this provider"
    // question an operator asks when a deployment-wide key is rotated.
    index("user_model_settings_provider_idx").on(table.provider),
  ],
);

/** Model-account metadata only; the Hermes pool owns all secret material. */
export const modelAccounts = pgTable(
  "model_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerType: text("owner_type").$type<"person" | "company">().notNull(),
    ownerUserId: text("owner_user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    provider: text("provider").notNull(),
    label: text("label").notNull(),
    kind: text("kind").$type<"api_key" | "subscription">().notNull(),
    poolEntryId: text("pool_entry_id").notNull(),
    priority: integer("priority").notNull(),
    /** False when toggled off without deleting the account or its credentials (#715). */
    enabled: boolean("enabled").notNull().default(true),
    status: text("status").notNull().default("ok"),
    lastError: text("last_error"),
    /** Provider appeal link when an account is marked restricted/on-hold (#715). */
    appealUrl: text("appeal_url"),
    /** For subscription rows: the sign-in e-mail shown to the owner. Never a secret. */
    accountIdentifier: text("account_identifier"),
    /** The last plan-quota answer for this account (windows only; no credential, no raw body). */
    quotaSnapshot: jsonb("quota_snapshot").$type<Record<string, unknown>>(),
    quotaFetchedAt: timestamp("quota_fetched_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "model_accounts_owner_check",
      sql`(${table.ownerType} = 'person' AND ${table.ownerUserId} IS NOT NULL) OR (${table.ownerType} = 'company' AND ${table.ownerUserId} IS NULL)`,
    ),
    check(
      "model_accounts_kind_check",
      sql`${table.kind} IN ('api_key', 'subscription')`,
    ),
    index("model_accounts_person_idx").on(table.ownerUserId, table.provider),
    uniqueIndex("model_accounts_pool_person_idx")
      .on(table.ownerUserId, table.provider, table.poolEntryId)
      .where(sql`${table.ownerType} = 'person'`),
    uniqueIndex("model_accounts_pool_company_idx")
      .on(table.provider, table.poolEntryId)
      .where(sql`${table.ownerType} = 'company'`),
  ],
);

/**
 * The model one agent runs on, and the models it falls back to, set on its panel.
 *
 * Absent means "no choice for this agent": the run uses the person's pick, the person's default
 * and then the installation's, in that order (`channels/model-choice.ts`). `model` is the agent's
 * primary `{provider, model, accountId?, effort?}`; `fallback` is `{policy, order}` where `policy` is
 * `ask` (confirm in the conversation first) or `auto` (try the next one by itself). Both are checked
 * against the actor's catalogue when they are saved and again when they are used.
 */
export const agentModelSettings = pgTable("agent_model_settings", {
  agentId: text("agent_id")
    .primaryKey()
    .references(() => agents.id, { onDelete: "cascade" }),
  model: jsonb("model").$type<AgentModelPick | null>(),
  fallback: jsonb("fallback").$type<AgentFallbackChain | null>(),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** Kept with the table so the schema file has no import from the agents module. */
export type AgentModelPick = {
  provider: string;
  model: string;
  accountId?: string | null;
  effort?: string | null;
};

export type AgentFallbackChain = {
  policy: "ask" | "auto";
  order: {
    provider: string;
    model: string;
    accountId?: string | null;
    /** The effort that model thinks at, one its catalogue entry lists. Absent: its own default. */
    reasoningEffort?: string | null;
  }[];
  /** Optional pace-based rotation across eligible accounts (#715). Absent means no rotation. */
  rotation?: "none" | "pace";
  /**
   * The reserve this agent is on until a provider's window resets (#609). Kept beside the fallback
   * list, in the same JSON column, so it survives a restart without another table. The panel's save
   * replaces the list and clears this marker.
   */
  reserve?: AgentReserveState | null;
};

/** The reserve account an agent is held on until `until`, when the own account reset. */
export type AgentReserveState = {
  provider: string;
  model: string;
  accountId: string | null;
  effort?: string | null;
  label?: string;
  accountLabel?: string;
  /** The primary account that hit its limit and triggered the switch (#609). */
  fromAccountId?: string | null;
  fromAccountLabel?: string;
  fromModel?: string;
  /** ISO instant when the switch to the reserve happened (#609). */
  switchedAt?: string;
  /** ISO instant the blocked window resets. */
  until: string;
  /** The refusal that started the reservation. */
  reason: string;
  /** The provider's own words, shown to the person. */
  message?: string;
  /** Sanitized provider error message shown on the accounts screen (#609). */
  providerError?: string;
  /** Which quota window blocked, when known (`session`, `week`, `month`). */
  window?: string | null;
};

/** The three ways a pool can hand out its accounts. */
export type AccountStrategy = "fill_first" | "round_robin" | "least_used";

/** The list is closed because it is written to the pool and read by the runtime. */
export const ACCOUNT_STRATEGIES: readonly AccountStrategy[] = [
  "fill_first",
  "round_robin",
  "least_used",
];

/**
 * The strategy a person chose for one provider's pool.
 *
 * THE POOL HAS A DEFAULT, AND A DEFAULT IS NOT A CHOICE. Hermes answers `fill_first` for every pool,
 * so the server could not tell "the person chose fill_first" from "nobody has chosen yet" — and the
 * app had to keep that bit in the browser. A row here is the choice; no row is "not chosen", which
 * the API reports as `null`. The runtime is unchanged: no row means no strategy is sent to the pool,
 * and Hermes keeps behaving as `fill_first`.
 *
 * `scope_key` is `person:<user id>` or `company`, so the unique index works for both scopes without
 * a nullable column in its key. `owner_user_id` exists only to follow the person: deleting them
 * deletes their choices.
 */
export const modelAccountStrategies = pgTable(
  "model_account_strategies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scopeKey: text("scope_key").notNull(),
    ownerUserId: text("owner_user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    provider: text("provider").notNull(),
    strategy: text("strategy").$type<AccountStrategy>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "model_account_strategies_strategy_check",
      sql`${table.strategy} IN ('fill_first', 'round_robin', 'least_used')`,
    ),
    uniqueIndex("model_account_strategies_scope_provider_idx").on(
      table.scopeKey,
      table.provider,
    ),
  ],
);
