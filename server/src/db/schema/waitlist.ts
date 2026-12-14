import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * One submission from the site's waitlist forms (`#150`).
 *
 * No credential, no session, no analytics: the row is what the person typed and nothing else. The
 * IP is not stored; the rate limit lives in the process, so the table cannot become a location log.
 */
export const waitlistEntries = pgTable(
  "waitlist_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    origin: text("origin").notNull(),
    email: text("email"),
    company: text("company"),
    name: text("name"),
    contact: text("contact"),
    size: text("size"),
    routine: text("routine"),
    whereRuns: text("where_runs"),
    /**
     * The language the person chose on the site form: `pt-BR` or `en`. Null for the older forms,
     * which never asked, and for entries added before this column existed. The invitation email
     * uses it; the admin screen shows the row without translating anything.
     */
    locale: text("locale"),
    /*
     * THE SECOND STEP (#615). All six are optional and typed by clicks; nothing here is required,
     * and an entry completed by the site's first step alone keeps them null. The slugs are checked
     * against the closed lists in `shared/waitlist-profile.ts` before they reach this table, and the
     * admin screen translates them — what is stored is the slug, never a sentence.
     */
    /** `so-eu`, `equipe-2-10`, `empresa-11-50`, `mais-50`. */
    profile: text("profile"),
    /** `engenharia`, `marketing`, `vendas`, `atendimento`, `financas`, `operacoes`, `outra`. */
    area: text("area"),
    /** Up to three of the site's case slugs. */
    objectives: text("objectives").array(),
    /** `chatgpt`, `claude`, `gemini`, `nenhuma`, `outra`. */
    aiTools: text("ai_tools").array(),
    /** `linkedin`, `x`, `indicacao`, `outro`. */
    channel: text("channel"),
    /** The free field, at most 500 characters. */
    note: text("note"),
    /*
     * The campaign the site sent, on either step. Kept per entry rather than per visit: the table
     * has no visits, and an entry is the only thing this deployment knows about a person.
     */
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    /** The campaign line's own id, `li-01-manifesto` (#615): which post brought the person. */
    utmContent: text("utm_content"),
    /** When the optional second step was answered; null for an entry that only signed up. */
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("waitlist_entries_created_idx").on(table.createdAt)],
);

/**
 * The single-use link that completes one entry (#615).
 *
 * THE TOKEN IS NEVER STORED. What is here is the SHA-256 of a 32-byte random value, so a copy of
 * this table is not a set of working links; the token itself exists only in the response to the
 * first step and in the browser that receives it.
 *
 * One row per issue, and `usedAt` is set in the same transaction that writes the profile: a link
 * that was already spent answers the same 410 as one that never existed, and a second use cannot
 * write twice. A row outlives neither its entry nor its expiry, and the entry keeps the fields.
 */
export const waitlistTokens = pgTable(
  "waitlist_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    entryId: uuid("entry_id")
      .notNull()
      .references(() => waitlistEntries.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("waitlist_tokens_entry_idx").on(table.entryId)],
);
