/**
 * Coworker tables: bots, skills, routines, bot-to-bot handoff.
 *
 * Split by owner so two people can add tables all day without touching the same lines. Add tables
 * here; never edit core.ts or computer.ts to do it.
 */
import {
  bigserial,
  boolean,
  customType,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, users } from "./core";
import { jsonb } from "./json";
import { pages } from "./pages";
import { responsibilities } from "./responsibilities";

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const agentVisibility = pgEnum("agent_visibility", [
  "public",
  "private",
]);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

export const agentProfiles = pgTable(
  "agent_profiles",
  {
    agentId: text("agent_id")
      .primaryKey()
      .references(() => agents.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    roleDescription: text("role_description").notNull(),
    avatarSeed: text("avatar_seed").notNull(),
    /**
     * When the picture above the generated face last changed, or null.
     *
     * Only a clock: the bytes live in `agent_avatars`, and the profile's `avatarImageUrl` is built
     * from this timestamp so a replaced picture is never served from a browser cache.
     */
    avatarUpdatedAt: timestamp("avatar_updated_at", { withTimezone: true }),
    visibility: agentVisibility("visibility").notNull(),
    /**
     * The agent the account met first: the package's guide, made with the account.
     *
     * A marker, not a name or an order. The home screen uses it to choose who gives the welcome and
     * who receives a message with no explicit recipient; when it is gone, the screen falls back to
     * the old choice. Written by the package seed (and a backfill for accounts that already exist),
     * never by the app, so renaming the guide or reordering the list cannot change which one it is.
     */
    guide: boolean("guide").notNull().default(false),
    /*
     * A computer of its own rather than its owner's.
     *
     * By default every Bot a person uses runs on that person's one computer, each Bot with its own
     * browser profile and folder there. An isolated Bot gets a computer keyed by the Bot instead, which
     * keeps its logins between runs and which everyone who uses the Bot shares. Only someone the
     * `isolatedComputers` capability allows may set it; when that is withdrawn the Bot runs on the
     * person's computer again rather than stopping.
     */
    isolated: boolean("isolated").notNull().default(false),
    /*
     * The credential this Bot's agent presents when it calls a tool back.
     *
     * A hash, never the token. We issue it, the agent's owner holds it, and this side only ever needs
     * to check one: storing the token itself would mean a database dump is a set of working
     * credentials for every registered agent.
     *
     * Null means the agent has not been issued one and may not call tools back, which is the right
     * default: a URL somebody pasted gets no capability until an administrator hands it one.
     */
    callbackTokenHash: text("callback_token_hash"),
    callbackTokenIssuedAt: timestamp("callback_token_issued_at", {
      withTimezone: true,
    }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("agent_profiles_visibility_deleted_idx").on(
      table.visibility,
      table.deletedAt,
    ),
  ],
);

/**
 * A Bot's own picture, as bytes in the same database as its conversation attachments.
 *
 * One row per Bot; a new upload replaces the old bytes in place, so a deleted Bot takes its picture
 * with it and a database dump restores the face people actually see.
 */
export const agentAvatars = pgTable("agent_avatars", {
  agentId: text("agent_id")
    .primaryKey()
    .references(() => agents.id, { onDelete: "cascade" }),
  mimeType: text("mime_type").notNull(),
  bytes: bytea("bytes").notNull(),
  updatedAt: updatedAt(),
});

export const agentPreferences = pgTable(
  "agent_preferences",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    pinnedAt: timestamp("pinned_at", { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.userId, table.agentId] })],
);

