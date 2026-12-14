import {
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  BindingTransport,
  DeliveryAccountStatus,
  DeliveryAccountTransport,
  DeliveryAudience,
  DeliveryKind,
  DeliveryMode,
  DeliveryScope,
  DeliveryState,
} from "../../delivery/types";
import { agents, channels, credentials, users } from "./core";

const at = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updated = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const scope = () => ({
  ownerUserId: text("owner_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  channelId: text("channel_id")
    .notNull()
    .references(() => channels.id, { onDelete: "cascade" }),
  agentId: text("agent_id")
    .notNull()
    .references(() => agents.id, { onDelete: "cascade" }),
  threadId: text("thread_id").notNull(),
});
/**
 * One outside account a conversation can be reached through: a Baileys WhatsApp session, a Meta
 * Cloud API phone number, or a Telegram bot. The secret lives in `credentials`; `config` holds only
 * what the screen may show (WABA id, Graph version, approved template names, risk acceptance).
 */
export const deliveryAccounts = pgTable(
  "delivery_accounts",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ownerType: text("owner_type").$type<"person" | "company">().notNull(),
    /** The responsible Bot. Null until the account is connected to one. */
    agentId: text("agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    transport: text("transport").$type<DeliveryAccountTransport>().notNull(),
    mode: text("mode").$type<DeliveryMode>().notNull(),
    /** Session id (Baileys), phone number id (Cloud) or bot id (Telegram). */
    externalId: text("external_id").notNull(),
    label: text("label").notNull(),
    credentialId: uuid("credential_id").references(() => credentials.id, {
      onDelete: "set null",
    }),
    config: jsonb("config")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: text("status")
      .$type<DeliveryAccountStatus>()
      .notNull()
      .default("pairing"),
    lastErrorCode: text("last_error_code"),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    createdAt: at(),
    updatedAt: updated(),
  },
  (t) => [
    uniqueIndex("delivery_account_external_idx").on(t.transport, t.externalId),
    index("delivery_accounts_owner_idx").on(t.ownerUserId),
    index("delivery_accounts_status_idx").on(t.status),
  ],
);
/**
 * One outside person or customer on an account. Consent, the 24-hour window, the last text and the
 * rate counters live here so the guards do not have to infer them from the conversation.
 */
export const deliveryContacts = pgTable(
  "delivery_contacts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => deliveryAccounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Canonical E.164 (WhatsApp) or chat id (Telegram). */
    address: text("address").notNull(),
    /** LID/remoteJidAlt or username, so a reply from the old identity still matches. */
    addressAlt: text("address_alt"),
    displayName: text("display_name"),
    firstInboundAt: timestamp("first_inbound_at", { withTimezone: true }),
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),
    lastOutboundAt: timestamp("last_outbound_at", { withTimezone: true }),
    lastTextHash: text("last_text_hash"),
    lastTextAt: timestamp("last_text_at", { withTimezone: true }),
    /** Personal mode: this number proved it belongs to the account owner. */
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    optedOutAt: timestamp("opted_out_at", { withTimezone: true }),
    optInSource: text("opt_in_source").$type<
      "inbound" | "admin" | "template"
    >(),
    createdAt: at(),
    updatedAt: updated(),
  },
  (t) => [
    uniqueIndex("delivery_contact_address_idx").on(t.accountId, t.address),
    index("delivery_contacts_owner_idx").on(t.ownerUserId, t.verifiedAt),
    index("delivery_contacts_inbound_idx").on(t.accountId, t.lastInboundAt),
    index("delivery_contacts_optout_idx").on(t.accountId, t.optedOutAt),
  ],
);
export const deliveryBindings = pgTable(
  "delivery_bindings",
  {
    id: text("id").primaryKey(),
    ...scope(),
    transport: text("transport").$type<BindingTransport>().notNull(),
    identity: text("identity").notNull(),
    realm: text("realm").notNull(),
    address: text("address").notNull(),
    /** The account that carries this binding; null on rows made before accounts existed. */
    accountId: text("account_id").references(() => deliveryAccounts.id, {
      onDelete: "set null",
    }),
    /** Owner conversations and customer conversations are notified differently. */
    audience: text("audience")
      .$type<DeliveryAudience>()
      .notNull()
      .default("owner"),
    mentionId: text("mention_id"),
    enabled: boolean("enabled").notNull().default(true),
    /**
     * When an SMS recipient replied STOP (Twilio Advanced Opt-Out); null while they may be texted.
     * Separate from `enabled`: the person stays connected and START clears it.
     */
    optedOutAt: timestamp("opted_out_at", { withTimezone: true }),
    createdAt: at(),
  },
  (t) => [
    uniqueIndex("delivery_binding_identity_idx").on(
      t.transport,
      t.realm,
      t.identity,
    ),
    index("delivery_bindings_owner_idx").on(t.ownerUserId),
    index("delivery_bindings_account_idx").on(t.accountId),
  ],
);
export const deliveryChallenges = pgTable("delivery_challenges", {
  id: text("id").primaryKey(),
  ...scope(),
  transport: text("transport").$type<BindingTransport>().notNull(),
  accountId: text("account_id").references(() => deliveryAccounts.id, {
    onDelete: "cascade",
  }),
  address: text("address"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: at(),
});
export const pushDevices = pgTable(
  "push_devices",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    projectId: text("project_id").notNull(),
    platform: text("platform").$type<"ios" | "android">().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: at(),
  },
  (t) => [index("push_devices_owner_idx").on(t.ownerUserId)],
);
/**
 * One browser's Web Push subscription.
 *
 * The browser hands these values to us, not the other way round: `endpoint` is the push service's
 * URL for this browser and `p256dh`/`auth` are the keys the browser generated for the subscription.
 * None of them is a secret we chose, so they live here rather than in the credentials vault; the
 * endpoint is unique because the same browser subscribed twice is one subscription, not two.
 *
 * A person may have several: one per browser profile or installed app. They are removed when the
 * push service answers 404 or 410, which is the only reliable way to learn that a browser is gone.
 */
