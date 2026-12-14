import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type {
  AutomationAction,
  AutomationFilter,
  AutomationRunOutcome,
  AutomationTriggerType,
} from "../../../../shared/automations";
import { jsonb } from "./json";

export const automations = pgTable(
  "automations",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id").notNull(),
    projectId: text("project_id"),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    triggerType: text("trigger_type").$type<AutomationTriggerType>().notNull(),
    filter: jsonb("filter").$type<AutomationFilter>().notNull(),
    actions: jsonb("actions").$type<AutomationAction[]>().notNull(),
    boardId: text("board_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("automations_trigger_enabled_idx").on(
      table.triggerType,
      table.enabled,
    ),
    index("automations_project_idx").on(table.projectId),
  ],
);

export const automationRuns = pgTable(
  "automation_runs",
  {
    id: text("id").primaryKey(),
    automationId: text("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    actionKind: text("action_kind").notNull(),
    outcome: text("outcome").$type<AutomationRunOutcome>().notNull(),
    summary: text("summary").notNull(),
    tokensUsed: integer("tokens_used").notNull().default(0),
    costMicroUsd: integer("cost_micro_usd").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("automation_runs_idempotency_idx").on(
      table.automationId,
      table.eventId,
      table.actionKind,
    ),
    index("automation_runs_auto_created_idx").on(
      table.automationId,
      table.createdAt,
    ),
  ],
);