/** A person's team of Bots; membership in one team does not exclude another. */
export const agentTeams = pgTable(
  "agent_teams",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    leaderBotId: text("leader_bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("agent_teams_owner_idx").on(table.ownerUserId)],
);

export const agentTeamMembers = pgTable(
  "agent_team_members",
  {
    teamId: text("team_id")
      .notNull()
      .references(() => agentTeams.id, { onDelete: "cascade" }),
    botId: text("bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.teamId, table.botId] })],
);

export const routineRunStatus = pgEnum("routine_run_status", [
  "succeeded",
  "failed",
  "skipped",
  "waiting",
]);

/**
 * A standing instruction one person gave one Bot, on a schedule.
 *
 * Owned rows all the way down: the owner is who the headless turn runs as, so the routine can do
 * exactly what its owner could do in chat and nothing more. The channel is where the reply lands.
 */
export const routines = pgTable(
  "routines",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    /** Set for delegated creations; retained even if the creating Bot is later removed. */
    createdByAgentId: text("created_by_agent_id"),
    delegationKey: text("delegation_key"),
    /**
     * Not a foreign key. Channels soft-delete (`channels.deletedAt`), and a routine pointing at a
     * deleted channel must survive to be shown as broken rather than vanish in a cascade.
     */
    channelId: text("channel_id").notNull(),
    /**
     * Whether the conversation above was made FOR this routine, by its create, rather than chosen
     * by the person from conversations they already had.
     *
     * Deleting the routine archives a conversation it made (`channels.archivedAt`) so the sidebar
     * does not keep an empty room named after a routine that no longer exists. It never archives
     * one the person already used for something else: `false` is every routine that picked an
     * existing conversation, and every routine made before this column existed.
     */
    dedicatedChannel: boolean("dedicated_channel").notNull().default(false),
    instruction: text("instruction").notNull(),
    /**
     * What the person called it, in their own words: "Morning briefing". Null when they named it
     * nothing, and then the instruction stands in for it wherever a routine is named.
     */
    title: text("title"),
    /**
     * The goal this routine runs, recorded when it is made for one (`goalId` on `create_routine`, or
     * the goal's id in its instruction) or when its firing runs one with `run_goal`. A goal a routine
     * runs repeats, and is listed with it. Cleared when the goal is deleted.
     */
    goalId: text("goal_id").references(() => responsibilities.id, {
      onDelete: "set null",
    }),
    /** Optional Live Page (#774) refreshed by this routine; cleared when the page is deleted. */
    pageId: text("page_id").references(() => pages.id, {
      onDelete: "set null",
    }),
    /**
     * Made before routines recorded their goal. Its goal, if any, is found from its instruction: the
     * goal's id, or its whole title in quotes. False for every routine made since.
     */
    goalByTitle: boolean("goal_by_title").notNull().default(false),
    /** Five-field cron. Validated at the tool boundary; never parsed by the client. */
    cron: text("cron").notNull(),
    /** IANA zone the cron is read in. UTC when the person never said otherwise. */
    timezone: text("timezone").notNull().default("UTC"),
    /**
     * Every N weeks, with `anchorAt` giving the phase. Null on both is every week, the old
     * behaviour; one without the other is refused at the boundary.
     */
    everyNWeeks: integer("every_n_weeks"),
    anchorAt: timestamp("anchor_at", { withTimezone: true }),
    firesOnce: boolean("fires_once").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    /** The sweep's read target. Recomputed on every write and CAS-advanced by the sweep; null once a one-shot follow-up has fired. */
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    /**
     * The last occurrence stamp the sweep advanced past — fired OR silently drained as stale.
     * Not "when this last ran": the run history lives in routine_runs, and everything a person
     * sees reads that table. This is the scheduler's own bookmark, kept because a CAS needs the
     * value it compared against recorded somewhere a human can inspect when a clock looks wrong.
     */
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    /**
     * When this routine was last switched on, or created. The fatigue rule counts failures from
     * here, so a routine switched off after ten failures and switched back on gets ten more chances
     * rather than one. Not `updatedAt`, which every sweep that claims the routine moves.
     */
    enabledAt: timestamp("enabled_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("routines_due_idx").on(table.enabled, table.nextRunAt),
    /** Owner-scoped reads and writes: listFor, countEnabled, and the users cascade all hit this. */
    index("routines_by_owner_idx").on(table.ownerUserId, table.enabled),
    uniqueIndex("routines_delegation_key_idx").on(
      table.ownerUserId,
      table.delegationKey,
    ),
    index("routines_page_idx").on(table.pageId),
  ],
);

export const routineSweeps = pgTable("routine_sweeps", {
  id: text("id").primaryKey(),
  sweptAt: timestamp("swept_at", { withTimezone: true }).notNull().defaultNow(),
  owner: text("owner"),
});

/** One row per firing, which is what the page's "last ran" and the fatigue rule read. */
export const routineRuns = pgTable(
  "routine_runs",
  {
    id: text("id").primaryKey(),
    routineId: text("routine_id")
      .notNull()
      .references(() => routines.id, { onDelete: "cascade" }),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /**
     * The last sign of life from the turn doing this run (#643).
     *
     * The sweep's reaper reads this, not `started_at`: a routine installing a package or waiting on a
     * command for twenty minutes is alive, and reaping it because it has been running for ten would
     * close a row the turn still owns. Written by `touchRun` at most every `TURN_LIMITS.heartbeatMs`.
     */
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /**
     * The occurrence this run is for, when it came from a schedule (`#138`).
     *
     * WHY IT IS STORED. A run that started at 08:10 for a 03:00 occurrence has to be able to say so
     * in the conversation, and after a restart the work item that carried that stamp is gone. The
     * row is the only place it survives. Null for a `run_now` or a trigger, which were never
     * scheduled for a particular minute.
     */
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** Null means the firing is still in flight; only a finished run has succeeded/failed/skipped. */
    status: routineRunStatus("status"),
    waiting: jsonb("waiting").$type<Record<string, unknown>>(),
    /** The refusal or the throw, capped like audit payloads. Never shown raw to a person. */
    error: text("error"),
    /**
     * What the agent said, in one short paragraph, for the Routines page's "last run".
     *
     * The conversation itself is the full record; this is the sentence a row can show without
     * fetching a thread. Scrubbed of secrets and capped in code points by the runner, never a copy
     * of the whole reply.
     */
    summary: text("summary"),
    /** The isolated conversation this firing ran in; null for a run made before #327. */
    executionChannelId: text("execution_channel_id"),
    /** What started this run: its schedule, a person pressing Run now, or an event trigger. */
    source: text("source")
      .$type<"schedule" | "schedule_late" | "run_now" | "trigger">()
      .notNull()
      .default("schedule"),
  },
  (table) => [
    index("routine_runs_by_routine_idx").on(table.routineId, table.startedAt),
  ],
);

/**
 * The per-Bot profile lease (migration 0106): one Hermes run at a time per Bot, and the snapshot of
 * the run that holds it. Written by the server's lease store (src/agents/hermes-profile-leases.ts).
 */
export const agentHermesProfileLease = pgTable("agent_hermes_profile_lease", {
  botId: text("bot_id").primaryKey(),
  runId: text("run_id").notNull(),
  threadId: text("thread_id").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acquiredAt: timestamp("acquired_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  renewedAt: timestamp("renewed_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  /** The run is parked on an approval: the lease stays with it, and a new turn is told why. */
  waitingForApproval: boolean("waiting_for_approval").notNull().default(false),
});

export const agentHermesRunSnapshot = pgTable(
  "agent_hermes_run_snapshot",
  {
    runId: text("run_id").primaryKey(),
    botId: text("bot_id").notNull(),
    threadId: text("thread_id").notNull(),
    messageId: text("message_id"),
    takenAt: timestamp("taken_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** The Bot's memory entries when the run took the lease: id, file, hash. Null until taken. */
    memories: jsonb("memories"),
  },
  (table) => [
    index("agent_hermes_run_snapshot_bot_idx").on(table.botId, table.takenAt),
  ],
);

/**
 * The stable UUID of each memory entry, by position in its file (migration 0107). A row is the
 * server's record of what id the entry at `position` had at the last reconciliation.
 */
export const agentHermesMemoryEntry = pgTable(
  "agent_hermes_memory_entry",
  {
    id: uuid("id").primaryKey(),
    botId: text("bot_id").notNull(),
    file: text("file").notNull(),
    position: integer("position").notNull(),
    hash: text("hash").notNull(),
  },
  (table) => [
    uniqueIndex("agent_hermes_memory_entry_position_idx").on(
      table.botId,
      table.file,
      table.position,
    ),
  ],
);

/**
 * What a Bot's run changed in its memory and skills, attributed to the conversation and message the
 * run answered. `seq` orders the feed; a (bot, type, dedupe key) pair is recorded once, ever.
 */
export const learningEvents = pgTable(
  "learning_events",
  {
    eventId: uuid("event_id").primaryKey(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    threadId: text("thread_id").notNull(),
    runId: text("run_id").notNull(),
    botId: text("bot_id").notNull(),
    afterMessageId: text("after_message_id"),
    type: text("type").notNull(),
    version: integer("version").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("learning_events_dedupe_idx").on(
      table.botId,
      table.type,
      table.dedupeKey,
    ),
    index("learning_events_thread_seq_idx").on(table.threadId, table.seq),
  ],
);
