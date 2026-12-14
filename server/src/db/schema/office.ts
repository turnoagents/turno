import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type {
  OfficeActorKind,
  OfficeCommentAnchor,
  OfficeContentSnapshot,
  OfficeDiffSummary,
  OfficeFileKind,
  OfficeShareRole,
  OfficeShareScope,
} from "../../../../shared/office.js";

export const officeDocuments = pgTable(
  "office_documents",
  {
    id: text("id").primaryKey(),
    fileId: text("file_id").notNull(),
    ownerId: text("owner_id").notNull(),
    title: text("title").notNull(),
    fileName: text("file_name").notNull(),
    kind: text("kind").$type<OfficeFileKind>().notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull().default(0),
    readOnly: boolean("read_only").notNull().default(false),
    currentVersion: integer("current_version").notNull().default(1),
    snapshot: jsonb("snapshot").$type<OfficeContentSnapshot>().notNull(),
    yjsStateBase64: text("yjs_state_base64"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("office_documents_file_id_idx").on(table.fileId),
    index("office_documents_owner_idx").on(table.ownerId),
  ],
);

export const officeDocumentShares = pgTable(
  "office_document_shares",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => officeDocuments.id, { onDelete: "cascade" }),
    scopeType: text("scope_type").$type<OfficeShareScope>().notNull(),
    scopeId: text("scope_id").notNull(),
    scopeLabel: text("scope_label").notNull(),
    role: text("role").$type<OfficeShareRole>().notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("office_document_shares_unique_idx").on(
      table.documentId,
      table.scopeType,
      table.scopeId,
    ),
    index("office_document_shares_scope_idx").on(
      table.scopeType,
      table.scopeId,
    ),
  ],
);

export const officeDocumentVersions = pgTable(
  "office_document_versions",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => officeDocuments.id, { onDelete: "cascade" }),
    versionNumber: integer("version_number").notNull(),
    actorId: text("actor_id").notNull(),
    actorName: text("actor_name").notNull(),
    actorKind: text("actor_kind").$type<OfficeActorKind>().notNull(),
    summary: text("summary").notNull(),
    diff: jsonb("diff").$type<OfficeDiffSummary>().notNull(),
    snapshot: jsonb("snapshot").$type<OfficeContentSnapshot>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("office_document_versions_doc_ver_idx").on(
      table.documentId,
      table.versionNumber,
    ),
  ],
);

export const officeDocumentComments = pgTable(
  "office_document_comments",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => officeDocuments.id, { onDelete: "cascade" }),
    parentId: text("parent_id"),
    authorId: text("author_id").notNull(),
    authorName: text("author_name").notNull(),
    authorKind: text("author_kind").$type<OfficeActorKind>().notNull(),
    body: text("body").notNull(),
    mentions: jsonb("mentions").$type<string[]>().notNull().default([]),
    anchor: jsonb("anchor").$type<OfficeCommentAnchor | null>(),
    resolved: boolean("resolved").notNull().default(false),
    resolvedBy: text("resolved_by"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("office_document_comments_doc_idx").on(table.documentId)],
);

export const officeSheetLocks = pgTable(
  "office_sheet_locks",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => officeDocuments.id, { onDelete: "cascade" }),
    sheetId: text("sheet_id").notNull(),
    holderId: text("holder_id").notNull(),
    holderName: text("holder_name").notNull(),
    holderKind: text("holder_kind").$type<OfficeActorKind>().notNull(),
    acquiredAt: timestamp("acquired_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    requestedBy: jsonb("requested_by")
      .$type<Array<{ userId: string; userName: string; requestedAt: string }>>()
      .notNull()
      .default([]),
  },
  (table) => [
    uniqueIndex("office_sheet_locks_doc_sheet_idx").on(
      table.documentId,
      table.sheetId,
    ),
  ],
);
