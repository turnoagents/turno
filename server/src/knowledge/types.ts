import type { KnowledgeBase, KnowledgeDocument } from "../db/schema";

/** A page, a spreadsheet range, a line range or a heading: what a citation points at. */
export type KnowledgeLocator = Record<string, unknown>;

export type KnowledgeChunkDraft = {
  content: string;
  locator: KnowledgeLocator;
  tokenCount: number;
};

export type KnowledgeCitation = {
  /** The number the model cites as `[n]`. */
  n: number;
  documentId: string;
  title: string;
  locator: KnowledgeLocator;
  snippet: string;
  /** Where the person opens the source, when it has a URL. */
  url: string | null;
  /** The reciprocal-rank-fusion score, for diagnostics and tests. */
  score: number;
};

export type KnowledgeSearchOutput = {
  query: string;
  results: KnowledgeCitation[];
};

export type KnowledgeBaseRecord = KnowledgeBase;
export type KnowledgeDocumentRecord = KnowledgeDocument;

/**
 * The one error shape the knowledge routes return.
 *
 * The screen translates `code`; `message` is an English fallback for logs and non-UI callers. It
 * never repeats document text, a query or a secret.
 */
export class KnowledgeError extends Error {
  constructor(
    readonly code: string,
    readonly status: ContentfulStatusCode,
    message?: string,
  ) {
    super(message ?? code);
  }
}

/** Hono's status type without importing Hono into every domain module. */
export type ContentfulStatusCode =
  | 400
  | 401
  | 403
  | 404
  | 409
  | 413
  | 415
  | 422
  | 429
  | 500
  | 502
  | 503;
