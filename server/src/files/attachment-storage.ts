/**
 * A ponte entre uma linha de `attachments` e o driver de objetos.
 *
 * A LINHA CONTINUA SENDO A FONTE DA VERDADE. `storage` diz onde os bytes estão (`postgres` ou `s3`),
 * `storage_key` nomeia o objeto quando estão fora, e `bytes` fica nulo nesse caso. Um `CHECK` no
 * banco garante que exatamente um dos dois lados está preenchido, então uma linha que chega aqui
 * sempre tem um lugar só.
 *
 * NADA AQUI DECIDE PERMISSÃO. Quem pode ler a linha é a query que a encontrou; esta camada só busca
 * os bytes que a linha já autorizou.
 */
import { randomUUID } from "node:crypto";
import type { BlobStore, BlobObject } from "./blob-store";

/** O que a linha de `attachments` carrega sobre onde os bytes estão. */
export type AttachmentHome = {
  storage: "postgres" | "s3";
  storageKey: string | null;
  bytes: Uint8Array | null;
  sizeBytes: number;
};

/** A chave estável de um anexo no bucket. O prefixo do operador é aplicado pelo driver. */
export function attachmentObjectKey(id: string): string {
  return `attachments/${id}`;
}

/**
 * Um id novo antes do INSERT, para que o objeto e a linha possam nascer com a mesma chave.
 *
 * O `defaultRandom()` do Postgres continuaria funcionando para o caminho `postgres`; este id serve
 * aos dois para que a decisão de onde guardar não mude o formato das respostas.
 */
export function newAttachmentId(): string {
  return randomUUID();
}

export async function putAttachmentObject(
  store: BlobStore,
  id: string,
  bytes: Uint8Array,
  contentType: string,
): Promise<{ storage: "s3"; storageKey: string }> {
  const storageKey = attachmentObjectKey(id);
  await store.put(storageKey, bytes, contentType);
  return { storage: "s3", storageKey };
}

/** Lê um objeto inteiro para quem precisa dos bytes, como o modelo e o preview. */
export async function readAllObject(object: BlobObject): Promise<Buffer> {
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

/**
 * Os bytes de uma linha, venham de onde vierem. `null` quando a linha diz `s3` mas o objeto sumiu —
 * corrupção operacional, tratada pelo chamador como "não consegui ler", nunca como arquivo vazio.
 */
export async function readAttachmentBytes(
  store: BlobStore | undefined,
  row: AttachmentHome,
): Promise<Buffer | null> {
  if (row.storage === "postgres") {
    return row.bytes ? Buffer.from(row.bytes) : null;
  }
  if (!store || !row.storageKey) return null;
  const object = await store.get(row.storageKey);
  if (!object) return null;
  return readAllObject(object);
}

/**
 * O corpo para uma resposta HTTP, sem copiar o objeto quando ele já é um stream.
 *
 * O `Content-Length` vem do `size_bytes` da linha: o banco é a autoridade sobre o que foi gravado, e
 * uma leitura do `head` do bucket em cada download só acrescentaria uma ida à rede.
 */
export async function openAttachmentBody(
  store: BlobStore | undefined,
  row: AttachmentHome,
): Promise<Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array> | null> {
  if (row.storage === "postgres") {
    if (!row.bytes) return null;
    return new Uint8Array(
      row.bytes.buffer as ArrayBuffer,
      row.bytes.byteOffset,
      row.bytes.byteLength,
    );
  }
  if (!store || !row.storageKey) return null;
  const object = await store.get(row.storageKey);
  return object?.stream ?? null;
}

/** Melhor esforço: um objeto órfão é menos grave que um upload que falha depois de gravado. */
export async function deleteAttachmentObject(
  store: BlobStore | undefined,
  key: string | null,
): Promise<void> {
  if (!store || !key) return;
  try {
    await store.delete(key);
  } catch (error) {
    console.error(`Could not delete attachment object ${key}.`, error);
  }
}
