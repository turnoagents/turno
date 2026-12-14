import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type {
  ActionKind,
  ActionKindPolicy,
  ApprovalAction,
  ApprovalDecision,
  ApprovalLeft,
  ApprovalMode,
  ApprovalUndoFile,
  ApprovalUndoState,
  HostCommandPolicy,
  HostCommandPreference,
  RuleBehaviour,
} from "../../approvals/types";
import { users } from "./core";
import { jsonb } from "./json";
export const approvalPreferences = pgTable(
  "approval_preferences",
  {
    ownerUserId: text("owner_user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    /**
     * The mode the gate applies (#627). `auto` lets ordinary work through and stops only at a fixed
     * floor; `manual` asks the first time and remembers the conversation's answer.
     */
    mode: text("mode").$type<ApprovalMode>().notNull().default("auto"),
    /** Per-agent choices (#645), keyed by Bot id. Absent falls back to `mode`. */
    agentModes: jsonb("agent_modes")
      .$type<Record<string, ApprovalMode>>()
      .notNull()
      .default({}),
    /**
     * Legacy mirrors, kept only for an older client and for the migration: `enabled` is true when
     * the mode is manual, `auto_review` when it is auto. Never read by the gate.
     */
    enabled: boolean("enabled").notNull().default(false),
    autoReview: boolean("auto_review").notNull().default(false),
    /**
     * Commands on this person's own computer: follow the mode, or never. The desktop only ever
     * receives `ask`/`allow`/`never`; `follow` is resolved here with the mode and the admin's cap.
     */
    hostCommands: text("host_commands")
      .$type<HostCommandPreference>()
      .notNull()
      .default("follow"),
  },
  (table) => [
    check(
      "approval_preferences_mode_check",
      sql`${table.mode} IN ('auto', 'manual', 'full')`,
    ),
    check(
      "approval_preferences_host_commands_check",
      sql`${table.hostCommands} IN ('follow', 'never')`,
    ),
  ],
);

/**
 * An Auto deletion that can be put back (#627). The conversation's "Apagou · Desfazer" must
 * survive a server restart, which on the Mac happens on every update, so the undo lives here and
 * not in the broker's memory. `files` is what the desktop reported: each origin and the path the
 * Trash gave it. The desktop still performs the restore; this row is what tells a restarted
 * server which files to ask it to put back.
 */
export const approvalUndos = pgTable(
  "approval_undos",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: text("bot_id").notNull(),
    threadId: text("thread_id"),
    /** The names the person sees, as the command named them. */
    label: text("label").notNull(),
    files: jsonb("files").$type<ApprovalUndoFile[]>().notNull().default([]),
    state: text("state")
      .$type<ApprovalUndoState>()
      .notNull()
      .default("available"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("approval_undos_owner_idx").on(table.ownerUserId, table.createdAt),
    check(
      "approval_undos_state_check",
      sql`${table.state} IN ('available', 'restoring', 'restored', 'gone')`,
    ),
  ],
);

/**
 * One action type the reviewer already said "ok" to, in one conversation and for one Bot (#627
 * r3). It is a cache, not a permission: the gate reads it only for an app/site action that no
 * floor and no rule decided, and never in Manual. `signature` is built from structured fields
 * only; `label` is what "Permitido nesta conversa" shows.
 */
export const approvalReviewerChecks = pgTable(
  "approval_reviewer_checks",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    threadId: text("thread_id").notNull(),
    botId: text("bot_id").notNull(),
    toolRef: text("tool_ref").notNull(),
    effect: text("effect").notNull(),
    scope: text("scope").notNull(),
    kind: text("kind").$type<ActionKind>(),
    /** The stable class: bot, conversation, tool, app, effect, kind and target class. */
    signature: text("signature").notNull(),
    label: text("label").notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("approval_reviewer_checks_thread_signature_idx").on(
      table.ownerUserId,
      table.threadId,
      table.signature,
    ),
    index("approval_reviewer_checks_owner_idx").on(
      table.ownerUserId,
      table.lastUsedAt,
    ),
    check(
      "approval_reviewer_checks_kind_check",
      sql`${table.kind} IS NULL OR ${table.kind} IN ('deleting', 'sending', 'sharing', 'publishing', 'payments', 'credentials', 'security_settings')`,
    ),
  ],
);

/**
 * The deployment's own approval settings, one row keyed `team`. Absent means every default below.
 *
 * `hostCommandsCap` is the most permissive host-command policy any member may hold; a member's own
 * stricter setting still applies. `customRulesEnabled` false means personal rules are kept but do not
 * apply, which is how a workspace switches custom rules off. Team rules and safety still apply.
 */
export const approvalTeamSettings = pgTable(
  "approval_team_settings",
  {
    id: text("id").primaryKey(),
    enforceAutoReview: boolean("enforce_auto_review").notNull().default(false),
    customRulesEnabled: boolean("custom_rules_enabled").notNull().default(true),
    hostCommandsCap: text("host_commands_cap")
      .$type<HostCommandPolicy>()
      .notNull()
      .default("allow"),
    /** The most permissive per-agent mode; an admin can forbid full access (#645). */
    modeCap: text("mode_cap").$type<ApprovalMode>().notNull().default("full"),
    /**
     * The kinds of action the admin closed: `ask` asks every time with Allow once and Deny only,
     * `hand_off` leaves it to the person. A kind not named is open (see approvals/policy.ts).
     */
    actionKinds: jsonb("action_kinds")
      .$type<Partial<Record<ActionKind, ActionKindPolicy>>>()
      .notNull()
      .default({}),
    /**
     * What the admin told auto-review, in their own words. Added to the reviewer's prompt in a section
     * of its own, below the built-in safety requirements, which it never changes (approvals/policy.ts,
     * `reviewPrompt`). Null is none. Read only by the gate and the admin's screen, never by members.
     */
    reviewerGuidance: text("reviewer_guidance"),
    updatedBy: text("updated_by").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "approval_team_settings_host_commands_cap_check",
      sql`${table.hostCommandsCap} IN ('ask', 'allow', 'never')`,
    ),
    check(
      "approval_team_settings_mode_cap_check",
      sql`${table.modeCap} IN ('auto', 'manual', 'full')`,
    ),
  ],
);
export const approvalRequests = pgTable(
  "approval_requests",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    runId: text("run_id").notNull(),
    toolCallId: text("tool_call_id").notNull(),
    actionDigest: text("action_digest").notNull(),
    action: jsonb("action").$type<ApprovalAction>().notNull(),
    status: text("status")
      .$type<
        "pending" | "approved" | "denied" | "consumed" | "completed" | "blocked"
      >()
      .notNull()
      .default("pending"),
    decision: text("decision").$type<ApprovalDecision>(),
    result: jsonb("result").$type<{ content: string; error?: string }>(),
    /**
     * What came of a decided action whose conversation could not be carried on: whether it was
     * done, the sentence the card shows, and the answer the Bot never received.
     */
    left: jsonb("left").$type<ApprovalLeft>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("approval_requests_action_idx").on(
      table.ownerUserId,
      table.runId,
      table.toolCallId,
    ),
    index("approval_requests_inbox_idx").on(table.ownerUserId, table.status),
    check(
      "approval_status_check",
      sql`${table.status} IN ('pending', 'approved', 'denied', 'consumed', 'completed', 'blocked')`,
    ),
    check(
      "approval_decision_check",
      sql`${table.decision} IN ('allow_once', 'allow_conversation', 'allow_always', 'deny', 'handled')`,
    ),
  ],
);
export const approvalRules = pgTable(
  "approval_rules",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: text("bot_id").notNull(),
    toolRef: text("tool_ref").notNull(),
    effect: text("effect").notNull(),
    scope: text("scope").notNull(),
    /** What happens to a matching action. `allow` is what "Always allow here" has always saved. */
    behaviour: text("behaviour")
      .$type<RuleBehaviour>()
      .notNull()
      .default("allow"),
    /**
     * Which of the person's accounts at the app the rule is for, where they hold several: the
     * address the card named when "Always allow here" was pressed. A rule for one mailbox never
     * covers another. Null is a rule about the app whichever account it runs in; see `ruleMatches`
     * in approvals/policy.ts for what such a rule may still allow.
     */
    account: text("account"),
    /**
     * The kind of action the rule was saved from ("Always allow here" on a send card is `sending`),
     * or null. An allow reaches a kind only when it was saved from it (`reachesKind`).
     */
    kind: text("kind").$type<ActionKind>(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("approval_rules_owner_idx").on(table.ownerUserId),
    check(
      "approval_rules_behaviour_check",
      sql`${table.behaviour} IN ('allow', 'pre_approved', 'ask', 'hand_off')`,
    ),
  ],
);

