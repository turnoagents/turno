import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  agentProfiles,
  type KnowledgeBase,
  type KnowledgeDocument,
  knowledgeBases,
  knowledgeBindings,
  knowledgeChunks,
  knowledgeDocuments,
  users,
} from "../db/schema";

export type KnowledgeBaseSummary = KnowledgeBase & {
  documents: number;
  ready: number;
  failed: number;
  bytes: number;
};

export type KnowledgeDocumentInput = {
  id?: string;
  baseId: string;
  sourceType: "upload" | "google_drive";
  sourceRef?: string | null;
  sourceUrl?: string | null;
  title: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  storagePath: string;
  createdBy?: string | null;
};

export type KnowledgeChunkInput = {
  content: string;
  locator: Record<string, unknown>;
  tokenCount: number;
  embedding: number[] | null;
};

export function createKnowledgeStore(database: Database) {
  return {
    async isMember(userId: string): Promise<boolean> {
      const [row] = await database
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      return row !== undefined;
    },

    async personalBaseIds(userId: string): Promise<string[]> {
      const rows = await database
        .select({ id: knowledgeBases.id })
        .from(knowledgeBases)
        .where(
          and(
            eq(knowledgeBases.ownerType, "person"),
            eq(knowledgeBases.ownerUserId, userId),
          ),
        );
      return rows.map((row) => row.id);
    },

    async companyBaseIds(): Promise<string[]> {
      const rows = await database
        .select({ id: knowledgeBases.id })
        .from(knowledgeBases)
        .where(eq(knowledgeBases.ownerType, "company"));
      return rows.map((row) => row.id);
    },

    async boundCompanyBaseIds(agentId: string): Promise<string[]> {
      const rows = await database
        .select({ id: knowledgeBases.id })
        .from(knowledgeBindings)
        .innerJoin(
          knowledgeBases,
          eq(knowledgeBases.id, knowledgeBindings.baseId),
        )
        .where(
          and(
            eq(knowledgeBindings.agentId, agentId),
            eq(knowledgeBases.ownerType, "company"),
          ),
        );
      return rows.map((row) => row.id);
    },

    /**
     * The bases this person can see on the screen: every company base, plus their own. An admin
     * does not see somebody else's personal base; a personal base is not the installation's data.
     */
    async listBasesForActor(actorId: string): Promise<KnowledgeBaseSummary[]> {
      const rows = await database.execute<{
        id: string;
        owner_type: "person" | "company";
        owner_user_id: string | null;
        name: string;
        description: string;
        embedding_provider: string | null;
        embedding_model: string | null;
        embedding_dimensions: number;
        embedding_status: "ready" | "none";
        embedding_error: string | null;
        created_by: string | null;
        created_at: string;
        updated_at: string;
        documents: number;
        ready: number;
        failed: number;
        bytes: string;
      }>(sql`
        select b.id, b.owner_type, b.owner_user_id, b.name, b.description,
               b.embedding_provider, b.embedding_model, b.embedding_dimensions,
               b.embedding_status, b.embedding_error, b.created_by,
               b.created_at, b.updated_at,
               (select count(*)::int from knowledge_documents d where d.base_id = b.id) as documents,
               (select count(*)::int from knowledge_documents d where d.base_id = b.id and d.status = 'ready') as ready,
               (select count(*)::int from knowledge_documents d where d.base_id = b.id and d.status = 'failed') as failed,
               (select coalesce(sum(d.size_bytes), 0)::text from knowledge_documents d where d.base_id = b.id) as bytes
        from knowledge_bases b
        where b.owner_type = 'company' or b.owner_user_id = ${actorId}
        order by case b.owner_type when 'person' then 0 else 1 end, b.name asc
      `);
      return [...rows].map((row) => ({
        id: row.id,
        ownerType: row.owner_type,
        ownerUserId: row.owner_user_id,
        name: row.name,
        description: row.description,
        embeddingProvider: row.embedding_provider,
        embeddingModel: row.embedding_model,
        embeddingDimensions: row.embedding_dimensions,
        embeddingStatus: row.embedding_status,
        embeddingError: row.embedding_error,
        createdBy: row.created_by,
        createdAt: new Date(row.created_at),
        updatedAt: new Date(row.updated_at),
        documents: row.documents,
        ready: row.ready,
        failed: row.failed,
        bytes: Number(row.bytes),
      }));
    },

    async agentOwner(agentId: string): Promise<string | null> {
      const [row] = await database
        .select({ ownerUserId: agentProfiles.ownerUserId })
        .from(agentProfiles)
        .where(eq(agentProfiles.agentId, agentId))
        .limit(1);
      return row?.ownerUserId ?? null;
    },

    async getBase(id: string): Promise<KnowledgeBase | null> {
      const [row] = await database
        .select()
        .from(knowledgeBases)
        .where(eq(knowledgeBases.id, id))
        .limit(1);
      return row ?? null;
    },

    async createBase(input: {
      ownerType: "person" | "company";
      ownerUserId: string | null;
      name: string;
      description?: string;
      createdBy: string;
    }): Promise<KnowledgeBase> {
      const [row] = await database
        .insert(knowledgeBases)
        .values({
          ownerType: input.ownerType,
          ownerUserId: input.ownerUserId,
          name: input.name,
          description: input.description ?? "",
          createdBy: input.createdBy,
        })
        .returning();
      if (!row) throw new Error("knowledge_base_create_failed");
      return row;
    },

    async updateBase(
      id: string,
      input: { name?: string; description?: string },
    ): Promise<KnowledgeBase | null> {
      const [row] = await database
        .update(knowledgeBases)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(knowledgeBases.id, id))
        .returning();
      return row ?? null;
    },

    async setEmbedding(
      id: string,
      input: {
        provider: string | null;
        model: string | null;
        status: "ready" | "none";
        error: string | null;
      },
    ): Promise<void> {
      await database
        .update(knowledgeBases)
        .set({
          embeddingProvider: input.provider,
          embeddingModel: input.model,
          embeddingStatus: input.status,
          embeddingError: input.error,
          updatedAt: new Date(),
        })
        .where(eq(knowledgeBases.id, id));
    },

    /** Every uploaded byte path under this base, so the caller can unlink them after the delete. */
    async deleteBase(
      id: string,
    ): Promise<{ deleted: boolean; paths: string[] }> {
      const docs = await database
        .select({ storagePath: knowledgeDocuments.storagePath })
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.baseId, id));
      const deleted = await database
        .delete(knowledgeBases)
        .where(eq(knowledgeBases.id, id))
        .returning({ id: knowledgeBases.id });
      return {
        deleted: deleted.length > 0,
        paths: docs.map((doc) => doc.storagePath),
      };
    },

    async documentsInBase(baseId: string): Promise<{
      count: number;
      bytes: number;
    }> {
      const [row] = await database
        .select({
          count: sql<number>`count(*)::int`,
          bytes: sql<string>`coalesce(sum(${knowledgeDocuments.sizeBytes}), 0)::text`,
        })
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.baseId, baseId));
      return { count: row?.count ?? 0, bytes: Number(row?.bytes ?? 0) };
    },

    async listDocuments(
      baseId: string,
      options: {
        status?: "queued" | "extracting" | "embedding" | "ready" | "failed";
        before?: Date;
        limit?: number;
      } = {},
    ): Promise<{ documents: KnowledgeDocument[]; nextCursor: string | null }> {
      const limit = Math.min(200, Math.max(1, options.limit ?? 50));
      const conditions = [eq(knowledgeDocuments.baseId, baseId)];
      if (options.status) {
        conditions.push(eq(knowledgeDocuments.status, options.status));
      }
      if (options.before) {
        conditions.push(lt(knowledgeDocuments.createdAt, options.before));
      }
      const rows = await database
        .select()
        .from(knowledgeDocuments)
        .where(and(...conditions))
        .orderBy(
          desc(knowledgeDocuments.createdAt),
          desc(knowledgeDocuments.id),
        )
        .limit(limit);
      return {
        documents: rows,
        nextCursor:
          rows.length === limit
            ? (rows.at(-1)?.createdAt.toISOString() ?? null)
            : null,
      };
    },

    async countsForBase(baseId: string): Promise<{
      documents: number;
      ready: number;
      failed: number;
      bytes: number;
    }> {
      const [row] = await database
        .select({
          documents: sql<number>`count(*)::int`,
          ready: sql<number>`count(*) filter (where ${knowledgeDocuments.status} = 'ready')::int`,
          failed: sql<number>`count(*) filter (where ${knowledgeDocuments.status} = 'failed')::int`,
          bytes: sql<string>`coalesce(sum(${knowledgeDocuments.sizeBytes}), 0)::text`,
        })
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.baseId, baseId));
      return {
        documents: row?.documents ?? 0,
        ready: row?.ready ?? 0,
        failed: row?.failed ?? 0,
        bytes: Number(row?.bytes ?? 0),
      };
    },

    async documentIdsForBase(baseId: string): Promise<string[]> {
      const rows = await database
        .select({ id: knowledgeDocuments.id })
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.baseId, baseId))
        .orderBy(asc(knowledgeDocuments.createdAt));
      return rows.map((row) => row.id);
    },

    async getDocument(id: string): Promise<KnowledgeDocument | null> {
      const [row] = await database
        .select()
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.id, id))
        .limit(1);
      return row ?? null;
    },

    async getDocumentWithBase(id: string): Promise<{
      document: KnowledgeDocument;
      base: KnowledgeBase;
    } | null> {
      const [row] = await database
        .select({ document: knowledgeDocuments, base: knowledgeBases })
        .from(knowledgeDocuments)
        .innerJoin(
          knowledgeBases,
          eq(knowledgeBases.id, knowledgeDocuments.baseId),
        )
        .where(eq(knowledgeDocuments.id, id))
        .limit(1);
      return row ?? null;
    },

    async createDocument(
      input: KnowledgeDocumentInput,
    ): Promise<KnowledgeDocument> {
      const [row] = await database
        .insert(knowledgeDocuments)
        .values({
          ...(input.id ? { id: input.id } : {}),
          baseId: input.baseId,
          sourceType: input.sourceType,
          sourceRef: input.sourceRef ?? null,
          sourceUrl: input.sourceUrl ?? null,
          title: input.title,
          mimeType: input.mimeType,
          sizeBytes: input.sizeBytes,
          sha256: input.sha256,
          storagePath: input.storagePath,
          createdBy: input.createdBy ?? null,
        })
        .returning();
      if (!row) throw new Error("knowledge_document_create_failed");
      return row;
    },

    async findDriveDocument(
      baseId: string,
      sourceRef: string,
    ): Promise<KnowledgeDocument | null> {
      const [row] = await database
        .select()
        .from(knowledgeDocuments)
        .where(
          and(
            eq(knowledgeDocuments.baseId, baseId),
            eq(knowledgeDocuments.sourceType, "google_drive"),
            eq(knowledgeDocuments.sourceRef, sourceRef),
          ),
        )
        .limit(1);
      return row ?? null;
    },

    async updateDocument(
      id: string,
      input: {
        status?: "queued" | "extracting" | "embedding" | "ready" | "failed";
        pageCount?: number | null;
        errorCode?: string | null;
        errorMessage?: string | null;
        title?: string;
        mimeType?: string;
        sourceUrl?: string | null;
        sha256?: string;
        sizeBytes?: number;
        storagePath?: string;
      },
    ): Promise<void> {
      await database
        .update(knowledgeDocuments)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(knowledgeDocuments.id, id));
    },

    /** Deletes the row (chunks cascade) and answers the file the caller must unlink. */
    async deleteDocument(id: string): Promise<string | null> {
      const [row] = await database
        .delete(knowledgeDocuments)
        .where(eq(knowledgeDocuments.id, id))
        .returning({ storagePath: knowledgeDocuments.storagePath });
      return row?.storagePath ?? null;
    },

    async deleteChunks(documentId: string): Promise<void> {
      await database
        .delete(knowledgeChunks)
        .where(eq(knowledgeChunks.documentId, documentId));
    },

    async replaceChunks(
      documentId: string,
      baseId: string,
      chunks: readonly KnowledgeChunkInput[],
    ): Promise<void> {
      await database.transaction(async (tx) => {
        await tx
          .delete(knowledgeChunks)
          .where(eq(knowledgeChunks.documentId, documentId));
        const batch = 500;
        for (let start = 0; start < chunks.length; start += batch) {
          const slice = chunks.slice(start, start + batch);
          if (slice.length === 0) continue;
          await tx.insert(knowledgeChunks).values(
            slice.map((chunk, index) => ({
              baseId,
              documentId,
              ordinal: start + index,
              content: chunk.content,
              locator: chunk.locator,
              tokenCount: chunk.tokenCount,
              embedding: chunk.embedding,
            })),
          );
        }
      });
    },

    async countChunks(documentId: string): Promise<number> {
      const [row] = await database
        .select({ count: sql<number>`count(*)::int` })
        .from(knowledgeChunks)
        .where(eq(knowledgeChunks.documentId, documentId));
      return row?.count ?? 0;
    },

    async listChunkTexts(
      documentId: string,
    ): Promise<
      Array<{ ordinal: number; content: string; tokenCount: number }>
    > {
      const rows = await database
        .select({
          ordinal: knowledgeChunks.ordinal,
          content: knowledgeChunks.content,
          tokenCount: knowledgeChunks.tokenCount,
        })
        .from(knowledgeChunks)
        .where(eq(knowledgeChunks.documentId, documentId))
        .orderBy(asc(knowledgeChunks.ordinal));
      return rows;
    },

    async listBindings(agentId: string): Promise<string[]> {
      const rows = await database
        .select({ baseId: knowledgeBindings.baseId })
        .from(knowledgeBindings)
        .where(eq(knowledgeBindings.agentId, agentId))
        .orderBy(asc(knowledgeBindings.createdAt));
      return rows.map((row) => row.baseId);
    },

    async setBindings(
      agentId: string,
      baseIds: readonly string[],
      createdBy: string,
    ): Promise<void> {
      await database.transaction(async (tx) => {
        await tx
          .delete(knowledgeBindings)
          .where(eq(knowledgeBindings.agentId, agentId));
        if (baseIds.length === 0) return;
        await tx
          .insert(knowledgeBindings)
          .values(
            [...new Set(baseIds)].map((baseId) => ({
              agentId,
              baseId,
              createdBy,
            })),
          )
          .onConflictDoNothing();
      });
    },

    async companyBasesByIds(ids: readonly string[]): Promise<KnowledgeBase[]> {
      if (ids.length === 0) return [];
      return database
        .select()
        .from(knowledgeBases)
        .where(
          and(
            inArray(knowledgeBases.id, [...ids]),
            eq(knowledgeBases.ownerType, "company"),
          ),
        );
    },

    async hasAnyBase(): Promise<boolean> {
      const [row] = await database
        .select({ id: knowledgeBases.id })
        .from(knowledgeBases)
        .limit(1);
      return row !== undefined;
    },
  };
}

export type KnowledgeStore = ReturnType<typeof createKnowledgeStore>;
