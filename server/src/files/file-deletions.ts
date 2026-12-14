/**
 * A limpeza dos objetos que ficaram sem linha.
 *
 * O gatilho da migração 0138 enfileira toda linha de `attachments` apagada que tinha
 * `storage_key` — inclusive as que somem por `ON DELETE CASCADE`, que nunca passam por uma rota.
 * Este módulo tira a fila do banco e chama o driver, em lotes. Uma falha do bucket deixa a linha
 * pendente para a próxima execução; o objeto nunca é dado como apagado sem ter sido.
 *
 * A PORTA EXISTE PARA O TESTE. `DeletionQueue` e `BlobStore` são interfaces pequenas; o script
 * (`scripts/sweep-file-deletions.ts`) liga a fila ao Drizzle e o teste usa um mapa em memória.
 */
import type { BlobStore } from "./blob-store";

export type QueuedDeletion = {
  id: string;
  storageKey: string;
};

export type DeletionQueue = {
  /** Reserva até `limit` linhas pendentes, mais antigas primeiro. */
  claim(limit: number): Promise<QueuedDeletion[]>;
  /** Marca a linha como processada; chamado só depois de o driver confirmar. */
  markDeleted(id: string): Promise<void>;
};

export async function sweepQueuedDeletions(input: {
  queue: DeletionQueue;
  store: BlobStore | undefined;
  batchSize?: number;
}): Promise<number> {
  const batchSize = input.batchSize ?? 100;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1)
    throw new RangeError(
      "sweepQueuedDeletions needs a batch size of at least 1.",
    );
  if (!input.store) return 0;

  let deleted = 0;
  for (;;) {
    const batch = await input.queue.claim(batchSize);
    if (batch.length === 0) return deleted;
    for (const row of batch) {
      /*
       * `delete` do S3 é idempotente: apagar uma chave que já não existe responde sucesso. Se o
       * provedor estiver fora do ar, o erro sobe e a linha fica pendente; o próximo sweep tenta.
       */
      await input.store.delete(row.storageKey);
      await input.queue.markDeleted(row.id);
      deleted += 1;
    }
    if (batch.length < batchSize) return deleted;
  }
}