/**
 * Rules an administrator sets for everybody. Shown to members as locked rows; they layer with
 * personal rules and the strictest matching behaviour wins. Same action-class shape as a personal
 * rule: `botId`, `toolRef`, `effect` and `scope` are exact values or `*` globs.
 */
export const approvalTeamRules = pgTable(
  "approval_team_rules",
  {
    id: text("id").primaryKey(),
    botId: text("bot_id").notNull(),
    toolRef: text("tool_ref").notNull(),
    effect: text("effect").notNull(),
    scope: text("scope").notNull(),
    behaviour: text("behaviour").$type<RuleBehaviour>().notNull(),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "approval_team_rules_behaviour_check",
      sql`${table.behaviour} IN ('allow', 'pre_approved', 'ask', 'hand_off')`,
    ),
  ],
);

/**
 * "Allow for this conversation": one action (Bot, tool, effect, target, account) allowed for the
 * rest of one conversation, for one person. The gate reads the ones for the conversation an action is
 * in (`conversationGrant` in approvals/policy.ts); a revoked one, or one whose conversation was
 * deleted, no longer allows anything.
 */
export const approvalConversationGrants = pgTable(
  "approval_conversation_grants",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    threadId: text("thread_id").notNull(),
    approvalId: text("approval_id")
      .notNull()
      .references(() => approvalRequests.id, { onDelete: "cascade" }),
    botId: text("bot_id").notNull(),
    toolRef: text("tool_ref").notNull(),
    effect: text("effect").notNull(),
    scope: text("scope").notNull(),
    account: text("account"),
    kind: text("kind").$type<ActionKind>(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("approval_conversation_grants_thread_idx").on(
      table.ownerUserId,
      table.threadId,
    ),
  ],
);

