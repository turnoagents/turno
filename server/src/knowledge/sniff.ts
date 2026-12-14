import { unzipSync } from "fflate";
import {
  MAX_UNCOMPRESSED_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
} from "./config";
import { KnowledgeError } from "./types";

/**
 * What a file IS, decided from its bytes.
 *
 * The name and the extension are display facts: a `.pdf` that is a zip is parsed as a zip, and a
 * `.docx` that is plain text is read as text. The one place the name is consulted is telling CSV
 * from text, where both are text and the difference only changes how the text is laid out.
 */
export type SniffedKind = "pdf" | "docx" | "xlsx" | "text" | "csv";

export type SniffedDocument = {
  kind: SniffedKind;
  mimeType: string;
  /** Decoded once for text and CSV, so the extractor does not decode the same bytes again. */
  text: string | null;
  /** ZIP entry names, when the bytes are an Office archive. */
  entries: string[];
};

const ZIP_PREFIX = [0x50, 0x4b]; // PK
const PDF_PREFIX = "%PDF-";

function startsWith(
  bytes: Uint8Array,
  prefix: Uint8Array | readonly number[],
): boolean {
  if (bytes.length < prefix.length) return false;
  return prefix.every((value, index) => bytes[index] === value);
}

function looksLikeZip(bytes: Uint8Array): boolean {
  return startsWith(bytes, ZIP_PREFIX);
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    /*
     * A NUL is the cheapest reliable sign of a binary: PDFs, Office files and images all carry
     * them, while a text file a person wrote does not. A handful of control characters can appear
     * in a valid text file, so only NUL and a high control-character ratio refuse.
     */
    if (text.includes("\u0000")) return null;
    let controls = 0;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code < 0x09 || (code > 0x0d && code < 0x20)) controls += 1;
    }
    if (text.length > 0 && controls / text.length > 0.01) return null;
    return text.startsWith("\uFEFF") ? text.slice(1) : text;
  } catch {
    return null;
  }
}

/**
 * Reads the zip central directory without inflating anything, and refuses an archive that would
 * expand past the budget before a parser ever sees it. A docx is a zip; a 100 KB upload that
 * expands to 10 GB is the shape this exists for.
 */
function inspectZip(bytes: Uint8Array): string[] {
  const names: string[] = [];
  let entries = 0;
  let total = 0;
  try {
    unzipSync(bytes, {
      filter: (file) => {
        entries += 1;
        total += file.originalSize;
        if (entries > MAX_ZIP_ENTRIES) {
          throw new KnowledgeError(
            "document_zip_too_many_entries",
            413,
            "The archive has too many entries.",
          );
        }
        if (file.originalSize > MAX_ZIP_ENTRY_BYTES) {
          throw new KnowledgeError(
            "document_zip_entry_too_large",
            413,
            "An entry in the archive is too large.",
          );
        }
        if (total > MAX_UNCOMPRESSED_BYTES) {
          throw new KnowledgeError(
            "document_zip_too_large",
            413,
            "The archive expands past the allowed size.",
          );
        }
        names.push(file.name);
        return false;
      },
    });
  } catch (error) {
    if (error instanceof KnowledgeError) throw error;
    throw new KnowledgeError(
      "document_invalid_archive",
      415,
      "The file is not a readable Office archive.",
    );
  }
  return names;
}

function kindOfOffice(entries: readonly string[]): SniffedKind | null {
  if (entries.includes("word/document.xml")) return "docx";
  if (entries.includes("xl/workbook.xml")) return "xlsx";
  return null;
}

const MIME: Readonly<Record<SniffedKind, string>> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  text: "text/plain",
  csv: "text/csv",
};

export function sniffDocument(
  bytes: Uint8Array,
  filename: string,
): SniffedDocument {
  if (bytes.length === 0) {
    throw new KnowledgeError("document_empty", 415, "The file is empty.");
  }

  if (startsWith(bytes, new TextEncoder().encode(PDF_PREFIX))) {
    return { kind: "pdf", mimeType: MIME.pdf, text: null, entries: [] };
  }

  if (looksLikeZip(bytes)) {
    const entries = inspectZip(bytes);
    const kind = kindOfOffice(entries);
    if (!kind) {
      throw new KnowledgeError(
        "document_unsupported",
        415,
        "That archive is not a DOCX or XLSX document.",
      );
    }
    return { kind, mimeType: MIME[kind], text: null, entries };
  }

  const text = decodeUtf8(bytes);
  if (text !== null) {
    const lower = filename.toLowerCase();
    const kind: SniffedKind = lower.endsWith(".csv") ? "csv" : "text";
    return { kind, mimeType: MIME[kind], text, entries: [] };
  }

  throw new KnowledgeError(
    "document_unsupported",
    415,
    "That file type is not supported by the first version.",
  );
}
