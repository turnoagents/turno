import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** One upload; enough for a policy manual, small enough to parse in one process. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** A deployment's whole base; a guard against a folder import filling the disk. */
export const MAX_BASE_BYTES = 100 * 1024 * 1024;
export const MAX_DOCUMENTS_PER_BASE = 1_000;
export const MAX_PDF_PAGES = 200;
export const MAX_CHUNKS_PER_DOCUMENT = 2_000;
/** DOCX and XLSX are zip archives; this is the uncompressed budget, not the upload size. */
export const MAX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 5_000;
export const MAX_ZIP_ENTRY_BYTES = 50 * 1024 * 1024;
/** Bounds the text handed to the chunker, before tokens are counted. */
export const MAX_EXTRACTED_CHARS = 2_000_000;
export const MAX_SPREADSHEET_ROWS = 50_000;
export const MAX_SPREADSHEET_COLUMNS = 200;
export const MAX_FOLDER_DEPTH = 5;
export const MAX_FOLDER_FILES = 1_000;

/** The default model and the provider that serves it through the profile proxy. */
export const DEFAULT_EMBEDDING_MODEL = "text-embedding-3-small";
export const DEFAULT_EMBEDDING_PROVIDER = "openai-api";
export const EMBEDDING_DIMENSIONS = 1024;

/**
 * Providers whose `/embeddings` endpoint the profile proxy can reach.
 *
 * Google is deliberately absent until the proxy carries it; the knowledge base falls back to
 * lexical search rather than reaching a provider by a path the proxy does not serve.
 */
export const EMBEDDING_MODELS: Readonly<Record<string, string>> = {
  "openai-api": DEFAULT_EMBEDDING_MODEL,
  mistral: "mistral-embed",
};

/**
 * Where uploaded bytes live. A directory of its own, with the database name in the path, so two
 * installations on one machine cannot read each other's documents.
 */
export function knowledgeDirFromEnv(
  environment: Record<string, string | undefined> = process.env,
  databaseUrl = "",
  home = homedir(),
): string {
  const configured = environment.KNOWLEDGE_DIR?.trim();
  if (configured) return resolve(configured);
  const installation = createHash("sha256")
    .update(databaseUrl)
    .digest("hex")
    .slice(0, 16);
  return join(home, ".openbot", "knowledge", installation);
}
