/**
 * Live Pages (#774): versioned declarative A2UI documents owned by a project, business, or draft,
 * with append-only version history (including P3 source/actorId/tokensUsed) and block comments (#786).
 */
import type {
  PageAuthorKind,
  PageCommentStatus,
  PageDocument,
  PageOwnerScope,
  PageVersionSource,
} from "@openbot/shared/pages";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { agents, projects, users } from "./core";
import { jsonb } from "./json";

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const pages = pgTable(
  "pages",
  {
    id: text("id").primaryKey(),
    ownerScope: text("owner_scope").$type<PageOwnerScope>().notNull(),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    status: text("status")
      .$type<"draft" | "saved">()
      .notNull()
      .default("saved"),
    channelId: text("channel_id"),
    threadId: text("thread_id"),
    automationId: text("automation_id"),
    title: text("title").notNull(),
    currentVersion: integer("current_version").notNull().default(1),
    createdByKind: text("created_by_kind").$type<PageAuthorKind>().notNull(),
    createdById: text("created_by_id").notNull(),
    /** Agent responsible for answering comments and scheduled refreshes on this page. */
    ownerAgentId: text("owner_agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (table) => [
    index("pages_project_idx").on(table.projectId, table.archivedAt),
    index("pages_scope_updated_idx").on(table.ownerScope, table.updatedAt),
    check(
      "pages_owner_scope_check",
      sql`${table.ownerScope} in ('project', 'business', 'draft')`,
    ),
    check(
      "pages_project_scope_consistency",
      sql`(${table.ownerScope} = 'project' and ${table.projectId} is not null) or (${table.ownerScope} in ('business', 'draft') and ${table.projectId} is null)`,
    ),
  ],
);

export const pageVersions = pgTable(
  "page_versions",
  {
    id: text("id").primaryKey(),
    pageId: text("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    document: jsonb("document").$type<PageDocument>().notNull(),
    authorKind: text("author_kind").$type<PageAuthorKind>().notNull(),
    authorId: text("author_id").notNull(),
    source: text("source")
      .$type<PageVersionSource>()
      .notNull()
      .default("person"),
    actorId: text("actor_id").notNull().default(""),
    tokensUsed: integer("tokens_used").notNull().default(0),
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("page_versions_page_version_idx").on(
      table.pageId,
      table.version,
    ),
    index("page_versions_page_created_idx").on(table.pageId, table.createdAt),
  ],
);

export const pageComments = pgTable(
  "page_comments",
  {
    id: text("id").primaryKey(),
    pageId: text("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    blockId: text("block_id").notNull(),
    authorId: text("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    status: text("status").$type<PageCommentStatus>().notNull().default("open"),
    appliedVersion: integer("applied_version"),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("page_comments_page_created_idx").on(table.pageId, table.createdAt),
    check(
      "page_comments_status_check",
      sql`${table.status} in ('open', 'applying', 'applied', 'failed')`,
    ),
  ],
);
