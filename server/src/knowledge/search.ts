import { and, eq, inArray, sql } from "drizzle-orm";
import type { AuditStore } from "../audit";
import type { Database } from "../db/client";
import { type KnowledgeBase, knowledgeBases } from "../db/schema";
import type { KnowledgeEmbeddings } from "./embeddings";
import type { ResolveKnowledgeScope } from "./scope";
import type { KnowledgeStore } from "./store";
import type { KnowledgeCitation } from "./types";

export type KnowledgeSearchDeps = {
  database: Database;
  store: KnowledgeStore;
  resolveScope: ResolveKnowledgeScope;
  embeddings: KnowledgeEmbeddings;
  audit?: AuditStore;
};

type LexicalRow = {
  id: string;
  document_id: string;
  title: string;
  locator: Record<string, unknown> | null;
  content: string;
  source_url: string | null;
  rank: number;
};

type VectorRow = LexicalRow & { score: number };

const RRF_K = 60;

/**
 * A UUID list as a SQL literal for `any(...)`.
 *
 * The driver binds a JavaScript array as one scalar, which Postgres then reads as a malformed array
 * literal. Ids here come from rows this deployment wrote; the regex is a second lock on the door,
 * not the first, and anything that is not a UUID is dropped rather than interpolated.
 */
function uuidArray(ids: readonly string[]) {
  const safe = ids.filter((id) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  );
  return sql.raw(`'{${safe.join(",")}}'::uuid[]`);
}

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function snippet(content: string, query: string): string {
  const flat = content.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  const terms = normalize(query)
    .split(/\s+/)
    .map((term) => term.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter((term) => term.length >= 3);
  const haystack = normalize(flat);
  let at = -1;
  for (const term of terms) {
    at = haystack.indexOf(term);
    if (at >= 0) break;
  }
  const start = at > 160 ? at - 80 : 0;
  const end = Math.min(flat.length, start + 260);
  const cut = flat.slice(start, end).trim();
  return `${start > 0 ? "…" : ""}${cut}${end < flat.length ? "…" : ""}`;
}

function addRrf(
  fused: Map<string, { row: LexicalRow; score: number }>,
  rows: readonly LexicalRow[],
) {
  rows.forEach((row, index) => {
    const current = fused.get(row.id);
    const score = 1 / (RRF_K + index + 1);
    if (current) current.score += score;
    else fused.set(row.id, { row, score });
  });
}

/**
 * The search a Bot calls, and the one place that turns a question into citations.
 *
 * Lexical search runs over every resolved base. Vector search runs only over the bases whose own
 * embedding model is ready, and the query is embedded with that base's own account: a personal
 * base never sends the question to the company's provider, and a company base never sends it to a
 * person's. If a vector call fails, the lexical half still answers.
 */
export function createKnowledgeSearch(deps: KnowledgeSearchDeps) {
  async function search(input: {
    actorId?: string | null;
    agentId?: string | null;
    query: string;
    limit?: number;
    documentIds?: string[];
  }): Promise<KnowledgeCitation[]> {
    const query = input.query.trim();
    if (!query) return [];
    const scope = await deps.resolveScope({
      actorId: input.actorId,
      agentId: input.agentId,
    });
    if (scope.baseIds.length === 0) return [];

    const limit = Math.min(8, Math.max(1, input.limit ?? 6));
    const documentIds =
      input.documentIds && input.documentIds.length > 0
        ? [...new Set(input.documentIds)]
        : null;

    const lexical = await deps.database.execute<LexicalRow>(sql`
      with asked as (
        select websearch_to_tsquery(
          'portuguese'::regconfig,
          openbot_unaccent(${query})
        ) as tsq
      )
      select c.id,
             c.document_id,
             d.title,
             c.locator,
             c.content,
             d.source_url,
             ts_rank(c.tsv, asked.tsq)::float8 as rank
      from knowledge_chunks c
      join knowledge_documents d on d.id = c.document_id
      cross join asked
      where c.base_id = any(${uuidArray(scope.baseIds)})
        and d.status = 'ready'
        and (
          c.tsv @@ asked.tsq
          or to_tsvector('portuguese'::regconfig, openbot_unaccent(d.title)) @@ asked.tsq
        )
        ${documentIds ? sql`and c.document_id = any(${uuidArray(documentIds)})` : sql``}
      order by rank desc, c.document_id, c.ordinal asc
      limit 40
    `);

    const fused = new Map<string, { row: LexicalRow; score: number }>();
    addRrf(fused, [...lexical] as unknown as LexicalRow[]);

    /*
     * One query embedding per (owner scope, model). The same base cannot appear in two groups:
     * the model is a column on the base, and a group is exactly the set of bases that share it.
     */
    const readyBases = await deps.database
      .select()
      .from(knowledgeBases)
      .where(
        and(
          inArray(knowledgeBases.id, scope.baseIds),
          eq(knowledgeBases.embeddingStatus, "ready"),
        ),
      );
    const groups = new Map<
      string,
      { base: KnowledgeBase; baseIds: string[] }
    >();
    for (const base of readyBases) {
      if (!base.embeddingProvider || !base.embeddingModel) continue;
      const key = [
        base.ownerType,
        base.ownerUserId ?? "",
        base.embeddingProvider,
        base.embeddingModel,
      ].join("\u0000");
      const group = groups.get(key);
      if (group) group.baseIds.push(base.id);
      else groups.set(key, { base, baseIds: [base.id] });
    }

    for (const group of groups.values()) {
      let embedding: number[];
      try {
        const embedded = await deps.embeddings.embed(group.base, [query]);
        embedding = embedded.vectors[0] ?? [];
      } catch {
        continue;
      }
      if (embedding.length === 0) continue;
      const vector = JSON.stringify(embedding);
      const rows = await deps.database.execute<VectorRow>(sql`
        select c.id,
               c.document_id,
               d.title,
               c.locator,
               c.content,
               d.source_url,
               1 - (c.embedding <=> ${vector}::vector) as score
        from knowledge_chunks c
        join knowledge_documents d on d.id = c.document_id
        where c.base_id = any(${uuidArray(group.baseIds)})
          and d.status = 'ready'
          and c.embedding is not null
          ${documentIds ? sql`and c.document_id = any(${uuidArray(documentIds)})` : sql``}
        order by c.embedding <=> ${vector}::vector
        limit 40
      `);
      addRrf(
        fused,
        [...rows].map((row) => ({
          ...row,
          rank: row.score,
        })) as unknown as LexicalRow[],
      );
    }

    const ordered = [...fused.values()].sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      return left.row.document_id.localeCompare(right.row.document_id);
    });

    const seenDocuments = new Set<string>();
    const citations: KnowledgeCitation[] = [];
    for (const item of ordered) {
      if (seenDocuments.has(item.row.document_id)) continue;
      seenDocuments.add(item.row.document_id);
      citations.push({
        n: citations.length + 1,
        documentId: item.row.document_id,
        title: item.row.title,
        locator: item.row.locator ?? {},
        snippet: snippet(item.row.content, query),
        url: item.row.source_url,
        score: Math.round(item.score * 1_000_000) / 1_000_000,
      });
      if (citations.length >= limit) break;
    }

    await deps.audit
      ?.insert({
        eventType: "knowledge.searched",
        targetType: "knowledge",
        ...(input.agentId ? { targetId: input.agentId } : {}),
        ...(input.actorId ? { actorUserId: input.actorId } : {}),
        payload: {
          bot: input.agentId ?? null,
          query,
          matched: citations.length,
          documents: citations.map((citation) => citation.documentId),
        },
      })
      .catch(() => undefined);

    return citations;
  }

  return { search };
}

export type KnowledgeSearch = ReturnType<typeof createKnowledgeSearch>;
