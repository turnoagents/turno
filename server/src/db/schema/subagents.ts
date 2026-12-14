import type {
  SubagentInterruptReason,
  SubagentRunStatus,
} from "@openbot/shared/subagent";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import type { RunOrigin } from "../../agents/run-origin";
import { agents, users } from "./core";

/**
 * Durable state for every subagent run (#796).
 *
 * Persists the subagent's own thread, workspace folder, last step, partial output, interrupt
 * reason and resume count so a server restart, crash or provider rate limit never silently drops
 * work in progress. Scoped strictly by `(owner_user_id, parent_thread_id)` so another conversation
 * can never see or continue a subagent that does not belong to it.
 */
export const subagentRuns = pgTable(
  "subagent_runs",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    parentThreadId: text("parent_thread_id").notNull(),
    parentRunId: text("parent_run_id"),
    threadId: text("thread_id").notNull(),
    workspaceDir: text("workspace_dir"),
    task: text("task").notNull(),
    answerWanted: text("answer_wanted").notNull(),
    status: text("status")
      .$type<SubagentRunStatus>()
      .notNull()
      .default("running"),
    interruptReason: text("interrupt_reason").$type<SubagentInterruptReason>(),
    error: text("error"),
    lastStep: text("last_step"),
    steps: integer("steps").notNull().default(0),
    resumeCount: integer("resume_count").notNull().default(0),
    maxResumes: integer("max_resumes").notNull().default(2),
    autoResume: boolean("auto_resume").notNull().default(true),
    runOrigin: text("run_origin").$type<RunOrigin>(),
    runOriginChannel: text("run_origin_channel"),
    partialOutput: text("partial_output"),
    finalAnswer: text("final_answer"),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("subagent_runs_owner_parent_idx").on(
      table.ownerUserId,
      table.parentThreadId,
      table.createdAt,
    ),
    index("subagent_runs_status_resume_idx").on(table.status, table.autoResume),
    index("subagent_runs_status_lease_idx").on(
      table.status,
      table.leaseExpiresAt,
    ),
    check(
      "subagent_runs_status_check",
      sql`${table.status} IN ('running', 'interrupted', 'completed', 'failed', 'handed_back')`,
    ),
    check(
      "subagent_runs_interrupt_reason_check",
      sql`${table.interruptReason} IS NULL OR ${table.interruptReason} IN ('restart', 'lease_expired', 'crash', 'rate_limit', 'inactivity', 'error')`,
    ),
    check(
      "subagent_runs_origin_check",
      sql`${table.runOrigin} IS NULL OR ${table.runOrigin} IN ('owner', 'external')`,
    ),
  ],
);
