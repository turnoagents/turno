/**
 * Move o acervo de anexos entre o Postgres e o bucket, e volta.
 *
 *   bun --env-file=../.env scripts/migrate-attachment-storage.ts --to s3 --dry-run
 *   bun --env-file=../.env scripts/migrate-attachment-storage.ts --to s3
 *   bun --env-file=../.env scripts/migrate-attachment-storage.ts --to postgres
 *
 * `--to s3` exige `FILES_STORE=s3` e as variáveis `S3_*`; `--to postgres` exige as mesmas
 * variáveis, porque precisa LER o bucket para trazer os bytes de volta. O `--dry-run` só conta.
 *
 * NÃO É O MIGRATOR DO DRIZZLE. A migração 0138 cria as colunas e o `CHECK`; este comando move os
 * bytes existentes, em lotes, com o banco no ar. Rodar duas vezes é seguro: o `WHERE` de cada update
 * inclui o estado de origem.
 */
import { isNull, sql } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { fileDeletions } from "../src/db/schema";
import { S3BlobStore } from "../src/files/blob-store";
import {
  type MigrationDirection,
  migrateAttachmentStorage,
} from "../src/files/storage-migration";
import { attachmentMigrationPort } from "../src/files/storage-migration-db";
import { filesConfigFromEnvironment } from "../src/config";

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

const direction = argument("--to") as MigrationDirection | undefined;
if (direction !== "s3" && direction !== "postgres") {
  throw new Error(
    "Use --to s3 or --to postgres. Add --dry-run to count without moving anything.",
  );
}
const batchSize = Number(argument("--batch") ?? 100);
if (!Number.isSafeInteger(batchSize) || batchSize < 1)
  throw new Error("--batch must be a whole number of at least 1.");
const dryRun = process.argv.includes("--dry-run");

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) throw new Error("DATABASE_URL must be set.");
const files = filesConfigFromEnvironment(process.env);
if (!files)
  throw new Error(
    "FILES_STORE=s3 and the S3_* variables must be set to move attachments to or from a bucket.",
  );

const database = createDatabase(databaseUrl, { timeouts: false });
const store = new S3BlobStore(files);

const port = attachmentMigrationPort(database);

const result = await migrateAttachmentStorage({
  direction,
  port,
  store,
  batchSize,
  dryRun,
});
console.log(
  JSON.stringify({
    event: "attachment-storage-migration",
    ...result,
  }),
);

/*
 * A fila de exclusão é lida e mostrada para o operador saber o que ainda falta apagar no bucket.
 * Ela é processada por `sweep-file-deletions.ts`; este comando não apaga objeto de linha viva.
 */
const pending = await database
  .select({ count: sql<number>`count(*)::int` })
  .from(fileDeletions)
  .where(isNull(fileDeletions.deletedAt));
console.log(
  JSON.stringify({
    event: "file-deletions-pending",
    count: Number(pending[0]?.count ?? 0),
  }),
);

await database.$client.close();
