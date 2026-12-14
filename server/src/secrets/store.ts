import { and, desc, eq, isNull, sql } from "drizzle-orm";
import {
  type CredentialExecutor,
  decryptSecret,
  encryptSecret,
} from "../credentials";
import type { Database } from "../db/client";
import { secretRequests, secrets } from "../db/schema";

/**
 * The person's own secrets, for their Bots.
 *
 * WHAT THIS MODULE OWNS. A value is encrypted on the way in and never leaves: no function here
 * returns a plaintext to a caller that is not the one materialising it for a command, and no route
 * built on it does either. The rest of the server deals in names, scope and state.
 *
 * WHAT IT DOES NOT OWN. Where the value is materialised. A Bot's command runs in another container
 * (see the design note), so the file is written by that computer, not here: `materialize` hands the
 * plaintext to the caller, which is the one that has a channel to it, and drops it.
 */
export type SecretScope = "person" | "agent";

/** The name a command reads. The rule is the server's; the model cannot widen it. */
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

/** Longest value accepted. A PEM certificate fits; a file does not. */
export const SECRET_VALUE_MAX_BYTES = 8 * 1024;

/** How long a request waits for the person before it is expired. */
export const REQUEST_TTL_MS = 15 * 60 * 1000;

/** What a route may show about a secret. Never the value, never the file path. */
export type SecretView = {
  id: string;
  name: string;
  title: string;
  scope: SecretScope;
  agentId: string | null;
  updatedAt: Date;
  lastUsedAt: Date | null;
};

/** What a request may show. Never the value. */
export type SecretRequestView = {
  id: string;
  name: string;
  title: string;
  scope: SecretScope;
  status: string;
  createdAt: Date;
  expiresAt: Date;
};

/** A live secret, decrypted, for the one caller that materialises it. Never serialised. */
export type UsableSecret = {
  id: string;
  name: string;
  scope: SecretScope;
  value: string;
};

export type SecretStore = ReturnType<typeof createSecretStore>;

