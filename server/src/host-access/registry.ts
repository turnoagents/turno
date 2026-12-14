/**
 * The durable record behind the company's Folders tab (#551).
 *
 * The row keeps the permission, never the folder's path: a path is the desktop's to know and reaches
 * this server only in memory (see `schema.ts` and #206). This module has no field for it, and no
 * caller may add one: the admin screen joins the live grant for the path while the member's computer
 * is connected, and shows the name alone when it is not.
 *
 * Every write here is one grant's lifecycle. A grant is created once, may be seen again on a
 * desktop restore, and ends once; `revoked_at` is the line between the two, and a revoked grant is
 * never brought back by a restore.
 */
import {
  and,
  desc,
  eq,
  ilike,
  isNull,
  lt,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { Database } from "../db/client";
import { agents, hostAccessGrants, users } from "../db/schema";
import type { HostAccessEndedReason } from "../db/schema/host-access";

export class HostAccessRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostAccessRegistryError";
  }
}

export type HostAccessGrantRecord = {
  id: string;
  ownerUserId: string;
  memberName: string;
  memberEmail: string | null;
  botId: string;
  botName: string;
  displayName: string;
  writable: boolean;
  grantedAt: Date;
  lastSeenAt: Date | null;
  revokedAt: Date | null;
  revokedByUserId: string | null;
  endedReason: HostAccessEndedReason | null;
};

export type HostAccessGrantInput = {
  id: string;
  ownerUserId: string;
  memberName: string;
  botId: string;
  botName: string;
  displayName: string;
  writable: boolean;
};

export type HostAccessGrantList = {
  grants: HostAccessGrantRecord[];
  nextCursor: string | null;
};

type Cursor = { at: Date; id: string };

/** A cursor the client got from us, and cannot usefully forge into a different page. */
function encodeCursor(row: Pick<HostAccessGrantRecord, "grantedAt" | "id">) {
  return Buffer.from(
    JSON.stringify({ at: row.grantedAt.toISOString(), id: row.id }),
    "utf8",
  ).toString("base64url");
}

function decodeCursor(raw: string | undefined): Cursor | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as { at?: unknown; id?: unknown };
    if (typeof parsed.at !== "string" || typeof parsed.id !== "string")
      throw new Error("shape");
    const at = new Date(parsed.at);
    if (Number.isNaN(at.getTime()) || !parsed.id) throw new Error("value");
    return { at, id: parsed.id };
  } catch {
    throw new HostAccessRegistryError("That page cursor is not valid.");
  }
}

const row = {
  id: hostAccessGrants.id,
  ownerUserId: hostAccessGrants.ownerUserId,
  memberName: sql<string>`coalesce(${users.name}, ${hostAccessGrants.memberName})`,
  memberEmail: users.email,
  botId: hostAccessGrants.botId,
  botName: sql<string>`coalesce(${agents.name}, ${hostAccessGrants.botName})`,
  displayName: hostAccessGrants.displayName,
  writable: hostAccessGrants.writable,
  grantedAt: hostAccessGrants.grantedAt,
  lastSeenAt: hostAccessGrants.lastSeenAt,
  revokedAt: hostAccessGrants.revokedAt,
  revokedByUserId: hostAccessGrants.revokedByUserId,
  endedReason: hostAccessGrants.endedReason,
};

