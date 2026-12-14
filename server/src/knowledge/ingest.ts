import type { AuditStore } from "../audit";
import { chunkParts } from "./chunk";
import type { KnowledgeEmbeddings } from "./embeddings";
import { EmbeddingUnavailableError } from "./embeddings";
import { extractDocument } from "./extract";
import { sniffDocument } from "./sniff";
import type { KnowledgeStorage } from "./storage";
import type { KnowledgeStore } from "./store";
import { KnowledgeError } from "./types";

export const KNOWLEDGE_INGEST_KIND = "knowledge.ingest";

export type KnowledgeIngestionDeps = {
  store: KnowledgeStore;
  storage: KnowledgeStorage;
  embeddings: KnowledgeEmbeddings;
  audit?: AuditStore;
};

export type IngestionResult = { ok: boolean; code?: string };

/**
 * Turns one stored file into searchable passages.
 *
 * The document is re-sniffed from its bytes, never from the extension it arrived with; extraction,
 * chunking and embedding each update the row so the screen can show where the work is. A failure is
 * terminal for this attempt and says why in a stable code; the worker does not retry it, because a
 * scanned PDF or an unreadable archive will fail the same way five times.
 */
export function createKnowledgeIngestion(deps: KnowledgeIngestionDeps) {
  async function audit(
    eventType: "knowledge.ingested" | "knowledge.ingest_failed",
    input: {
      documentId: string;
      baseId: string;
      actorUserId?: string | null;
      payload: Record<string, unknown>;
    },
  ) {
    await deps.audit
      ?.insert({
        eventType,
        targetType: "knowledge",
        targetId: input.documentId,
        ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
        initiator: { kind: "deployment" },
        payload: { baseId: input.baseId, ...input.payload },
      })
      .catch(() => undefined);
  }

  async function fail(
    documentId: string,
    baseId: string,
    code: string,
    message: string,
    actorUserId: string | null,
  ): Promise<IngestionResult> {
    await deps.store.updateDocument(documentId, {
      status: "failed",
      errorCode: code,
      errorMessage: message.slice(0, 500),
    });
    await audit("knowledge.ingest_failed", {
      documentId,
      baseId,
      actorUserId,
      payload: { code },
    });
    return { ok: false, code };
  }

  return {
    async processDocument(
      documentId: string,
      options: { shouldContinue?: () => Promise<boolean> } = {},
    ): Promise<IngestionResult> {
      const found = await deps.store.getDocumentWithBase(documentId);
      if (!found) return { ok: false, code: "cancelled" };
      const { document, base } = found;
      if (document.status === "ready") return { ok: true };

      try {
        await deps.store.updateDocument(documentId, {
          status: "extracting",
          errorCode: null,
          errorMessage: null,
        });

        let bytes: Uint8Array;
        try {
          bytes = await deps.storage.read(document.storagePath);
        } catch {
          return await fail(
            documentId,
            base.id,
            "file_missing",
            "The stored file could not be read.",
            document.createdBy,
          );
        }

        let sniffed: ReturnType<typeof sniffDocument>;
        try {
          sniffed = sniffDocument(bytes, document.title);
        } catch (error) {
          if (error instanceof KnowledgeError) {
            return await fail(
              documentId,
              base.id,
              error.code,
              error.message,
              document.createdBy,
            );
          }
          throw error;
        }

        let extracted: Awaited<ReturnType<typeof extractDocument>>;
        try {
          extracted = await extractDocument({
            bytes,
            kind: sniffed.kind,
            text: sniffed.text,
          });
        } catch (error) {
          if (error instanceof KnowledgeError) {
            return await fail(
              documentId,
              base.id,
              error.code,
              error.message,
              document.createdBy,
            );
          }
          throw error;
        }

        let chunks: ReturnType<typeof chunkParts>;
        try {
          chunks = chunkParts(extracted.parts);
        } catch (error) {
          if (error instanceof KnowledgeError) {
            return await fail(
              documentId,
              base.id,
              error.code,
              error.message,
              document.createdBy,
            );
          }
          throw error;
        }
        if (chunks.length === 0) {
          return await fail(
            documentId,
            base.id,
            "document_no_text",
            "No text could be extracted.",
            document.createdBy,
          );
        }

        await deps.store.updateDocument(documentId, {
          status: "embedding",
          pageCount: extracted.pageCount,
        });

        let vectors: number[][] | null = null;
        try {
          const embedded = await deps.embeddings.embed(
            base,
            chunks.map((chunk) => `${document.title}\n\n${chunk.content}`),
          );
          vectors = embedded.vectors;
          await deps.store.setEmbedding(base.id, {
            provider: embedded.provider,
            model: embedded.model,
            status: "ready",
            error: null,
          });
        } catch (error) {
          if (error instanceof EmbeddingUnavailableError) {
            /*
             * Lexical is a real answer, not a failure. The base records why so the screen can say
             * it, and a later reindex writes the vectors once an account exists.
             */
            await deps.store.setEmbedding(base.id, {
              provider: base.embeddingProvider,
              model: base.embeddingModel,
              status: "none",
              error: error.code,
            });
          } else {
            throw error;
          }
        }

        /*
         * The document may have been deleted while the parser worked. Writing the passages now
         * would fail on the foreign key, and a cancelled delete must not be resurrected by a late
         * worker; the row is the authority.
         */
        const stillThere = await deps.store.getDocument(documentId);
        if (!stillThere) return { ok: false, code: "cancelled" };
        if (options.shouldContinue && !(await options.shouldContinue())) {
          return { ok: false, code: "cancelled" };
        }

        await deps.store.replaceChunks(
          documentId,
          base.id,
          chunks.map((chunk, index) => ({
            content: chunk.content,
            locator: chunk.locator,
            tokenCount: chunk.tokenCount,
            embedding: vectors?.[index] ?? null,
          })),
        );
        await deps.store.updateDocument(documentId, {
          status: "ready",
          errorCode: null,
          errorMessage: null,
        });
        await audit("knowledge.ingested", {
          documentId,
          baseId: base.id,
          actorUserId: document.createdBy,
          payload: {
            chunks: chunks.length,
            pages: extracted.pageCount,
            embedded: vectors !== null,
          },
        });
        return { ok: true };
      } catch {
        /*
         * An unexpected failure is still terminal for this attempt. The message is ours, never the
         * parser's: a PDF library can quote the bytes it choked on.
         */
        return await fail(
          documentId,
          base.id,
          "ingest_failed",
          "The document could not be processed.",
          document.createdBy,
        );
      }
    },
  };
}

export type KnowledgeIngestion = ReturnType<typeof createKnowledgeIngestion>;
