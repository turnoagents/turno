/**
 * The Knowledge screen's contract, as the Vértice server states it in
 * `server/src/knowledge/routes.ts` and `store.ts`.
 *
 * The server is authoritative. These types mirror `baseJson` and `documentJson` exactly; the
 * screen may show less, never a different shape.
 */

export const KNOWLEDGE_DOCUMENT_STATUSES = [
  "queued",
  "extracting",
  "embedding",
  "ready",
  "failed",
] as const;

export type KnowledgeDocumentStatus =
  (typeof KNOWLEDGE_DOCUMENT_STATUSES)[number];

/** A document in one of these is still being worked on; the screen polls while there is one. */
export const KNOWLEDGE_PROCESSING_STATUSES: ReadonlySet<KnowledgeDocumentStatus> =
  new Set(["queued", "extracting", "embedding"]);

/** One base belongs to one person or to the installation. An agent only consumes it. */
export type KnowledgeScope = "person" | "company";

/** What this person may do with the base. `owner` and `admin` manage it; `member` only uses it. */
export type KnowledgeRole = "owner" | "admin" | "member";

/** `none` means lexical search: the owner has no embeddings account connected. */
export type KnowledgeEmbeddingStatus = "ready" | "none";

export type KnowledgeEmbedding = {
  provider: string | null;
  model: string | null;
  dimensions: number;
  status: KnowledgeEmbeddingStatus;
  /** A stable code such as `no_account` or `provider_unavailable`; the screen translates it. */
  error: string | null;
};

export type KnowledgeBase = {
  id: string;
  name: string;
  description: string;
  scope: KnowledgeScope;
  role: KnowledgeRole;
  /** Every document in the base, whatever its status. */
  documents: number;
  ready: number;
  failed: number;
  /** Bytes of every document in the base, as the server counts them. */
  bytes: number;
  embedding: KnowledgeEmbedding;
  createdAt: string;
  updatedAt: string;
};

/** A stable code the screen translates; `errorMessage` is the server's last-resort sentence. */
export type KnowledgeDocumentError = {
  code: string | null;
  message: string | null;
};

export type KnowledgeDocumentSource = "upload" | "google_drive";

export type KnowledgeDocument = {
  id: string;
  baseId: string;
  sourceType: KnowledgeDocumentSource;
  /** Drive only: where the person opens the original. */
  sourceUrl: string | null;
  title: string;
  mimeType: string;
  sizeBytes: number;
  pageCount: number | null;
  status: KnowledgeDocumentStatus;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
};

export type KnowledgeBaseList = {
  bases: KnowledgeBase[];
};

export type KnowledgeBaseResponse = {
  base: KnowledgeBase;
};

export type KnowledgeDocumentPage = {
  documents: KnowledgeDocument[];
  nextCursor: string | null;
};

export type KnowledgeDocumentResponse = {
  document: KnowledgeDocument;
  /** How many passages the document has, once it is ready. */
  chunks: number;
};

export type KnowledgeDocumentsFilter = {
  status?: KnowledgeDocumentStatus;
};

/** What one page asks for: the filter the screen chose, plus the cursor the server handed back. */
export type KnowledgeDocumentPageInput = KnowledgeDocumentsFilter & {
  cursor?: string;
  limit?: number;
};

/** The upload answers with the full row, already `queued`. */
export type KnowledgeUploadResponse = {
  document: KnowledgeDocument;
  chunks?: number;
};

/** The Drive import's result, as `DriveImportResult` in the server. */
export type KnowledgeDriveImportResult = {
  imported: number;
  duplicates: number;
  skipped: Array<{ name: string; reason: string }>;
  truncated: boolean;
};

/** One entry of `POST /bases/:id/drive/preview`. */
export type KnowledgeDrivePreviewFile = {
  id: string;
  name: string;
  mimeType: string;
  webViewLink: string | null;
  sizeBytes: number | null;
  kind: "folder" | "file";
  /** Whether the importer knows how to read this type; folders are never supported files. */
  supported: boolean;
};

export type KnowledgeDrivePreview = {
  files: KnowledgeDrivePreviewFile[];
  /** Sum of the known sizes; Google editor files have no size until exported. */
  bytes: number;
  truncated: boolean;
};

/** Either a whole Drive folder or the files the person picked inside one. */
export type KnowledgeDriveRequest =
  | { folderId: string }
  | { fileIds: string[] };

export type KnowledgeAgentBases = {
  baseIds: string[];
};

export type KnowledgeReindexResponse = {
  queued: number;
};

/** A citation the model writes as `[n]`, with the query that produced it. */
export type KnowledgeCitation = {
  n: number;
  documentId: string;
  title: string;
  locator: Record<string, unknown>;
  snippet: string;
  url: string | null;
  score: number;
  /** The search's query, used to highlight the snippet. */
  query: string;
};

export const KNOWLEDGE_MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const KNOWLEDGE_MAX_BASE_BYTES = 100 * 1024 * 1024;
export const KNOWLEDGE_MAX_DOCUMENTS = 1_000;
