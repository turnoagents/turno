import { sql } from "drizzle-orm";
import {
  bigint,
  check,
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
  vector,
} from "drizzle-orm/pg-core";
import { agents, users } from "./core";
import { jsonb } from "./json";

/** PostgreSQL's `tsvector`, generated from `content` by the migration's SQL function. */
const tsvector = customType<{ data: string; driverData: string }>({
  dataType: () => "tsvector",
});

/**
 * A knowledge base belongs to one person or to the installation (the company).
 *
 * An AGENT IS NOT AN OWNER. It consumes bases through `knowledge_bindings`, and a personal base is
 * never reachable through a Bot somebody else runs: the search resolves the person who started the
 * run, not the Bot's owner. See knowledge/scope.ts, which is the one place that decides this.
 */
export const knowledgeOwner = pgEnum("knowledge_owner", ["person", "company"]);
export const knowledgeSource = pgEnum("knowledge_source", [
  "upload",
  "google_drive",
]);
export const knowledgeDocumentStatus = pgEnum("knowledge_document_status", [
  "queued",
  "extracting",
  "embedding",
  "ready",
  "failed",
]);

export const knowledgeBases = pgTable(
  "knowledge_bases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerType: knowledgeOwner("owner_type").notNull(),
    /** Null for the company's base; the person's id for a personal one. */
    ownerUserId: text("owner_user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /**
     * The embedding model the chunks of this base were written with.
     *
     * Stored per base because a model change invalidates every vector already written: the screen
     * must reindex, never silently mix two vector spaces in one search.
     */
    embeddingProvider: text("embedding_provider"),
    embeddingModel: text("embedding_model"),
    embeddingDimensions: integer("embedding_dimensions")
      .notNull()
      .default(1024),
    /** `ready` once a model is chosen and its account exists; `none` means lexical only. */
    embeddingStatus: text("embedding_status")
      .$type<"ready" | "none">()
      .notNull()
      .default("none"),
    /** A stable code (`no_account`, `provider_unavailable`, ...) the screen translates. */
    embeddingError: text("embedding_error"),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("knowledge_bases_owner_idx").on(table.ownerType, table.ownerUserId),
    check(
      "knowledge_bases_owner_check",
      sql`(${table.ownerType} = 'company' and ${table.ownerUserId} is null) or (${table.ownerType} = 'person' and ${table.ownerUserId} is not null)`,
    ),
  ],
);

export const knowledgeDocuments = pgTable(
  "knowledge_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    baseId: uuid("base_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    sourceType: knowledgeSource("source_type").notNull(),
    /** The Drive file id, or null for an upload. */
    sourceRef: text("source_ref"),
    /** Where a person opens the original, when the source has a URL. */
    sourceUrl: text("source_url"),
    title: text("title").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    pageCount: integer("page_count"),
    status: knowledgeDocumentStatus("status").notNull().default("queued"),
    /** A stable code the screen translates; never the document's text. */
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    /** Relative to KNOWLEDGE_DIR, never an absolute path from a request. */
    storagePath: text("storage_path").notNull(),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("knowledge_documents_base_idx").on(table.baseId, table.createdAt),
    uniqueIndex("knowledge_documents_source_idx").on(
      table.baseId,
      table.sourceType,
      table.sourceRef,
    ),
  ],
);

/**
 * One passage of one document, as it is searched.
 *
 * `embedding` is nullable on purpose: a deployment with no embedding account still ingests and
 * searches lexically. A model change deletes and rewrites these rows; mixing two models in one
 * column would make every distance meaningless.
 *
 * `tsv` and the two search indexes are declared here as well as in migration 0102: the migration
 * creates them, and the schema snapshot must describe them, or the next `drizzle-kit generate`
 * would see a difference that no database has and try to drop them.
 */
export const knowledgeChunks = pgTable(
  "knowledge_chunks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    baseId: uuid("base_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    documentId: uuid("document_id")
      .notNull()
      .references(() => knowledgeDocuments.id, { onDelete: "cascade" }),
    ordinal: integer("ordinal").notNull(),
    content: text("content").notNull(),
    /**
     * The lexical index, generated by PostgreSQL from the unaccented content.
     *
     * The expression names the function created by migration 0102; the column is never written by
     * the application.
     */
    tsv: tsvector("tsv").generatedAlwaysAs(
      sql`to_tsvector('portuguese'::regconfig, openbot_unaccent("content"))`,
    ),
    /** `{page: 3}` for a PDF, `{sheet, rows}` for a spreadsheet, and so on. */
    locator: jsonb("locator")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    tokenCount: integer("token_count").notNull(),
    embedding: vector("embedding", { dimensions: 1024 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("knowledge_chunks_document_ordinal_idx").on(
      table.documentId,
      table.ordinal,
    ),
    index("knowledge_chunks_base_idx").on(table.baseId),
    index("knowledge_chunks_tsv_idx").using("gin", table.tsv),
    index("knowledge_chunks_embedding_idx")
      .using("hnsw", table.embedding.op("vector_cosine_ops"))
      .with({ m: 16, ef_construction: 64 }),
  ],
);

/**
 * Which company bases a Bot may use when nobody is asking.
 *
 * A member's run reaches every company base; a run with no member (the site's visitor, a WhatsApp
 * contact, a routine with no owner) reaches only the bases an administrator bound to that Bot.
 * Personal bases never appear here: they belong to a person, not to a Bot.
 */
export const knowledgeBindings = pgTable(
  "knowledge_bindings",
  {
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    baseId: uuid("base_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.baseId] })],
);

export type KnowledgeBase = typeof knowledgeBases.$inferSelect;
export type KnowledgeDocument = typeof knowledgeDocuments.$inferSelect;
export type KnowledgeChunk = typeof knowledgeChunks.$inferSelect;
export type KnowledgeBinding = typeof knowledgeBindings.$inferSelect;
