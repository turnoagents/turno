import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgSequence,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { agents, projects, users } from "./core";
import { botTasks } from "./tasks";

/** How urgent a card is. The five words the screen shows, in Portuguese as the team says them. */
export type BoardPriority = "urgente" | "alta" | "media" | "baixa" | "nenhuma";
/** The five columns a card can be in; the stored status the drag writes. */
export type BoardStatus =
  | "backlog"
  | "todo"
  | "in_progress"
  | "in_review"
  | "done";
/** Who wrote a card: a person, or a Bot on their behalf. */
export type BoardAuthorKind = "person" | "agent";
/** Who is responsible for a card now: an agent or a person. */
export type BoardAssigneeKind = "agent" | "person";

/**
 * The installation's one `TUR-n` counter. A sequence, not `max(seq) + 1`: two agents creating a
 * card at the same time is the normal case, and `max + 1` gives both the same number.
 */
export const boardItemsSeq = pgSequence("board_items_seq_seq");

/**
 * The Backlog: work somebody wants done, before it has a conversation.
 *
 * A CARD LEAVES THIS TABLE'S VIEW WHEN IT IS STARTED, not by changing state here and not by being
 * copied anywhere: `task_id` is filled in and the card reads as its task from then on. There is no
 * second "started" flag to drift from the task it points at, and `board_items` never holds a status
 * that the task's own ledgers already say. See tasks/state.ts for why the task side reads status
 * instead of storing one.
 *
 * A CARD BELONGS TO A PERSON (`owner_user_id`), like a task: another person's card is the same as no
 * card. It can be filed under a project or under none, and the project is grouping only, exactly as
 * it is for a conversation.
 *
 * `created_by_id` has no foreign key on purpose: it names a person for a card a person wrote and a
 * Bot for a card a Bot wrote, which are two tables. It is a label for the face on the card, not an
 * identity the database can enforce; the scope rules are in board/store.ts.
 */
export const boardItems = pgTable(
  "board_items",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    bodyMd: text("body_md").notNull().default(""),
    createdByKind: text("created_by_kind").$type<BoardAuthorKind>().notNull(),
    createdById: text("created_by_id").notNull(),
    /**
     * The old agent-only assignee, kept for one version so an older replica and a saved pick keep
     * reading it. New writes set `assigneeKind`/`assigneeId` and mirror an agent here.
     */
    assigneeAgentId: text("assignee_agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    /** The person or agent responsible now. No foreign key: the two live in different tables. */
    assigneeKind: text("assignee_kind").$type<BoardAssigneeKind>(),
    assigneeId: text("assignee_id"),
    /** The column a card is in. A started card follows its task (`tasks/state.ts`). */
    status: text("status").$type<BoardStatus>().notNull().default("backlog"),
    dueOn: date("due_on"),
    /** Points, as the mock's estimate field says. */
    estimate: smallint("estimate"),
    /** Free labels, no colour yet (the design has no colour for them). */
    labels: text("labels").array().notNull().default([]),
    /** The readable id: `TUR-<seq>`, one sequence for the installation. */
    seq: integer("seq").notNull().default(sql`nextval('board_items_seq_seq')`),
    /**
     * Whether every member of the company may read and edit the card. A card from before company
     * boards existed, or from the check-in backfill, is private to its owner until somebody shares
     * it; a company's new cards are shared from the start.
     */
    shared: boolean("shared").notNull().default(false),
    priority: text("priority")
      .$type<BoardPriority>()
      .notNull()
      .default("media"),
    /**
     * Order inside the card's own status. A move rewrites this one card and renumbers its column,
     * so two cards racing for a gap still read in a stable order.
     */
    position: integer("position").notNull(),
    /** The task this card became, once someone started it. Set together with `started_at`. */
    taskId: text("task_id").references(() => botTasks.id, {
      onDelete: "set null",
    }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    /** Archived rather than deleted; a person can still delete an unstarted card. */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // The board's own read: a column's cards, in position order.
    index("board_items_status_position_idx").on(table.status, table.position),
    index("board_items_owner_position_idx").on(
      table.ownerUserId,
      table.position,
    ),
    index("board_items_assignee_idx").on(table.assigneeKind, table.assigneeId),
    // Filtering by label, and the labels in use.
    index("board_items_labels_idx").using("gin", table.labels),
    // A task is started from one card, and a card is started once. Postgres keeps nulls apart, so
    // every unstarted card coexists while a second Start of the same card loses the race here.
    uniqueIndex("board_items_task_idx").on(table.taskId),
    // `TUR-17` is one card in the installation.
    uniqueIndex("board_items_seq_idx").on(table.seq),
    check(
      "board_items_priority_check",
      sql`${table.priority} IN ('urgente', 'alta', 'media', 'baixa', 'nenhuma')`,
    ),
    check(
      "board_items_status_check",
      sql`${table.status} IN ('backlog', 'todo', 'in_progress', 'in_review', 'done')`,
    ),
    check(
      "board_items_assignee_check",
      sql`(${table.assigneeKind} IS NULL AND ${table.assigneeId} IS NULL) OR (${table.assigneeKind} IN ('agent', 'person') AND ${table.assigneeId} IS NOT NULL)`,
    ),
    check(
      "board_items_labels_check",
      sql`coalesce(array_length(${table.labels}, 1), 0) <= 5`,
    ),
    check(
      "board_items_estimate_check",
      sql`${table.estimate} IS NULL OR ${table.estimate} BETWEEN 0 AND 999`,
    ),
    check(
      "board_items_created_by_kind_check",
      sql`${table.createdByKind} IN ('person', 'agent')`,
    ),
    check(
      "board_items_title_length_check",
      sql`char_length(${table.title}) BETWEEN 1 AND 200`,
    ),
    check(
      "board_items_body_length_check",
      sql`char_length(${table.bodyMd}) <= 20000`,
    ),
  ],
);
