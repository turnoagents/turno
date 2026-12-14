/**
 * A person's folders of agents (`#128` item e, server side).
 *
 * WHAT A FOLDER IS, AND IS NOT. It groups AGENTS in the sidebar's second column — "Financeiro" with
 * Ledger and Orion inside — not conversations. It is the person's own arrangement: two people with
 * access to the same Bot may file it differently, or not at all, and one person's folders are
 * invisible to everybody else. That is why the owner is on the folder and every read filters on it.
 *
 * ONE FOLDER PER AGENT, PER PERSON. `agent_folder_member` is unique on `(ownerUserId, agentId)`, so
 * "which folder is this Bot in" has one answer instead of a choice between two. Moving a Bot to
 * another folder is therefore an update of that row, not an insert — and the route says so.
 *
 * NO CASCADE FROM `agents`. A Bot that is deleted or that this person loses access to must leave the
 * folder without taking the folder with it, so the membership is keyed by the agent id with
 * `on delete cascade` on the AGENT only: the row goes, the folder stays. The read also joins the
 * agent's visibility, so an agent somebody can no longer see is not listed inside a folder.
 */
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { agents, users } from "./core";

export const agentFolders = pgTable(
  "agent_folder",
  {
    id: text("id").primaryKey(),
    /** Whose arrangement this is. Every read and write is scoped to it. */
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** What the person called it. Unique per person, case-insensitively (see the index below). */
    name: text("name").notNull(),
    /** Where the folder sits among this person's folders, smallest first. */
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    /*
     * ONE "FINANCEIRO" PER PERSON. The comparison is `lower(name)`, because "Financeiro" and
     * "financeiro" are the same folder to a reader, and two of them in a list is a bug the person
     * cannot fix by trying again. A unique index on the expression is what makes that true in the
     * database rather than only in the route.
     */
    uniqueIndex("agent_folder_owner_name_key").on(
      table.ownerUserId,
      sql`lower(${table.name})`,
    ),
    index("agent_folder_owner_position_idx").on(
      table.ownerUserId,
      table.position,
    ),
  ],
);

/**
 * Which agents are in which folder, for one person.
 *
 * `position` orders the agents inside a folder, so "Financeiro" can lead with the Bot the person
 * thinks of first. The primary key is `(ownerUserId, agentId)`: a Bot is in at most one folder of one
 * person, and asking "is this Bot filed" is one index lookup.
 */
export const agentFolderMembers = pgTable(
  "agent_folder_member",
  {
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    folderId: text("folder_id")
      .notNull()
      .references(() => agentFolders.id, { onDelete: "cascade" }),
    /** Where the agent sits inside its folder, smallest first. */
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.ownerUserId, table.agentId] }),
    index("agent_folder_member_folder_idx").on(table.folderId, table.position),
  ],
);
