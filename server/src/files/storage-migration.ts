/**
 * Mover os bytes entre o `bytea` do Postgres e o bucket, e voltar.
 *
 * A MIGRAÇÃO É UM COMANDO, NÃO UM EFEITO COLATERAL DO BOOT. O operador roda
 * `scripts/migrate-attachment-storage.ts --to s3` quando quer mover o acervo; uma instalação nova
 * com bucket já grava direto lá. A volta é o mesmo comando com `--to postgres`, e existe porque
 * desligar o bucket sem trazer os arquivos de volta deixaria a Biblioteca apontando para o nada.
 *
 * IDEMPOTENTE POR LINHA. O `WHERE` do update inclui o estado de origem (`storage = 'postgres'` ou
 * `'s3'`), então duas execuções concorrentes não movem a mesma linha duas vezes; quem perder a
 * corrida apaga o objeto que acabou de criar. Uma interrupção no meio deixa o que já foi movido
 * movido, e a próxima execução continua do ponto em que o banco está.
 */
import type { BlobStore } from "./blob-store";
import { attachmentObjectKey } from "./attachment-storage";

export type MigrationDirection = "s3" | "postgres";

export type MigrationRow = {
  id: string;
  storage: string;
  storageKey: string | null;
  bytes: Buffer | null;
};

export type MigrationPort = {
  /** As próximas linhas que ainda estão no lado de origem, em ordem estável. */
  list(direction: MigrationDirection, limit: number): Promise<MigrationRow[]>;
  /** Move a linha para o bucket; `false` quando outra execução já a moveu. */
  moveToObject(id: string, storageKey: string): Promise<boolean>;
  /** Move a linha de volta para o `bytea`; `false` quando outra execução já a moveu. */
  moveToPostgres(id: string, bytes: Buffer): Promise<boolean>;
};

export type MigrationResult = {
  direction: MigrationDirection;
  scanned: number;
  moved: number;
  dryRun: boolean;
};

/**
 * Move até `batchSize` por vez. `dryRun` só conta o que seria movido: é o que o operador roda
 * primeiro, e o que a migração automática da issue chama de "backfill opcional".
 */
export async function migrateAttachmentStorage(input: {
  direction: MigrationDirection;
  port: MigrationPort;
  store: BlobStore;
  batchSize?: number;
  dryRun?: boolean;
}): Promise<MigrationResult> {
  const batchSize = input.batchSize ?? 100;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1)
    throw new RangeError(
      "migrateAttachmentStorage needs a batch size of at least 1.",
    );
  const dryRun = input.dryRun === true;
  let scanned = 0;
  let moved = 0;

  for (;;) {
    const rows = await input.port.list(input.direction, batchSize);
    if (rows.length === 0) break;
    for (const row of rows) {
      scanned += 1;
      if (dryRun) continue;

      if (input.direction === "s3") {
        if (!row.bytes) continue;
        const key = attachmentObjectKey(row.id);
        /*
         * O objeto primeiro, como no upload: se o update for recusado por uma corrida, o `delete`
         * abaixo remove o objeto que ninguém vai referenciar.
         */
        await input.store.put(key, row.bytes, "application/octet-stream");
        const claimed = await input.port.moveToObject(row.id, key);
        if (claimed) moved += 1;
        else await input.store.delete(key).catch(() => undefined);
      } else {
        if (!row.storageKey) continue;
        const object = await input.store.get(row.storageKey);
        if (!object) {
          throw new Error(
            `Attachment ${row.id} points at ${row.storageKey}, which is not in the bucket.`,
          );
        }
        const bytes = await readObject(object);
        const claimed = await input.port.moveToPostgres(row.id, bytes);
        if (claimed) {
          moved += 1;
          await input.store.delete(row.storageKey).catch(() => undefined);
        }
      }
    }
    if (rows.length < batchSize) break;
    if (dryRun) break;
  }

  return { direction: input.direction, scanned, moved, dryRun };
}

async function readObject(object: {
  stream: ReadableStream<Uint8Array>;
}): Promise<Buffer> {
  const reader = object.stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  return Buffer.concat(chunks, total);
}
