import type { AgentListSection } from "@openbot/shared/agent-list-preferences";
import type {
  AgentOrigin,
  FocusArea,
  OnboardingArea,
  OnboardingGoal,
  ProfileMode,
} from "@openbot/shared/onboarding-profile";
import type {
  SidebarItemPreference,
  SidebarSection,
} from "@openbot/shared/sidebar-preferences";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./core";

/**
 * The onboarding answers about the person: how they use Turno, what they work on, how they appear,
 * and which other apps they said they already use.
 *
 * A table rather than more columns on `users`, because `users` is identity and access — the row a
 * session, a role and an attachment cascade through — and these are preferences somebody can change
 * on the onboarding screen or in Settings. A person with no row reads the same defaults a new row
 * would have: Solo, no areas, no origins, no picture. That is what makes the migration safe for
 * everybody who onboarded before this screen existed.
 */
export const userProfiles = pgTable(
  "user_profiles",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    /** `solo` or `company`; the onboarding choice, changeable later. */
    mode: text("mode").$type<ProfileMode>().notNull().default("solo"),
    /** Values from `FOCUS_AREAS`; `other` is a value, not free text. */
    focus: text("focus").array().$type<FocusArea[]>().notNull().default([]),
    /** A data URL or a hosted image URL, never image bytes in this column. */
    photo: text("photo"),
    /** The seed of a generated face, not a picture. */
    avatar: text("avatar"),
    /** Values from `AGENT_ORIGINS`; empty means "not using another app yet". */
    origins: text("origins")
      .array()
      .$type<AgentOrigin[]>()
      .notNull()
      .default([]),
    /** The guided onboarding's area; null before somebody answers or on an older row. */
    area: text("area").$type<OnboardingArea>(),
    /** The short text behind `area: "other"`. */
    areaOther: text("area_other"),
    /** Up to three values from `ONBOARDING_GOALS`, in the person's order. */
    goals: text("goals")
      .array()
      .$type<OnboardingGoal[]>()
      .notNull()
      .default([]),
    /** The short text behind `goals` containing `other`. */
    goalOther: text("goal_other"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "user_profiles_mode_check",
      sql`${table.mode} IN ('solo', 'company')`,
    ),
  ],
);

/**
 * Whether a person has seen the beta welcome dialog, and when.
 *
 * A row per person, written the first time the dialog is shown. Null means "not shown yet"; the
 * timestamp is the moment it was shown, so a later release can say "since when" without a second
 * column. The dialog itself is the app's; this is only the server's memory of it.
 */
export const userBeta = pgTable("user_beta", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  welcomeSeenAt: timestamp("welcome_seen_at", { withTimezone: true }),
});

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/**
 * Feedback a person sends from the beta badge.
 *
 * The screenshot is bytes in this table, the same choice the conversation attachments make: one
 * database dump restores the deployment, and there is no bucket or volume to lose. The name and
 * media type are what the sender saw, but the server sniffs the type before storing, so a renamed
 * executable is refused. Only administrators read these rows; nothing leaves the deployment.
 */
export const feedback = pgTable(
  "feedback",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    /** The in-app page the person was on, as the client names it. */
    page: text("page").notNull(),
    screenshot: bytea("screenshot"),
    screenshotName: text("screenshot_name"),
    screenshotMimeType: text("screenshot_mime_type"),
    screenshotSizeBytes: integer("screenshot_size_bytes"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("feedback_user_created_idx").on(table.userId, table.createdAt),
    index("feedback_created_idx").on(table.createdAt),
  ],
);

/**
 * One person's sidebar arrangement in one workspace.
 *
 * The items are an ordered list of the ids in `shared/sidebar-preferences.ts`, with a visibility
 * each; the sections are the order those groups appear in. A separate row per workspace because
 * Solo and Company show different things, and a person who uses both should not have one layout
 * overwrite the other. The server reconciles unknown/missing ids against the shared list on read.
 */
export const sidebarPreferences = pgTable(
  "sidebar_preferences",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspace: text("workspace").notNull(),
    items: jsonb("items")
      .$type<SidebarItemPreference[]>()
      .notNull()
      .default([]),
    sections: jsonb("sections").$type<SidebarSection[]>().notNull().default([]),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.workspace] }),
    check(
      "sidebar_preferences_workspace_check",
      sql`${table.workspace} IN ('solo', 'company')`,
    ),
  ],
);

/**
 * One person's agent column in one workspace: the named sections they made, and the order of the
 * Bots that have no section.
 *
 * A table of its own, not another column on `sidebar_preferences`: that row is the menu's order and
 * visibility, and the two change for different reasons. Mixing them would make saving a menu
 * preference and dragging a Bot write each other's rows.
 *
 * `sections` is a list of `{id, name, collapsed, agentIds}`; `order` holds the Bots in no section.
 * The server reconciles both against the roster on every read, so a deleted Bot disappears and a new
 * one arrives at the end of "Sem seção" without a migration.
 */
export const agentListPreferences = pgTable(
  "agent_list_preferences",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspace: text("workspace").notNull(),
    sections: jsonb("sections")
      .$type<AgentListSection[]>()
      .notNull()
      .default([]),
    order: jsonb("order").$type<string[]>().notNull().default([]),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.workspace] }),
    check(
      "agent_list_preferences_workspace_check",
      sql`${table.workspace} IN ('solo', 'company')`,
    ),
  ],
);

/**
 * Optional "About you" answers from the final step of the onboarding tour (#505, #809):
 * segment, solo/team usage, and business opt-in, plus whether team/business interest was synced
 * to central.
 */
export const onboardingProfile = pgTable(
  "onboarding_profile",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    segment: text("segment"),
    usage: text("usage"),
    wantsBusiness: boolean("wants_business").notNull().default(false),
    centralSyncedAt: timestamp("central_synced_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "onboarding_profile_usage_check",
      sql`${table.usage} IS NULL OR ${table.usage} IN ('solo', 'team')`,
    ),
  ],
);
