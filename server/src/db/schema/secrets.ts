import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./core";
import { jsonb } from "./json";

/**
 * A secret a person saved for their Bots, and the request a Bot made for one.
 *
 * WHY NOT `credentials`. That table is the DEPLOYMENT's vault: its unique index is
 * `(kind, provider, key_id)` and it has no owner, because a model key or an OAuth client belongs to
 * the installation rather than to anybody. A secret here belongs to a PERSON, and may be narrowed to
 * one of their Bots; putting that in `credentials` would mean inventing a kind that mixes two
 * meanings and hiding the owner inside `key_id`. The cryptography is the same one — the value is the
 * AES-GCM envelope of `credentials.ts`, under the deployment's KEY_ENCRYPTION_KEY, with `key_id`
 * recorded so a rotation can still read old rows.
 *
 * NEITHER TABLE EVER HOLDS A PLAINTEXT VALUE. The value arrives from a form, is encrypted in the
 * request that receives it, and never comes back out of a route: the list says the name, the title
 * and the scope, and nothing else. A Bot is handed a file path, never the value.
 */
export const secrets = pgTable(
  "secrets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /**
     * Null means every Bot of this person. Set means this one only.
     *
     * The narrow scope wins over the wide one when a Bot asks for a name both have: otherwise "only
     * this Bot" would mean nothing.
     */
    agentId: text("agent_id"),
    /** The environment-variable name the command reads: `STRIPE_API_KEY`. */
    name: text("name").notNull(),
    /** For the person: what this is for. Never a value, never a hint at one. */
    title: text("title").notNull(),
    encryptedValue: text("encrypted_value").notNull(),
    /** Which key encrypted this row, so a rotated KEY_ENCRYPTION_KEY still reads it. */
    keyId: text("key_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** When the Bot last used it, for the list's "sem uso desde…". Null until the first use. */
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    /*
     * One live secret per (owner, scope, name). COALESCE because Postgres does not consider two
     * NULLs equal in a unique index, so a person-scoped row and a bot-scoped row with the same name
     * would otherwise collide — and they are meant to coexist.
     */
    uniqueIndex("secrets_live_idx")
      .on(t.ownerUserId, sql`COALESCE(${t.agentId}, '')`, t.name)
      .where(sql`${t.revokedAt} IS NULL`),
    index("secrets_owner_idx").on(t.ownerUserId),
    check("secrets_name_check", sql`${t.name} ~ '^[A-Z][A-Z0-9_]{1,63}$'`),
  ],
);

export type SecretStatus =
  | "pending"
  | "saved"
  | "skipped"
  | "expired"
  | "superseded";

/**
 * A Bot asking its owner for a secret.
 *
 * The row holds no value at any point: the form posts to a route of its own, the server encrypts the
 * value straight into `secrets`, and only the outcome is written here. `continuation` is the
 * interrupted headless turn, the same shape an approval keeps, so the turn resumes with the path
 * once the person has answered — never with the secret.
 */
export const secretRequests = pgTable(
  "secret_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: text("bot_id").notNull(),
    threadId: text("thread_id"),
    name: text("name").notNull(),
    title: text("title").notNull(),
    /** `person` (every Bot of this person) or `agent` (this one only). */
    scope: text("scope").$type<"person" | "agent">().notNull(),
    status: text("status").$type<SecretStatus>().notNull().default("pending"),
    toolCallId: text("tool_call_id"),
    /** The interrupted turn, as `approvals/types.ts` parses it. Carries the conversation, not a value. */
    continuation: jsonb("continuation"),
    /** The secret that answered this request, once saved. */
    secretId: uuid("secret_id"),
    /**
     * Where the value was written for the run, once saved.
     *
     * The path names a file that exists for the length of one task, so it is not history to keep: it
     * is what the card hands back to the model that asked. Cleared with the request's expiry, and never
     * carries the value.
     */
    filePath: text("file_path"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    index("secret_requests_owner_idx").on(t.ownerUserId, t.status),
    check(
      "secret_requests_status_check",
      sql`${t.status} IN ('pending', 'saved', 'skipped', 'expired', 'superseded')`,
    ),
    check(
      "secret_requests_scope_check",
      sql`${t.scope} IN ('person', 'agent')`,
    ),
    /*
     * One open request per (owner, Bot, name): asking again for a name that is already on screen
     * supersedes the first card instead of drawing two that would fight for the same saved secret.
     */
    uniqueIndex("secret_requests_open_idx")
      .on(t.ownerUserId, t.botId, t.name)
      .where(sql`${t.status} = 'pending'`),
  ],
);
