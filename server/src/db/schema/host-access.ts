/**
 * The company's record of folders members gave their Bots (#551).
 *
 * A grant is a permission, so this table keeps who gave it, which Bot received it, what the folder
 * is called and when it started and ended. It deliberately has no path and no content: the real
 * path belongs to the desktop and reaches the server only in memory (`host-access/schema.ts`), as
 * decided in #206. The admin screen joins the live grant for the path while the member's computer is
 * connected; this row is what survives a restart, a backup and the desktop being closed.
 *
 * No foreign keys: this is a record, and removing a person or a Bot must not erase the proof that
 * the folder was given. The names are snapshots for the same reason.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export type HostAccessEndedReason =
  | "revoked"
  | "stopped"
  | "not_restored"
  | "member_removed"
  | "bot_deleted";

export const hostAccessGrants = pgTable(
  "host_access_grants",
  {
    /** The opaque id the desktop generated. The key to join the record and the live grant. */
    id: text("id").primaryKey(),
    /** The member who approved the folder. */
    ownerUserId: text("owner_user_id").notNull(),
    /** The member's name when they approved it, kept for a row whose person is later removed. */
    memberName: text("member_name").notNull(),
    /** The Bot that received the folder. */
    botId: text("bot_id").notNull(),
    /** The Bot's name when the folder was approved. */
    botName: text("bot_name").notNull(),
    /** The folder's name as the person sees it. Never the path, never the content. */
    displayName: text("display_name").notNull(),
    /** Whether the grant was approved with the possibility of writing (each write still asks). */
    writable: boolean("writable").notNull().default(false),
    grantedAt: timestamp("granted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** The last restore/use the desktop confirmed; null for a grant not seen since this row began. */
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** The member or admin who ended it. */
    revokedByUserId: text("revoked_by_user_id"),
    endedReason: text("ended_reason").$type<HostAccessEndedReason>(),
  },
  (table) => [
    /*
     * The admin's default list: current grants, newest first. A partial index keeps the history
     * rows (which grow forever) out of the index the screen reads on every load.
     */
    index("host_access_grants_live_idx")
      .on(table.grantedAt)
      .where(sql`${table.revokedAt} is null`),
    index("host_access_grants_owner_idx").on(
      table.ownerUserId,
      table.grantedAt,
    ),
    index("host_access_grants_bot_idx").on(table.botId),
    check(
      "host_access_grants_ended_reason_check",
      sql`${table.endedReason} is null or ${table.endedReason} in ('revoked', 'stopped', 'not_restored', 'member_removed', 'bot_deleted')`,
    ),
  ],
);
