/**
 * A person's Library folders (#325).
 *
 * A folder groups the files the person can already see in their conversations. It does not own the
 * file and it does not change who may read it: the listing always joins the conversation's
 * membership, and a placement only says where that person filed the content.
 *
 * PERSONAL, LIKE THE AGENT FOLDERS BESIDE IT. Two people with access to the same conversation may
 * file its files differently; there is no company-owned folder yet. `owner_user_id` is on every
 * read and write.
 *
 * ONE PLACEMENT PER FILE, PER PERSON. `library_placements` is keyed by `(ownerUserId, sha256)`, so a
 * file is in at most one folder for one person. A row with no placement is at the root. Moving a
 * file is an update of that row, not a second folder.
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./core";

export const libraryFolders = pgTable(
  "library_folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Whose arrangement this is. Every read and write is scoped to it. */
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The folder above this one, or null for a folder at the root. */
    parentId: uuid("parent_id").references(
      (): AnyPgColumn => libraryFolders.id,
      {
        onDelete: "cascade",
      },
    ),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // The tree read: every folder one person owns, grouped by its parent.
    index("library_folders_owner_parent_idx").on(
      table.ownerUserId,
      table.parentId,
    ),
    // Two "Contratos" beside each other are the same folder to a reader, whatever the capitals.
    // Root and child names are unique separately because `null` never equals `null` in a unique
    // index, which is why the root case needs its own partial index.
    uniqueIndex("library_folders_root_name_idx")
      .on(table.ownerUserId, sql`lower(${table.name})`)
      .where(sql`${table.parentId} is null`),
    uniqueIndex("library_folders_child_name_idx")
      .on(table.ownerUserId, table.parentId, sql`lower(${table.name})`)
      .where(sql`${table.parentId} is not null`),
  ],
);

/**
 * Where one person filed one file.
 *
 * `sha256` is the Library's item key, not an attachment id: the same content uploaded in two
 * conversations is one item, and moving it moves the item rather than one of the conversation's
 * rows. No foreign key to `attachments` is possible while several rows share the hash; the app
 * writes a placement only after resolving a visible attachment.
 */
export const libraryPlacements = pgTable(
  "library_placements",
  {
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sha256: text("sha256").notNull(),
    folderId: uuid("folder_id")
      .notNull()
      .references(() => libraryFolders.id, { onDelete: "cascade" }),
    placedAt: timestamp("placed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.ownerUserId, table.sha256] }),
    index("library_placements_folder_idx").on(
      table.ownerUserId,
      table.folderId,
    ),
  ],
);