export function createHostAccessRegistry(database: Database) {
  const find = async (
    id: string,
  ): Promise<HostAccessGrantRecord | undefined> => {
    const [record] = await database
      .select(row)
      .from(hostAccessGrants)
      .leftJoin(users, eq(users.id, hostAccessGrants.ownerUserId))
      .leftJoin(agents, eq(agents.id, hostAccessGrants.botId))
      .where(eq(hostAccessGrants.id, id))
      .limit(1);
    return record;
  };

  return {
    /** Create a grant, or confirm one the desktop restored without changing its end state. */
    async record(input: HostAccessGrantInput): Promise<void> {
      await database
        .insert(hostAccessGrants)
        .values({
          id: input.id,
          ownerUserId: input.ownerUserId,
          memberName: input.memberName,
          botId: input.botId,
          botName: input.botName,
          displayName: input.displayName,
          writable: input.writable,
          grantedAt: new Date(),
          lastSeenAt: new Date(),
        })
        .onConflictDoUpdate({
          target: hostAccessGrants.id,
          // A restore confirms the grant is still there; it never clears a revocation.
          set: { lastSeenAt: new Date() },
        });
    },

    async markSeen(id: string): Promise<void> {
      await database
        .update(hostAccessGrants)
        .set({ lastSeenAt: new Date() })
        .where(eq(hostAccessGrants.id, id));
    },

    find,

    /** Whether a revoked row exists, for the restore route to refuse a grant before it reopens. */
    async isRevoked(id: string): Promise<boolean> {
      const [record] = await database
        .select({ revokedAt: hostAccessGrants.revokedAt })
        .from(hostAccessGrants)
        .where(eq(hostAccessGrants.id, id))
        .limit(1);
      return record?.revokedAt != null;
    },

    /** End one grant. Returns undefined when it is missing; an already-ended row is returned as is. */
    async revoke(
      id: string,
      byUserId: string,
      reason: HostAccessEndedReason = "revoked",
    ): Promise<HostAccessGrantRecord | undefined> {
      await database
        .update(hostAccessGrants)
        .set({
          revokedAt: new Date(),
          revokedByUserId: byUserId,
          endedReason: reason,
        })
        .where(
          and(eq(hostAccessGrants.id, id), isNull(hostAccessGrants.revokedAt)),
        );
      return find(id);
    },

    /** End every live grant of one member; returns the rows that were ended. */
    async stop(
      ownerUserId: string,
      byUserId: string,
      reason: HostAccessEndedReason = "stopped",
    ): Promise<HostAccessGrantRecord[]> {
      const ended = await database
        .update(hostAccessGrants)
        .set({
          revokedAt: new Date(),
          revokedByUserId: byUserId,
          endedReason: reason,
        })
        .where(
          and(
            eq(hostAccessGrants.ownerUserId, ownerUserId),
            isNull(hostAccessGrants.revokedAt),
          ),
        )
        .returning({ id: hostAccessGrants.id });
      const rows = await Promise.all(ended.map((entry) => find(entry.id)));
      return rows.filter(
        (entry): entry is HostAccessGrantRecord => entry !== undefined,
      );
    },

    /**
     * The desktop of one member came back with the grants it held. Any live row of that member that
     * is absent ended while the desktop was away (a revoke from another tab, a Stop): it is marked
     * `not_restored`, never silently kept. `held` is the ids the server accepted for that member.
     */
    async reconcileRestored(
      ownerUserId: string | null,
      held: readonly string[],
    ): Promise<HostAccessGrantRecord[]> {
      const where = and(
        ownerUserId === null
          ? sql`true`
          : eq(hostAccessGrants.ownerUserId, ownerUserId),
        isNull(hostAccessGrants.revokedAt),
        held.length > 0
          ? notInArray(hostAccessGrants.id, [...held])
          : sql`true`,
      );
      const ended = await database
        .update(hostAccessGrants)
        .set({
          revokedAt: new Date(),
          endedReason: "not_restored",
        })
        .where(where)
        .returning({ id: hostAccessGrants.id });
      const rows = await Promise.all(ended.map((entry) => find(entry.id)));
      return rows.filter(
        (entry): entry is HostAccessGrantRecord => entry !== undefined,
      );
    },

    /** The admin list: current by default, searchable by person, Bot or folder name. */
    async list(input: {
      q?: string;
      state?: "current" | "all";
      limit: number;
      cursor?: string;
    }): Promise<HostAccessGrantList> {
      const cursor = decodeCursor(input.cursor);
      const query = input.q?.trim();
      const states = [];
      if (input.state !== "all")
        states.push(isNull(hostAccessGrants.revokedAt));
      if (cursor)
        states.push(
          or(
            lt(hostAccessGrants.grantedAt, cursor.at),
            and(
              eq(hostAccessGrants.grantedAt, cursor.at),
              lt(hostAccessGrants.id, cursor.id),
            ),
          ),
        );
      if (query)
        states.push(
          or(
            ilike(users.name, `%${query}%`),
            ilike(users.email, `%${query}%`),
            ilike(hostAccessGrants.memberName, `%${query}%`),
            ilike(agents.name, `%${query}%`),
            ilike(hostAccessGrants.botName, `%${query}%`),
            ilike(hostAccessGrants.displayName, `%${query}%`),
          ),
        );
      const rows = await database
        .select(row)
        .from(hostAccessGrants)
        .leftJoin(users, eq(users.id, hostAccessGrants.ownerUserId))
        .leftJoin(agents, eq(agents.id, hostAccessGrants.botId))
        .where(states.length > 0 ? and(...states) : undefined)
        .orderBy(desc(hostAccessGrants.grantedAt), desc(hostAccessGrants.id))
        .limit(input.limit + 1);
      const hasMore = rows.length > input.limit;
      const grants = hasMore ? rows.slice(0, input.limit) : rows;
      const last = grants.at(-1);
      return {
        grants,
        nextCursor: hasMore && last ? encodeCursor(last) : null,
      };
    },
  };
}

export type HostAccessRegistry = ReturnType<typeof createHostAccessRegistry>;
