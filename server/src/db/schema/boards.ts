/**
 * Collaborative Boards ("Miro do Turno", #789): versioned declarative whiteboard documents
 * owned by a project, with append-only version snapshots, last-edited attribution (Q4),
 * and threaded node-scoped comments with idempotent @agent triggers (Q3).
 */
import type {
  BoardAuthorKind as CollaborativeBoardAuthorKind,
  BoardCommentStatus,
  BoardDocument,
} from "@openbot/shared/boards";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { projects, users } from "./core";
import { jsonb } from "./json";

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const boards = pgTable(
  "boards",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    currentVersion: integer("current_version").notNull().default(1),
    createdByKind: text("created_by_kind")
      .$type<CollaborativeBoardAuthorKind>()
      .notNull(),
    createdById: text("created_by_id").notNull(),
    lastEditedByKind: text("last_edited_by_kind")
      .$type<CollaborativeBoardAuthorKind>()
      .notNull()
      .default("person"),
    lastEditedById: text("last_edited_by_id").notNull().default(""),
    lastEditedAt: timestamp("last_edited_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (table) => [
    index("boards_project_idx").on(table.projectId, table.archivedAt),
    index("boards_updated_idx").on(table.updatedAt),
    check(
      "boards_created_by_kind_check",
      sql`${table.createdByKind} in ('person', 'agent', 'system')`,
    ),
    check(
      "boards_title_length_check",
      sql`char_length(${table.title}) between 1 and 200`,
    ),
  ],
);

export const boardVersions = pgTable(
  "board_versions",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    document: jsonb("document").$type<BoardDocument>().notNull(),
    authorKind: text("author_kind")
      .$type<CollaborativeBoardAuthorKind>()
      .notNull(),
    authorId: text("author_id").notNull(),
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("board_versions_board_version_idx").on(
      table.boardId,
      table.version,
    ),
    index("board_versions_board_created_idx").on(
      table.boardId,
      table.createdAt,
    ),
    check(
      "board_versions_author_kind_check",
      sql`${table.authorKind} in ('person', 'agent', 'system')`,
    ),
  ],
);

export const boardComments = pgTable(
  "board_comments",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    parentId: text("parent_id").references(
      (): AnyPgColumn => boardComments.id,
      { onDelete: "cascade" },
    ),
    authorId: text("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    authorKind: text("author_kind")
      .$type<"person" | "agent">()
      .notNull()
      .default("person"),
    text: text("text").notNull(),
    status: text("status")
      .$type<BoardCommentStatus>()
      .notNull()
      .default("open"),
    appliedVersion: integer("applied_version"),
    error: text("error"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    agentTriggered: boolean("agent_triggered").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("board_comments_board_created_idx").on(
      table.boardId,
      table.createdAt,
    ),
    index("board_comments_parent_idx").on(table.parentId),
    index("board_comments_node_open_idx")
      .on(table.boardId, table.nodeId)
      .where(sql`"resolved_at" is null`),
    check(
      "board_comments_status_check",
      sql`${table.status} in ('open', 'applying', 'applied', 'failed')`,
    ),
  ],
);
