/**
 * The servers one account has connected to it (#392).
 *
 * THE ACCOUNT IS THE IDENTITY AND THE SERVERS ARE PLACES. Each server is somewhere a Turno runs: a
 * person's own VPS, or a hosted one. The account keeps the list; the data of each workspace stays on
 * its own server. Nothing here stores a claim's or a server's secret in the clear: only the SHA-256
 * of each, which is what makes a leaked row worthless.
 *
 * `account_servers` is the directory the "Servidores" menu reads. `server_claims` is the one-time
 * code that lets a freshly installed server join the account, and it is deleted by age.
 */
import {
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./core";

/**
 * How a server is reached, which decides what the screen says about it.
 *
 * `this-computer` is the app itself and never lands in this table: the screen already knows it. It
 * is named here so the three kinds are written once, in the place that documents them.
 */
export type AccountServerKind = "other" | "hosted";

export const accountServers = pgTable(
  "account_servers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** What the person calls it, or the host it was registered with. */
    name: text("name").notNull(),
    /** Its public URL, normalised: scheme and host, no trailing slash. */
    address: text("address").notNull(),
    kind: text("kind").$type<AccountServerKind>().notNull().default("other"),
    /** The Turno version the server reported when it registered, when it did. */
    version: text("version"),
    /**
     * The SHA-256 of the server's own token, the secret that lets it send a heartbeat. Only the
     * hash is kept: the token is shown once, in the registration answer.
     */
    tokenHash: text("token_hash").notNull(),
    /** The last time the server said it was alive, by registration or by heartbeat. */
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("account_servers_owner_idx").on(table.ownerUserId),
    // The same address twice in one account would be two rows for one place.
    uniqueIndex("account_servers_owner_address_idx").on(
      table.ownerUserId,
      table.address,
    ),
  ],
);

export const serverClaims = pgTable(
  "server_claims",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** A name the person chose for the server before it existed, when they did. */
    name: text("name"),
    /**
     * SHA-256 of the claim's text. The text itself is returned once, when the claim is made, and is
     * never stored: nothing can recover it, not even this deployment.
     */
    claimHash: text("claim_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** When the claim was spent, or null while it can still be used. */
    usedAt: timestamp("used_at", { withTimezone: true }),
    /** The server the claim created, once it has. */
    serverId: uuid("server_id").references(() => accountServers.id, {
      onDelete: "set null",
    }),
    /** Current installer phase reported by install-server.sh (#103). */
    progressStep: text("progress_step"),
    /** When the installer last reported progress or failure (#103). */
    progressUpdatedAt: timestamp("progress_updated_at", { withTimezone: true }),
    /** Machine-readable failure code reported by install-server.sh (#103). */
    failedCode: text("failed_code"),
    /** Sanitized short failure message shown to the user (#103). */
    failedMessage: text("failed_message"),
    /** When the installer reported a terminal failure (#103). */
    failedAt: timestamp("failed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("server_claims_hash_idx").on(table.claimHash),
    index("server_claims_owner_idx").on(table.ownerUserId, table.createdAt),
  ],
);

/**
 * Pinned SSH host key fingerprints per `(ownerUserId, host, port)` (#815).
 * First connection pins the key; any subsequent mismatch refuses until explicitly reset.
 */
export const serverSshHostKeys = pgTable(
  "server_ssh_host_keys",
  {
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    host: text("host").notNull(),
    port: integer("port").notNull(),
    fingerprint: text("fingerprint").notNull(),
    knownHostLine: text("known_host_line").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.ownerUserId, table.host, table.port] }),
  ],
);
