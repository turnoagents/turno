/**
 * A porta de migração ligada ao Drizzle.
 *
 * Separada do script para que a migração de ida e volta possa ser exercitada contra um banco de
 * teste de verdade, com um driver de objetos em memória, sem subir um bucket.
 */
import { and, asc, eq, isNotNull } from "drizzle-orm";
import type { Database } from "../db/client";
import { attachments } from "../db/schema";
import type { MigrationDirection, MigrationPort } from "./storage-migration";

export function attachmentMigrationPort(database: Database): MigrationPort {
  return {
    async list(direction: MigrationDirection, limit: number) {
      if (direction === "s3") {
        return database
          .select({
            id: attachments.id,
            storage: attachments.storage,
            storageKey: attachments.storageKey,
            bytes: attachments.bytes,
          })
          .from(attachments)
          .where(
            and(
              eq(attachments.storage, "postgres"),
              isNotNull(attachments.bytes),
            ),
          )
          .orderBy(asc(attachments.createdAt), asc(attachments.id))
          .limit(limit);
      }
      return database
        .select({
          id: attachments.id,
          storage: attachments.storage,
          storageKey: attachments.storageKey,
          bytes: attachments.bytes,
        })
        .from(attachments)
        .where(
          and(eq(attachments.storage, "s3"), isNotNull(attachments.storageKey)),
        )
        .orderBy(asc(attachments.createdAt), asc(attachments.id))
        .limit(limit);
    },
    async moveToObject(id, storageKey) {
      const moved = await database
        .update(attachments)
        .set({ storage: "s3", storageKey, bytes: null })
        .where(and(eq(attachments.id, id), eq(attachments.storage, "postgres")))
        .returning({ id: attachments.id });
      return moved.length > 0;
    },
    async moveToPostgres(id, bytes) {
      const moved = await database
        .update(attachments)
        .set({ storage: "postgres", storageKey: null, bytes })
        .where(and(eq(attachments.id, id), eq(attachments.storage, "s3")))
        .returning({ id: attachments.id });
      return moved.length > 0;
    },
  };
}
