/**
 * The Macs and PCs one person has registered as their own computer (#389, etapa 1).
 *
 * THE ACCOUNT IS THE IDENTITY AND THE COMPUTER IS A PLACE. `account_servers` (#392) already models
 * "a place where a Turno runs, with a token kept as a hash and a heartbeat". This table is the same
 * shape for the other half of the same idea: one device that belongs to one person, that the server
 * may use as a computer for that person's conversations — never another member's device.
 *
 * NOTHING HERE IS EVER STORED IN THE CLEAR. The token is returned once, in the answer that mints it,
 * and only its SHA-256 is kept: a leaked row is worthless, and revoking is stamping the row.
 *
 * NO ORGANIZATION, NO DISABLED FLAG. The first draft carried both because the review asked for
 * them; the Turno's database has neither (there is one directory, and `users` has no disabled
 * column), so a column here would be a value nothing can check. The list this feature is gated by
 * is a list of USER ids, checked on every route and on the socket.
 *
 * A REGISTRATION IS NOT A PERMISSION. `confirmed_at` is what the Mac's own app will set (etapa 2),
 * and only a confirmed device may serve a run. The web registration is the list entry; the app is
 * the consent.
 */

import { sql } from "drizzle-orm";
import {
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./core";

/** What a device runs, which decides what the computer screen may offer for it. */
export type ComputerDevicePlatform = "macos" | "windows" | "linux";

export const computerDevices = pgTable(
  "computer_devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The person this Mac belongs to. Every run it serves is this person's, and nobody else's. */
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** What the person calls it. */
    label: text("name").notNull(),
    platform: text("platform").$type<ComputerDevicePlatform>().notNull(),
    /**
     * The SHA-256 of the device's token. The token itself is returned once, when it is minted, and
     * never stored: revoking is stamping this row, and the next heartbeat gets 4401.
     */
    tokenHash: text("token_hash").notNull(),
    /**
     * When the app on that Mac confirmed the registration, or null while only the web knows of it.
     *
     * A row without this is a place the person named, not a computer that may be used (etapa 2).
     */
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    /** The last heartbeat. Written at most once a minute per device (`store.heartbeat`). */
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /**
     * When this registration stops being valid, counted from `created_at` and not extended by use:
     * 180 days is the ceiling the review asked for, so a device that is never re-registered leaves.
     */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Set when the person revokes it. Kept so a later heartbeat can answer 4401 and not 404. */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("computer_devices_user_idx").on(table.userId),
    uniqueIndex("computer_devices_token_idx").on(table.tokenHash),
    /*
     * PARTIAL, so a revoked name can be used again. A plain unique index over (user, name) made the
     * name of a revoked device unusable forever: `register` found the revoked row, answered no
     * token, and the insert then violated the index (found in review, ponto 6). Only the live rows
     * are unique now.
     */
    uniqueIndex("computer_devices_user_label_idx")
      .on(table.userId, table.label)
      .where(sql`${table.revokedAt} is null`),
  ],
);
