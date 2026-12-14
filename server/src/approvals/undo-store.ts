import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { approvalUndos } from "../db/schema/approvals";
import type { ApprovalUndoFile, ApprovalUndoState } from "./types";

/**
 * An Auto deletion that can be put back (#627), as it is kept between server restarts.
 *
 * THE ROW IS THE LIST. `list` is what the conversation's "Apagou · Desfazer" reads, and it must
 * survive the update that restarts the server on a Mac. The desktop is still the side with the
 * Trash; `files` is what it reported, so a new server instance can ask it to restore without
 * holding anything in memory.
 */
export type ApprovalUndoRecord = {
  id: string;
  ownerUserId: string;
  botId: string;
  threadId: string | null;
  label: string;
  files: ApprovalUndoFile[];
  state: ApprovalUndoState;
  createdAt: Date;
};

export type ApprovalUndoStore = {
  create(row: ApprovalUndoRecord): Promise<void>;
  list(ownerUserId: string): Promise<ApprovalUndoRecord[]>;
  get(ownerUserId: string, id: string): Promise<ApprovalUndoRecord | undefined>;
  setState(
    ownerUserId: string,
    id: string,
    state: ApprovalUndoState,
  ): Promise<void>;
  /** Restored rows and rows older than seven days leave the list for good. */
  cleanup(ownerUserId: string): Promise<void>;
};

const OLDER_THAN_A_WEEK = sql`now() - interval '7 days'`;
const STALE_RESTORE = sql`now() - interval '10 minutes'`;

export function createApprovalUndoStore(database: Database): ApprovalUndoStore {
  const owned = (owner: string, id: string) =>
    and(eq(approvalUndos.ownerUserId, owner), eq(approvalUndos.id, id));
  return {
    async create(row) {
      await database.insert(approvalUndos).values(row).onConflictDoNothing();
    },
    async list(owner) {
      return database
        .select()
        .from(approvalUndos)
        .where(
          and(
            eq(approvalUndos.ownerUserId, owner),
            // A row being restored is still on offer until the desktop answers.
            or(
              eq(approvalUndos.state, "available"),
              eq(approvalUndos.state, "gone"),
              eq(approvalUndos.state, "restoring"),
            ),
          ),
        )
        .orderBy(desc(approvalUndos.createdAt))
        .limit(20);
    },
    async get(owner, id) {
      const [row] = await database
        .select()
        .from(approvalUndos)
        .where(owned(owner, id))
        .limit(1);
      return row;
    },
    async setState(owner, id, state) {
      await database
        .update(approvalUndos)
        .set({ state })
        .where(owned(owner, id));
    },
    async cleanup(owner) {
      // A server that died mid-restore left the row `restoring`; after the operation window it is
      // offered again rather than stuck for ever. (`restore` itself is idempotent on the desktop:
      // it refuses a file that is already back.)
      await database
        .update(approvalUndos)
        .set({ state: "available" })
        .where(
          and(
            eq(approvalUndos.ownerUserId, owner),
            eq(approvalUndos.state, "restoring"),
            lt(approvalUndos.createdAt, STALE_RESTORE),
          ),
        );
      await database
        .delete(approvalUndos)
        .where(
          and(
            eq(approvalUndos.ownerUserId, owner),
            or(
              eq(approvalUndos.state, "restored"),
              lt(approvalUndos.createdAt, OLDER_THAN_A_WEEK),
            ),
          ),
        );
    },
  };
}