export const webPushSubscriptions = pgTable(
  "web_push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: at(),
    updatedAt: updated(),
  },
  (t) => [index("web_push_subscriptions_owner_idx").on(t.ownerUserId)],
);
export const deliveryInbox = pgTable(
  "delivery_inbox",
  {
    id: text("id").primaryKey(),
    ...scope(),
    bindingId: text("binding_id"),
    accountId: text("account_id").references(() => deliveryAccounts.id, {
      onDelete: "set null",
    }),
    contactId: text("contact_id").references(() => deliveryContacts.id, {
      onDelete: "set null",
    }),
    source: text("source").$type<BindingTransport | "native">().notNull(),
    realm: text("realm").notNull(),
    externalId: text("external_id").notNull(),
    text: text("text").notNull(),
    state: text("state").$type<DeliveryState>().notNull().default("queued"),
    error: text("error"),
    createdAt: at(),
  },
  (t) => [
    uniqueIndex("delivery_inbox_dedupe_idx").on(
      t.source,
      t.realm,
      t.externalId,
    ),
    index("delivery_inbox_owner_idx").on(t.ownerUserId, t.createdAt),
    index("delivery_inbox_account_idx").on(t.accountId, t.createdAt),
  ],
);
export const deliveryOutbox = pgTable(
  "delivery_outbox",
  {
    id: text("id").primaryKey(),
    ...scope(),
    dedupeKey: text("dedupe_key").notNull().unique(),
    bindingId: text("binding_id"),
    deviceId: text("device_id"),
    /** A browser subscription, where `deviceId` is the native app's token. */
    webSubscriptionId: text("web_subscription_id"),
    accountId: text("account_id").references(() => deliveryAccounts.id, {
      onDelete: "set null",
    }),
    contactId: text("contact_id").references(() => deliveryContacts.id, {
      onDelete: "set null",
    }),
    transport: text("transport").$type<BindingTransport | "push">().notNull(),
    text: text("text").notNull(),
    kind: text("kind").$type<DeliveryKind>().notNull(),
    requestId: text("request_id"),
    /** SHA-256 of the normalized text; null on rows made before the guards existed. */
    textHash: text("text_hash"),
    /** Stable code of the guard that refused it. */
    errorCode: text("error_code"),
    /** Cloud API template name/language/components; never a secret. */
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    guardCheckedAt: timestamp("guard_checked_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    state: text("state").$type<DeliveryState>().notNull().default("queued"),
    providerId: text("provider_id"),
    error: text("error"),
    createdAt: at(),
  },
  (t) => [
    index("delivery_outbox_owner_idx").on(t.ownerUserId, t.createdAt),
    index("delivery_outbox_provider_idx").on(t.transport, t.providerId),
    index("delivery_outbox_account_idx").on(t.accountId, t.createdAt),
    index("delivery_outbox_contact_idx").on(t.contactId, t.createdAt),
    index("delivery_outbox_guard_idx").on(
      t.accountId,
      t.contactId,
      t.guardCheckedAt,
    ),
    index("delivery_outbox_hash_idx").on(t.accountId, t.textHash, t.createdAt),
  ],
);
// Stored scope is intentionally canonical; requests cannot supply a different thread when confirming.
export type DeliveryChallenge = DeliveryScope & {
  id: string;
  transport: BindingTransport;
  accountId: string | null;
  address: string | null;
};