/**
 * #744 — Per-conversation Full Access (`Acesso total`) request and grant rows.
 *
 * Scoped strictly to (`owner_user_id`, `thread_id`, `bot_id`). Never mutates
 * `approval_preferences`. Reverts when the conversation ends, when the person changes the mode in
 * the composer, or when the person clicks "Encerrar agora".
 */
export const approvalFullAccessRequests = pgTable(
  "approval_full_access_requests",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    threadId: text("thread_id").notNull(),
    channelId: text("channel_id"),
    botId: text("bot_id").notNull(),
    reason: text("reason").notNull(),
    blockedAction: text("blocked_action").notNull(),
    status: text("status")
      .$type<"pending" | "approved" | "denied" | "ended" | "blocked_by_admin">()
      .notNull()
      .default("pending"),
    previousMode: text("previous_mode")
      .$type<ApprovalMode>()
      .notNull()
      .default("auto"),
    effectiveMode: text("effective_mode")
      .$type<ApprovalMode>()
      .notNull()
      .default("auto"),
    decidedByUserId: text("decided_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedReason: text("ended_reason").$type<
      "person_ended" | "composer_mode_changed" | "conversation_ended" | null
    >(),
    blockedByAdmin: jsonb("blocked_by_admin").$type<{
      modeCap: ApprovalMode;
      adminName: string | null;
      adminEmail: string | null;
      message: string;
    } | null>(),
    userTurnsAtRequest: text("user_turns_at_request").notNull().default("0"),
    userTurnsAtDecision: text("user_turns_at_decision"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("approval_full_access_requests_conv_idx").on(
      table.ownerUserId,
      table.threadId,
      table.botId,
      table.createdAt,
    ),
    uniqueIndex("approval_full_access_requests_one_pending_idx")
      .on(table.ownerUserId, table.threadId, table.botId)
      .where(sql`${table.status} = 'pending'`),
    check(
      "approval_full_access_requests_status_check",
      sql`${table.status} IN ('pending', 'approved', 'denied', 'ended', 'blocked_by_admin')`,
    ),
    check(
      "approval_full_access_requests_prev_mode_check",
      sql`${table.previousMode} IN ('auto', 'manual', 'full')`,
    ),
    check(
      "approval_full_access_requests_eff_mode_check",
      sql`${table.effectiveMode} IN ('auto', 'manual', 'full')`,
    ),
  ],
);
