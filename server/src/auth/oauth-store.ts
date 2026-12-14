import { eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { verifications } from "../db/schema";

/**
 * The short-lived facts of an app sign-in: an authorization code, the two tokens, the person's
 * consent and a consent request waiting for an answer.
 *
 * They live in `verifications`, Better Auth's own table for values that are used once and expire.
 * It has what this needs — an id, a JSON body and an expiry — and using it means the authorization
 * server adds no table and no migration to a deployment that may be running several replicas. The
 * ids are namespaced (`oauth:…`) and never collide with Better Auth's own identifiers.
 *
 * Only a hash of a code or token is ever an id. The value the person's app holds leaves this server
 * once, in its response, and a database read afterwards cannot mint another.
 */
export type StoredOAuthFact = {
  value: unknown;
  expiresAt: Date;
};

export type OAuthStore = {
  put: (id: string, value: unknown, expiresAt: Date) => Promise<void>;
  /** Reads and removes in one statement, so two replicas cannot both consume a code or a token. */
  take: (id: string) => Promise<StoredOAuthFact | null>;
  get: (id: string) => Promise<StoredOAuthFact | null>;
  remove: (id: string) => Promise<void>;
};

function parsed(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function createOAuthStore(
  database: Database,
  now: () => Date = () => new Date(),
): OAuthStore {
  return {
    async put(id, value, expiresAt) {
      const body = JSON.stringify(value);
      await database
        .insert(verifications)
        .values({
          id,
          identifier: "openbot-oauth",
          value: body,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: verifications.id,
          set: {
            value: body,
            expiresAt,
            updatedAt: new Date(),
          },
        });
    },

    async take(id) {
      const [row] = await database
        .delete(verifications)
        .where(eq(verifications.id, id))
        .returning({
          value: verifications.value,
          expiresAt: verifications.expiresAt,
        });
      if (!row || row.expiresAt.getTime() <= now().getTime()) return null;
      return { value: parsed(row.value), expiresAt: row.expiresAt };
    },

    async get(id) {
      const [row] = await database
        .select({
          value: verifications.value,
          expiresAt: verifications.expiresAt,
        })
        .from(verifications)
        .where(eq(verifications.id, id))
        .limit(1);
      if (!row) return null;
      if (row.expiresAt.getTime() <= now().getTime()) {
        await database.delete(verifications).where(eq(verifications.id, id));
        return null;
      }
      return { value: parsed(row.value), expiresAt: row.expiresAt };
    },

    async remove(id) {
      await database.delete(verifications).where(eq(verifications.id, id));
    },
  };
}
