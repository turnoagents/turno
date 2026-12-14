import { randomUUID } from "node:crypto";
import type { WorkQueue } from "../work/queue";
import { KNOWLEDGE_INGEST_KIND, type KnowledgeIngestion } from "./ingest";
import type { KnowledgeStore } from "./store";

/**
 * Drains the knowledge ingestion queue.
 *
 * The queue already gives one worker one item with a database lease and `for update skip locked`;
 * this loop adds only the domain decision: a document that failed for a reason the person can act
 * on is finished, and an infrastructure failure is released for another attempt. A deleted
 * document answers `cancelled` and is finished too — there is nothing left to retry.
 */
export function createKnowledgeWorker(deps: {
  queue: WorkQueue;
  store: KnowledgeStore;
  ingestion: KnowledgeIngestion;
  owner?: string;
  leaseMs?: number;
  maxAttempts?: number;
}) {
  const owner = deps.owner ?? `knowledge-${process.pid}-${randomUUID()}`;
  const leaseMs = deps.leaseMs ?? 10 * 60_000;
  const maxAttempts = deps.maxAttempts ?? 3;

  return {
    owner,

    async sweep(limit = 1): Promise<number> {
      const items = await deps.queue.claim({
        kind: KNOWLEDGE_INGEST_KIND,
        owner,
        leaseMs,
        limit,
        maxAttempts,
      });
      for (const item of items) {
        const documentId =
          typeof item.payload.documentId === "string"
            ? item.payload.documentId
            : item.key;
        try {
          const result = await deps.ingestion.processDocument(documentId, {
            shouldContinue: async () =>
              deps.queue.renew({
                kind: KNOWLEDGE_INGEST_KIND,
                key: item.key,
                owner,
                leaseMs,
              }),
          });
          if (result.ok || result.code === "cancelled") {
            await deps.queue.finish({
              kind: KNOWLEDGE_INGEST_KIND,
              key: item.key,
              owner,
            });
            continue;
          }
          /*
           * The ingestion already marked the document failed. Finish the item: retrying a scanned
           * PDF or an unsupported archive would spend the same work to reach the same answer.
           */
          await deps.queue.finish({
            kind: KNOWLEDGE_INGEST_KIND,
            key: item.key,
            owner,
          });
        } catch {
          if (item.attempts >= maxAttempts) {
            await deps.store
              .updateDocument(documentId, {
                status: "failed",
                errorCode: "ingest_failed",
                errorMessage: "The document could not be processed.",
              })
              .catch(() => undefined);
            await deps.queue
              .finish({
                kind: KNOWLEDGE_INGEST_KIND,
                key: item.key,
                owner,
              })
              .catch(() => undefined);
          } else {
            await deps.queue
              .release({
                kind: KNOWLEDGE_INGEST_KIND,
                key: item.key,
                owner,
                delayMs: 30_000,
                reason: "ingest_failed",
              })
              .catch(() => undefined);
          }
        }
      }
      return items.length;
    },
  };
}

export type KnowledgeWorker = ReturnType<typeof createKnowledgeWorker>;