export function createSecretStore(database: Database, encryptionKey: string) {
  /**
   * The live secret a Bot may use for this name.
   *
   * NARROW WINS. A secret saved for this Bot answers before the person-wide one with the same name;
   * otherwise "only this Bot" would be a label rather than a rule. A revoked row never answers.
   */
  const findLive = async (
    ownerUserId: string,
    agentId: string,
    name: string,
  ) => {
    const rows = await database
      .select()
      .from(secrets)
      .where(
        and(
          eq(secrets.ownerUserId, ownerUserId),
          eq(secrets.name, name),
          isNull(secrets.revokedAt),
          sql`(${secrets.agentId} IS NULL OR ${secrets.agentId} = ${agentId})`,
        ),
      )
      .orderBy(sql`${secrets.agentId} IS NULL`);
    return rows[0] ?? null;
  };

  return {
    /** Names, scope and dates — never a value. Ordered as the list shows them. */
    list: async (ownerUserId: string): Promise<SecretView[]> => {
      const rows = await database
        .select()
        .from(secrets)
        .where(
          and(eq(secrets.ownerUserId, ownerUserId), isNull(secrets.revokedAt)),
        )
        .orderBy(desc(secrets.updatedAt));
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        title: row.title,
        scope: row.agentId ? ("agent" as const) : ("person" as const),
        agentId: row.agentId,
        updatedAt: row.updatedAt,
        lastUsedAt: row.lastUsedAt,
      }));
    },

    /**
     * Encrypt and keep, replacing a live row with the same (owner, scope, name).
     *
     * ONE TRANSACTION, because retiring the old value and storing the new one are one decision: a
     * crash between two writes would leave a revoked secret with no replacement, or two live rows
     * fighting the unique index. The caller is holding the person's answer, so it joins this
     * transaction when it has one of its own.
     */
    save: async (
      input: {
        ownerUserId: string;
        agentId: string | null;
        name: string;
        title: string;
        value: string;
      },
      executor?: CredentialExecutor,
    ) => {
      const encrypted = await encryptSecret(encryptionKey, input.value);
      const write = async (tx: CredentialExecutor) => {
        await tx
          .update(secrets)
          .set({ revokedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(secrets.ownerUserId, input.ownerUserId),
              isNull(secrets.revokedAt),
              eq(secrets.name, input.name),
              input.agentId === null
                ? isNull(secrets.agentId)
                : eq(secrets.agentId, input.agentId),
            ),
          );
        const [row] = await tx
          .insert(secrets)
          .values({
            ownerUserId: input.ownerUserId,
            agentId: input.agentId,
            name: input.name,
            title: input.title,
            encryptedValue: encrypted,
            keyId: "v1",
          })
          .returning();
        if (!row) throw new Error("secret_save_failed");
        return {
          id: row.id,
          name: row.name,
          title: row.title,
          scope: (row.agentId ? "agent" : "person") as SecretScope,
          agentId: row.agentId,
          updatedAt: row.updatedAt,
          lastUsedAt: row.lastUsedAt,
        } satisfies SecretView;
      };
      return executor ? write(executor) : database.transaction(write);
    },

    /**
     * The plaintext, for the one caller that materialises it, and the moment it is used.
     *
     * `markUsed` is written first: a use that is about to happen is a fact even if the write of the
     * file then fails, and the audit trail should say so. Nothing here logs or returns the value to
     * a route.
     */
    materialize: async (input: {
      ownerUserId: string;
      agentId: string;
      name: string;
    }): Promise<UsableSecret | null> => {
      const row = await findLive(input.ownerUserId, input.agentId, input.name);
      if (!row) return null;
      const value = await decryptSecret(encryptionKey, row.encryptedValue);
      await database
        .update(secrets)
        .set({ lastUsedAt: new Date() })
        .where(eq(secrets.id, row.id));
      return {
        id: row.id,
        name: row.name,
        scope: row.agentId ? "agent" : "person",
        value,
      };
    },

    /** Whether a name is already covered, without decrypting anything: the card's "asks or not". */
    exists: async (input: {
      ownerUserId: string;
      agentId: string;
      name: string;
    }) =>
      (await findLive(input.ownerUserId, input.agentId, input.name)) !== null,

    /**
     * The plaintexts this Bot may use, for the redactor — never for a route, a log or an event.
     *
     * The same scope rule as {@link findLive}: a person-wide secret plus the ones saved for this Bot.
     * No `agentId` means only the person-wide ones, which is what a person-authored memory or a
     * DM preview may contain. A row that no longer decrypts (a rotated key) is skipped rather than
     * failing the redactor: one unreadable secret must not stop the text from being masked.
     */
    redactionValues: async (
      ownerUserId: string,
      agentId: string | null,
    ): Promise<string[]> => {
      const rows = await database
        .select()
        .from(secrets)
        .where(
          and(
            eq(secrets.ownerUserId, ownerUserId),
            isNull(secrets.revokedAt),
            agentId === null || agentId === ""
              ? isNull(secrets.agentId)
              : sql`(${secrets.agentId} IS NULL OR ${secrets.agentId} = ${agentId})`,
          ),
        );
      const values: string[] = [];
      for (const row of rows) {
        try {
          values.push(await decryptSecret(encryptionKey, row.encryptedValue));
        } catch {
          // A value this process cannot read is not a reason to leave the readable ones unmasked.
        }
      }
      return values;
    },

    revoke: async (ownerUserId: string, id: string) => {
      const [row] = await database
        .update(secrets)
        .set({ revokedAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(secrets.ownerUserId, ownerUserId),
            eq(secrets.id, id),
            isNull(secrets.revokedAt),
          ),
        )
        .returning({ id: secrets.id });
      return row !== undefined;
    },

    /* ---- the requests: the card in the chat, and the turn waiting on it ---- */

    openRequest: async (input: {
      ownerUserId: string;
      botId: string;
      threadId: string | null;
      name: string;
      title: string;
      scope: SecretScope;
      toolCallId: string | null;
      continuation: Record<string, unknown> | null;
    }) => {
      /*
       * A second card for a name already on screen replaces the first rather than stacking beside
       * it: two open cards would both claim the same saved secret. The partial unique index makes
       * the write safe against two runs asking at once.
       */
      await database
        .update(secretRequests)
        .set({ status: "superseded", resolvedAt: new Date() })
        .where(
          and(
            eq(secretRequests.ownerUserId, input.ownerUserId),
            eq(secretRequests.botId, input.botId),
            eq(secretRequests.name, input.name),
            eq(secretRequests.status, "pending"),
          ),
        );
      const [row] = await database
        .insert(secretRequests)
        .values({
          ...input,
          expiresAt: new Date(Date.now() + REQUEST_TTL_MS),
        })
        .returning();
      if (!row) throw new Error("secret_request_failed");
      return row;
    },

    /** The owner's own request, or null — another person's id is indistinguishable from a missing one. */
    getRequest: async (ownerUserId: string, id: string) => {
      const [row] = await database
        .select()
        .from(secretRequests)
        .where(
          and(
            eq(secretRequests.ownerUserId, ownerUserId),
            eq(secretRequests.id, id),
          ),
        )
        .limit(1);
      return row ?? null;
    },

    /** The owner's open requests, narrowed to one conversation when the caller names one. */
    pendingFor: async (ownerUserId: string, threadId: string | null) => {
      const rows = await database
        .select()
        .from(secretRequests)
        .where(
          and(
            eq(secretRequests.ownerUserId, ownerUserId),
            threadId === null
              ? sql`true`
              : eq(secretRequests.threadId, threadId),
            eq(secretRequests.status, "pending"),
          ),
        )
        .orderBy(desc(secretRequests.createdAt));
      return rows;
    },

    /** Where the file for this request was written, if it was. Never the value. */
    pathFor: async (id: string) => {
      const [row] = await database
        .select({ filePath: secretRequests.filePath })
        .from(secretRequests)
        .where(eq(secretRequests.id, id))
        .limit(1);
      return row?.filePath ?? null;
    },

    /** Remember where the file went, so the card can answer with it while the request lives. */
    setPath: async (id: string, filePath: string) => {
      await database
        .update(secretRequests)
        .set({ filePath })
        .where(eq(secretRequests.id, id));
    },

    resolve: async (
      id: string,
      status: "saved" | "skipped" | "expired",
      secretId: string | null,
    ) => {
      const [row] = await database
        .update(secretRequests)
        .set({ status, resolvedAt: new Date(), secretId })
        .where(
          and(eq(secretRequests.id, id), eq(secretRequests.status, "pending")),
        )
        .returning();
      return row ?? null;
    },
  };
}
