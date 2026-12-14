/**
 * Two-step verification for the account (#476).
 *
 * This is deliberately not Better Auth's `twoFactor` plugin. The plugin disables the factor with
 * no code (`two-factor/index.mjs` in 1.7.27), stores recovery codes reversibly, only challenges
 * the password sign-in paths, and has no replay record for step-up verification. The account door
 * here is one secret, one verifier, and every sensitive action is confirmed by the product's own
 * code. The tables are named as the approved design names them.
 *
 * NOTHING HERE IS EVER STORED IN THE CLEAR. The TOTP secret is sealed with the deployment secret
 * (`symmetricEncrypt`), recovery codes are SHA-256 hashes, and the emailed proof code is a hash.
 * A database dump is not a second factor.
 */

import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./core";
import { jsonb } from "./json";

/** The actions that may be confirmed by a code. The list is closed on purpose. */
export const TWO_FACTOR_ACTIONS = [
  "approve_device",
  "enable_remote",
  "rotate_key",
  "disable_2fa",
  "regenerate_recovery",
  "re_enroll",
] as const;

export type TwoFactorAction = (typeof TWO_FACTOR_ACTIONS)[number];

/**
 * One TOTP factor per account.
 *
 * A row with `enabledAt` null is an enrollment that has not been confirmed yet: the secret exists
 * so the person can scan it, and nothing is gated on it until `verify` succeeds. Re-enrolling over
 * a pending row replaces the secret.
 */
export const twoFactors = pgTable("two_factor", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** `symmetricEncrypt` envelope; the plaintext secret never reaches a column, a log or a response. */
  secretCiphertext: text("secret_ciphertext").notNull(),
  /** When the person proved a code. Null while the enrollment is pending. */
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * The account-wide failure budget.
 *
 * Only a request with a valid session can spend it, which is what keeps a third party from locking
 * an account by guessing codes at the sign-in door. Ten failures lock for fifteen minutes, the
 * same shape Better Auth uses for its own sign-in challenge.
 */
export const twoFactorAttempts = pgTable("two_factor_attempts", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  failures: integer("failures").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * The last TOTP step accepted for an account.
 *
 * RFC 6238 codes are valid for a window; without a record, the same six digits can be replayed
 * inside that window. The step is written with a single conditional upsert, so two requests racing
 * with the same code cannot both win.
 */
export const twoFactorReplays = pgTable("two_factor_replays", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** `floor(epochSeconds / 30)`, the TOTP counter. */
  lastStep: integer("last_step").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * A short-lived action challenge.
 *
 * The row binds the action to the device key shown on the screen and to a nonce. Consuming it is a
 * single conditional update, so two confirmations cannot both consume it. No ten-minute grant
 * exists: each sensitive action creates its own challenge.
 */
export const actionChallenges = pgTable(
  "action_challenges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    action: text("action").$type<TwoFactorAction>().notNull(),
    /** The computer key (or "account") the person saw when the action was asked for. */
    deviceKeyThumbprint: text("device_key_thumbprint").notNull(),
    nonce: text("nonce").notNull(),
    /** Only for a `re_enroll` challenge: the recovery code it is bound to, as a hash. */
    recoveryCodeHash: text("recovery_code_hash"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (table) => [
    index("action_challenges_user_action_idx").on(table.userId, table.action),
    index("action_challenges_expiry_idx").on(table.expiresAt),
  ],
);

/**
 * Hashed recovery codes. The plaintext leaves once, in the answer that regenerates them.
 *
 * A recovery code only re-enrolls the factor; it never approves a device and never turns remote
 * access on. One use is stamped atomically.
 */
export const recoveryCodes = pgTable(
  "recovery_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** SHA-256 hex of the normalized code. */
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("recovery_codes_user_idx").on(table.userId),
    uniqueIndex("recovery_codes_user_code_idx").on(
      table.userId,
      table.codeHash,
    ),
  ],
);

/**
 * The one-time code mailed to a passwordless account before a sensitive action.
 *
 * This is not a second factor and does not replace the TOTP: it is the reauthentication proof for
 * an account that has no password to confirm. Six digits, ten minutes, one use, hashed at rest.
 */
export const twoFactorEmailCodes = pgTable(
  "two_factor_email_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** `enroll_2fa` or one of `TWO_FACTOR_ACTIONS`, so a code cannot be spent elsewhere. */
    purpose: text("purpose").notNull(),
    codeHash: text("code_hash").notNull(),
    failures: integer("failures").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (table) => [
    index("two_factor_email_user_idx").on(table.userId, table.purpose),
  ],
);

export const twoFactorRateLimits = pgTable(
  "two_factor_rate_limits",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    failedAttempts: integer("failed_attempts").notNull().default(0),
    lockoutLevel: integer("lockout_level").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastFailedAt: timestamp("last_failed_at", { withTimezone: true }),
    lastIp: text("last_ip"),
    distinctIps: jsonb("distinct_ips").$type<string[]>().notNull().default([]),
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("two_factor_rate_limits_locked_until_idx").on(table.lockedUntil),
  ],
);
