/**
 * Persistent server-side idempotency store for interactive A2UI actions (`sendId`, #798).
 *
 * Uses PostgreSQL (`a2ui_action_dedup`) with an atomic unique constraint on
 * `(person_id, thread_id, send_id)` and a default 24-hour TTL so double-clicks, reconnect
 * retries, and server restarts never replay the same action, while isolating different people
 * in the same thread.
 */
import { and, eq, lte } from "drizzle-orm";
import type { Database } from "./db/client";
import { a2uiActionDedup } from "./db/schema/a2ui-actions";

export const DEFAULT_A2UI_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;

export type PersistentA2UIActionDeduplicator = {
  /**
   * Atomically claims `(personId, threadId, sendId)`.
   * Returns `true` if this is the first claim within the TTL window, `false` if already claimed.
   */
  claim: (
    personId: string,
    threadId: string,
    sendId: string,
    resultJson?: unknown,
  ) => Promise<boolean>;
  /** Returns `true` when an unexpired entry already exists for `(personId, threadId, sendId)`. */
  isDuplicate: (
    personId: string,
    threadId: string,
    sendId: string,
  ) => Promise<boolean>;
  /** Removes expired rows from the store. */
  pruneExpired: () => Promise<number>;
};

export function createPostgresA2UIActionDeduplicator(
  db: Database,
  options?: { ttlMs?: number; now?: () => number },
): PersistentA2UIActionDeduplicator {
  const ttlMs = options?.ttlMs ?? DEFAULT_A2UI_DEDUP_TTL_MS;
  const now = options?.now ?? (() => Date.now());

  return {
    async claim(personId, threadId, sendId, resultJson) {
      const currentMs = now();
      const nowDate = new Date(currentMs);
      const expiresAt = new Date(currentMs + ttlMs);

      // Clear any expired entry for this exact key so an expired sendId can be reclaimed cleanly.
      await db
        .delete(a2uiActionDedup)
        .where(
          and(
            eq(a2uiActionDedup.personId, personId),
            eq(a2uiActionDedup.threadId, threadId),
            eq(a2uiActionDedup.sendId, sendId),
            lte(a2uiActionDedup.expiresAt, nowDate),
          ),
        );

      const inserted = await db
        .insert(a2uiActionDedup)
        .values({
          personId,
          threadId,
          sendId,
          resultJson: resultJson ?? null,
          createdAt: nowDate,
          expiresAt,
        })
        .onConflictDoNothing({
          target: [
            a2uiActionDedup.personId,
            a2uiActionDedup.threadId,
            a2uiActionDedup.sendId,
          ],
        })
        .returning({ sendId: a2uiActionDedup.sendId });

      return inserted.length > 0;
    },

    async isDuplicate(personId, threadId, sendId) {
      const nowDate = new Date(now());
      const rows = await db
        .select({ expiresAt: a2uiActionDedup.expiresAt })
        .from(a2uiActionDedup)
        .where(
          and(
            eq(a2uiActionDedup.personId, personId),
            eq(a2uiActionDedup.threadId, threadId),
            eq(a2uiActionDedup.sendId, sendId),
          ),
        )
        .limit(1);
      const row = rows[0];
      if (!row) return false;
      return row.expiresAt.getTime() > nowDate.getTime();
    },

    async pruneExpired() {
      const nowDate = new Date(now());
      const deleted = await db
        .delete(a2uiActionDedup)
        .where(lte(a2uiActionDedup.expiresAt, nowDate))
        .returning({ sendId: a2uiActionDedup.sendId });
      return deleted.length;
    },
  };
}

/**
 * Backing-store adapter for unit tests (simulates persistence across process restarts when two
 * deduplicator instances share the same backing map).
 */
export function createBackingMapA2UIActionDeduplicator(
  backing: Map<string, { expiresAt: number; resultJson?: unknown }> = new Map(),
  options?: { ttlMs?: number; now?: () => number },
): PersistentA2UIActionDeduplicator {
  const ttlMs = options?.ttlMs ?? DEFAULT_A2UI_DEDUP_TTL_MS;
  const now = options?.now ?? (() => Date.now());
  const keyFor = (personId: string, threadId: string, sendId: string) =>
    `${personId}::${threadId}::${sendId}`;

  return {
    async claim(personId, threadId, sendId, resultJson) {
      const current = now();
      const key = keyFor(personId, threadId, sendId);
      const existing = backing.get(key);
      if (existing && existing.expiresAt > current) {
        return false;
      }
      backing.set(key, { expiresAt: current + ttlMs, resultJson });
      return true;
    },

    async isDuplicate(personId, threadId, sendId) {
      const current = now();
      const key = keyFor(personId, threadId, sendId);
      const existing = backing.get(key);
      if (!existing) return false;
      if (existing.expiresAt <= current) {
        backing.delete(key);
        return false;
      }
      return true;
    },

    async pruneExpired() {
      const current = now();
      let removed = 0;
      for (const [k, v] of backing) {
        if (v.expiresAt <= current) {
          backing.delete(k);
          removed += 1;
        }
      }
      return removed;
    },
  };
}
