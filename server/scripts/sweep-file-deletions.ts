/**
 * Apaga do bucket os objetos cujas linhas já foram apagadas.
 *
 * O gatilho da 0138 enfileira a chave em `file_deletions`; este script é quem chama o driver. Roda
 * como CronJob, ao lado do `cull-staged-attachments.ts`, e é seguro rodar duas vezes: uma chave já
 * apagada responde sucesso no S3 e a linha é marcada na mesma transação.
 *
 *   bun --env-file=../.env scripts/sweep-file-deletions.ts [batch]
 */
import { asc, isNull, sql } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { fileDeletions } from "../src/db/schema";
import { S3BlobStore } from "../src/files/blob-store";
import {
  type DeletionQueue,
  sweepQueuedDeletions,
} from "../src/files/file-deletions";
import { filesConfigFromEnvironment } from "../src/config";

const batchSize = Number(process.argv[2] ?? 100);
if (!Number.isSafeInteger(batchSize) || batchSize < 1)
  throw new Error("sweep-file-deletions takes a batch size of at least 1.");

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) throw new Error("DATABASE_URL must be set.");
const files = filesConfigFromEnvironment(process.env);
if (!files)
  throw new Error(
    "FILES_STORE=s3 and the S3_* variables must be set to sweep a bucket.",
  );

const database = createDatabase(databaseUrl, { timeouts: false });
const store = new S3BlobStore(files);

const queue: DeletionQueue = {
  async claim(limit) {
    return database.transaction(async (transaction) => {
      const rows = await transaction
        .select({
          id: fileDeletions.id,
          storageKey: fileDeletions.storageKey,
        })
        .from(fileDeletions)
        .where(isNull(fileDeletions.deletedAt))
        .orderBy(asc(fileDeletions.createdAt))
        .limit(limit)
        .for("update", { skipLocked: true });
      return rows;
    });
  },
  async markDeleted(id) {
    await database
      .update(fileDeletions)
      .set({ deletedAt: sql`now()` })
      .where(sql`${fileDeletions.id} = ${id}`);
  },
};

const deleted = await sweepQueuedDeletions({ queue, store, batchSize });
console.log(
  JSON.stringify({ event: "file-deletions-swept", deleted, batchSize }),
);

await database.$client.close();
