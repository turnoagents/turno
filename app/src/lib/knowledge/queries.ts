import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  fetchAgentKnowledgeBases,
  fetchKnowledgeBase,
  fetchKnowledgeBases,
  fetchKnowledgeDocument,
  fetchKnowledgeDocumentPage,
  fetchKnowledgeDocumentPreview,
  previewKnowledgeDrive,
} from "./client";
import {
  KNOWLEDGE_PROCESSING_STATUSES,
  type KnowledgeBase,
  type KnowledgeDocument,
  type KnowledgeDocumentPage,
  type KnowledgeDocumentStatus,
  type KnowledgeDocumentsFilter,
} from "./types";

/**
 * The Knowledge screen's cache. The list, the base and the document rows poll themselves while the
 * queue is working, so the screen does not carry a timer of its own: the query that owns the data
 * decides when it is stale enough to ask again, and the same answer stops the poll when everything
 * is ready.
 */

export const KNOWLEDGE_POLL_MS = 3_000;

export const knowledgeKeys = {
  all: ["knowledge"] as const,
  bases: () => ["knowledge", "bases"] as const,
  base: (baseId: string) => ["knowledge", "bases", baseId] as const,
  /** Every status filter of one base; the prefix a document mutation invalidates. */
  baseDocuments: (baseId: string) =>
    ["knowledge", "bases", baseId, "documents"] as const,
  documents: (baseId: string, filter: KnowledgeDocumentsFilter = {}) =>
    [...knowledgeKeys.baseDocuments(baseId), filter.status ?? "all"] as const,
  document: (documentId: string) =>
    ["knowledge", "documents", documentId] as const,
  agentBases: (agentId: string) =>
    ["knowledge", "agents", agentId, "bases"] as const,
  drivePreview: (baseId: string, folderId: string) =>
    ["knowledge", "bases", baseId, "drive", folderId] as const,
};

export function isKnowledgeDocumentProcessing(
  status: KnowledgeDocumentStatus,
): boolean {
  return KNOWLEDGE_PROCESSING_STATUSES.has(status);
}

/**
 * A base still has work in the queue when its document count is larger than what is ready or
 * already failed. This is the count the list route returns; the screen never has to ask each row.
 */
export function knowledgeBaseIsProcessing(
  base: KnowledgeBase | undefined,
): boolean {
  return base !== undefined && base.documents > base.ready + base.failed;
}

export function knowledgeBasesAreProcessing(
  bases: readonly KnowledgeBase[] | undefined,
): boolean {
  return (bases ?? []).some(knowledgeBaseIsProcessing);
}

/** The same question for one page (or several) of the document list. */
export function knowledgeDocumentsAreProcessing(
  data: { pages: readonly KnowledgeDocumentPage[] } | undefined,
): boolean {
  return (data?.pages ?? []).some((page) =>
    page.documents.some((document) =>
      isKnowledgeDocumentProcessing(document.status),
    ),
  );
}

export function knowledgeBasesQueryOptions() {
  return queryOptions({
    queryKey: knowledgeKeys.bases(),
    queryFn: ({ signal }) => fetchKnowledgeBases(signal),
    refetchInterval: (query) =>
      knowledgeBasesAreProcessing(query.state.data) ? KNOWLEDGE_POLL_MS : false,
  });
}

export function knowledgeBaseQueryOptions(baseId: string) {
  return queryOptions({
    queryKey: knowledgeKeys.base(baseId),
    queryFn: ({ signal }) => fetchKnowledgeBase(baseId, signal),
    refetchInterval: (query) =>
      knowledgeBaseIsProcessing(query.state.data) ? KNOWLEDGE_POLL_MS : false,
  });
}

/**
 * The documents of one base, newest first, a cursor at a time. `select` flattens the pages so the
 * screen reads one array; `fetchNextPage` still walks the cursor. `refetchInterval` sees the raw
 * pages, which is where the statuses live.
 */
export function knowledgeDocumentsQueryOptions(
  baseId: string,
  filter: KnowledgeDocumentsFilter = {},
) {
  return infiniteQueryOptions({
    queryKey: knowledgeKeys.documents(baseId, filter),
    queryFn: ({ pageParam, signal }) =>
      fetchKnowledgeDocumentPage(
        baseId,
        { cursor: pageParam, status: filter.status },
        signal,
      ),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    select: (data): KnowledgeDocument[] =>
      data.pages.flatMap((page) => page.documents),
    refetchInterval: (query) =>
      knowledgeDocumentsAreProcessing(query.state.data)
        ? KNOWLEDGE_POLL_MS
        : false,
  });
}

/** One document, for the citation panel; it polls while its own status is still moving. */
export function knowledgeDocumentQueryOptions(documentId: string) {
  return queryOptions({
    queryKey: knowledgeKeys.document(documentId),
    queryFn: ({ signal }) => fetchKnowledgeDocument(documentId, signal),
    refetchInterval: (query) =>
      query.state.data?.document &&
      isKnowledgeDocumentProcessing(query.state.data.document.status)
        ? KNOWLEDGE_POLL_MS
        : false,
  });
}

/**
 * One document's preview, drawn from the bytes the server stored.
 *
 * The same `FilePreview` the conversation's delivered-file panel reads, so the screen that lists
 * knowledge documents shows a sheet, a PDF or a Markdown document instead of only its name.
 */
export function knowledgeDocumentPreviewQueryOptions(
  baseId: string,
  documentId: string,
) {
  return queryOptions({
    queryKey: ["knowledge", "preview", baseId, documentId] as const,
    queryFn: () => fetchKnowledgeDocumentPreview(baseId, documentId),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/** The company bases this Bot already has. An owner or an administrator may read it. */
export function agentKnowledgeBasesQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: knowledgeKeys.agentBases(agentId),
    queryFn: ({ signal }) => fetchAgentKnowledgeBases(agentId, signal),
    retry: false,
  });
}

/**
 * The folder preview. It is a POST because the folder id is the input, but it changes nothing, so
 * the screen reads it as a query. A deployment that has not got the route yet answers 404/405 and
 * the sheet shows its generic notice; `retry: false` keeps that from being asked repeatedly.
 */
export function knowledgeDrivePreviewQueryOptions(
  baseId: string,
  folderId: string,
) {
  return queryOptions({
    queryKey: knowledgeKeys.drivePreview(baseId, folderId),
    queryFn: ({ signal }) => previewKnowledgeDrive(baseId, folderId, signal),
    enabled: folderId.length > 0,
    retry: false,
  });
}
