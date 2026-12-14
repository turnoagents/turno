import i18n from "@/i18n";

/**
 * The sentence a person reads for a document or a request. The server's code is stable; the
 * message is the last resort, because the server writes it in English for logs and the screen is
 * Portuguese.
 */

const SENTENCES: Record<string, string> = {
  document_no_text:
    "This PDF is an image, with no text to read. Turno cannot read scans yet.",
  document_too_large:
    "The file is over 20 MB. Split or compress it before sending.",
  document_unsupported:
    "That format isn't accepted. Use PDF, Word, Excel, CSV, text or Markdown.",
  document_empty: "The file is empty.",
  document_too_many_pages:
    "The PDF is over 200 pages. Split it into smaller parts.",
  document_too_many_rows:
    "The spreadsheet is too large to prepare. Split it into smaller sheets.",
  document_too_many_columns:
    "The spreadsheet is too large to prepare. Split it into smaller sheets.",
  document_invalid_csv:
    "The CSV could not be read. Check that the columns are separated by commas or semicolons.",
  document_invalid_archive:
    "The Word or Excel file looks corrupted. Send another copy.",
  document_too_many_chunks:
    "This document has too much text to prepare. Split it into smaller parts.",
  ingest_failed:
    "This document could not be read. Try again; if it keeps failing, send another copy.",
  "knowledge.file_too_large":
    "The file is over 20 MB. Split or compress it before sending.",
  "knowledge.file_required": "Choose a file to send.",
  "knowledge.base_full":
    "This base already has 1,000 documents. Delete some to send more.",
  "knowledge.base_too_large":
    "This base has reached 100 MB. Delete documents to make room.",
  "knowledge.forbidden": "Only an administrator can do that.",
  "knowledge.admin_required": "Only an administrator can do that.",
  "knowledge.base_not_found": "That base no longer exists.",
  "knowledge.document_not_found": "That document no longer exists.",
  "knowledge.base_not_company": "An agent can only be given a company base.",
  "knowledge.embedding_provider_unsupported":
    "That provider cannot prepare search here yet.",
  "knowledge.reindex_required":
    "Changing the model requires preparing the whole base again.",
  "knowledge.invalid_body": "That request was incomplete. Try again.",
  "knowledge.invalid_status": "That status is not known.",
  "knowledge.invalid_cursor": "The list moved on. Reload the page.",
  "knowledge.queue_failed":
    "The document was saved but could not be queued. Try again.",
  "knowledge.storage_failed": "The document could not be saved. Try again.",
  drive_not_connected: "Connect Google Drive in Connections to bring a folder.",
  drive_list_failed: "That Drive folder could not be read. Try again.",
  drive_download_failed:
    "A file could not be read from Google Drive. Try again.",
};

/** Whether a code has a sentence of its own; the UI uses it for the retry/again branches. */
export function knowledgeErrorIsKnown(
  code: string | null | undefined,
): boolean {
  if (!code) return false;
  return code in SENTENCES || code.startsWith("document_zip_");
}

export function knowledgeErrorText(
  code: string | null | undefined,
  fallback?: string | null,
): string {
  if (code) {
    const key =
      SENTENCES[code] ??
      (code.startsWith("document_zip_")
        ? "The Word or Excel file looks corrupted. Send another copy."
        : undefined);
    if (key) return i18n.t(key);
  }
  return fallback?.trim() || i18n.t("This document could not be prepared.");
}
