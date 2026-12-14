#!/usr/bin/env bun
/**
 * Fill the Library's two derived facts on attachments that predate them (#325).
 *
 * `sha256` is the content key the Library dedupes by, and `kind` is what it filters by. Both are
 * computed from the bytes already stored: NO BYTES MOVE, no conversation changes, no file is
 * rewritten. The columns were added nullable so this can run with the server up; after it finishes
 * they can be tightened in a later release.
 *
 * Idempotent by construction: the query only selects rows still missing either column, and a second
 * run reads nothing. Batches keep the row locks and the RSS bounded on a large table.
 *
 *   bun --env-file=../.env server/scripts/backfill-attachment-metadata.ts
 */
import { createHash } from "node:crypto";
import { and, asc, eq, isNull, or } from "drizzle-orm";
import { createDatabase, type Database } from "../src/db/client";
import { attachments } from "../src/db/schema";
import { filesConfigFromEnvironment } from "../src/config";
import { readAttachmentBytes } from "../src/files/attachment-storage";
import { createBlobStore, type BlobStore } from "../src/files/blob-store";
import { kindOfDelivered } from "../src/files/kind";

const DEFAULT_BATCH_SIZE = 500;

export type BackfillResult = { scanned: number; updated: number };

/**
 * Hash and classify every attachment still missing a derived fact. Returns the row count, never a
 * file name or a content hash: this runs in a deployment log.
 */
export async function backfillAttachmentMetadata(
  database: Database,
  options: {
    batchSize?: number;
    onBatch?: (input: { scanned: number; updated: number }) => void;
    /** O driver dos anexos que moram num bucket; ausente deixa essas linhas para a próxima. */
    store?: BlobStore;
  } = {},
): Promise<BackfillResult> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 5_000) {
    throw new RangeError(
      "backfillAttachmentMetadata needs a whole batch size between 1 and 5000.",
    );
  }

  let scanned = 0;
  let updated = 0;
  for (;;) {
    const rows = await database
      .select({
        id: attachments.id,
        name: attachments.name,
        mimeType: attachments.mimeType,
        bytes: attachments.bytes,
        storage: attachments.storage,
        storageKey: attachments.storageKey,
        sizeBytes: attachments.sizeBytes,
      })
      .from(attachments)
      .where(or(isNull(attachments.sha256), isNull(attachments.kind)))
      .orderBy(asc(attachments.createdAt), asc(attachments.id))
      .limit(batchSize);
    if (rows.length === 0) break;

    const updatedBefore = updated;
    for (const row of rows) {
      scanned += 1;
      const stored = await readAttachmentBytes(options.store, {
        storage: row.storage === "s3" ? "s3" : "postgres",
        storageKey: row.storageKey,
        bytes: row.bytes,
        sizeBytes: row.sizeBytes,
      });
      // Sem o driver, uma linha no bucket não pode ser lida; fica pendente para a próxima execução.
      if (!stored) continue;
      const bytes = new Uint8Array(
        stored.buffer as ArrayBuffer,
        stored.byteOffset,
        stored.byteLength,
      );
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const kind = kindOfDelivered(row.name, row.mimeType, bytes);
      await database
        .update(attachments)
        .set({ sha256, kind })
        .where(and(eq(attachments.id, row.id)));
      updated += 1;
    }
    options.onBatch?.({ scanned, updated });
    /*
     * Todas as linhas do lote continuam pendentes: sem o driver do bucket, repetir o mesmo SELECT
     * não faria progresso. Para aqui e deixa a próxima execução (com o driver) terminar.
     */
    if (updated === updatedBefore) break;
  }
  return { scanned, updated };
}

if (import.meta.main) {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL must be configured for the backfill.");
  }
  const database = createDatabase(databaseUrl, { timeouts: false });
  try {
    const result = await backfillAttachmentMetadata(database, {
      store: createBlobStore(filesConfigFromEnvironment(process.env)),
      onBatch: ({ updated }) => {
        console.info(
          JSON.stringify({ type: "attachment-metadata-backfill", updated }),
        );
      },
    });
    console.info(
      JSON.stringify({
        type: "attachment-metadata-backfill-finished",
        ...result,
      }),
    );
  } finally {
    await database.$client.close();
  }
}
