import type {
  BoardEventActorKind,
  BoardEventAttachment,
  BoardFailureReason,
  BoardItemEventKind,
} from "@openbot/shared/board-stage2";
import { sql } from "drizzle-orm";
import {
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { type BoardStatus, boardItems } from "./board";
import { users } from "./core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

/**
 * Append-only activity timeline for board items (#703).
 *
 * Events are written at the hook points where state changes occur (create, move, start, agent
 * turn completion, agent failure, approve, request changes, person comment) and are never mutated
 * or deleted directly (only cascaded when an unstarted card itself is deleted).
 */
export const boardItemEvents = pgTable(
  "board_item_events",
  {
    id: text("id").primaryKey(),
    itemId: text("item_id")
      .notNull()
      .references(() => boardItems.id, { onDelete: "cascade" }),
    kind: text("kind").$type<BoardItemEventKind>().notNull(),
    actorKind: text("actor_kind").$type<BoardEventActorKind>().notNull(),
    actorId: text("actor_id"),
    bodyMd: text("body_md"),
    fromStatus: text("from_status").$type<BoardStatus | null>(),
    toStatus: text("to_status").$type<BoardStatus | null>(),
    attachments: jsonb("attachments")
      .$type<BoardEventAttachment[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    failureReason: text("failure_reason").$type<BoardFailureReason | null>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("board_item_events_item_created_idx").on(
      table.itemId,
      table.createdAt,
      table.id,
    ),
    index("board_item_events_item_kind_idx").on(table.itemId, table.kind),
    check(
      "board_item_events_kind_check",
      sql`${table.kind} IN ('created', 'moved', 'agent_started', 'agent_comment', 'moved_to_review', 'approved', 'changes_requested', 'person_comment')`,
    ),
    check(
      "board_item_events_actor_kind_check",
      sql`${table.actorKind} IN ('person', 'agent', 'system')`,
    ),
    check(
      "board_item_events_failure_reason_check",
      sql`${table.failureReason} IS NULL OR ${table.failureReason} IN ('model_outside_plan', 'quota_exceeded', 'computer_offline', 'timeout', 'unknown')`,
    ),
  ],
);

/**
 * Files attached to board item comments and change requests.
 *
 * Scoped directly to `board_items.id` so visibility always follows the card's own visibility rule
 * (anyone who cannot see the task receives 404). When a change request carries attachments to an
 * agent, the bytes/storage pointer are bridged into the task's channel so the model turn can read
 * them with the same attachment pipeline as conversation messages.
 */
export const boardItemAttachments = pgTable(
  "board_item_attachments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    itemId: text("item_id")
      .notNull()
      .references(() => boardItems.id, { onDelete: "cascade" }),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    bytes: bytea("bytes"),
    storage: text("storage").notNull().default("postgres"),
    storageKey: text("storage_key"),
    sha256: text("sha256"),
    kind: text("kind").notNull().default("other"),
    attachedAt: timestamp("attached_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("board_item_attachments_item_created_idx").on(
      table.itemId,
      table.createdAt,
    ),
    index("board_item_attachments_uploader_staged_idx").on(
      table.uploadedBy,
      table.attachedAt,
    ),
  ],
);
