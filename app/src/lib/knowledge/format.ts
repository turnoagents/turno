import i18n from "@/i18n";
import type { KnowledgeDocument, KnowledgeDocumentStatus } from "./types";

/**
 * The small conversions the Knowledge screen shares: bytes, dates, a document's kind and a
 * citation's locator. The server sends facts; the screen turns them into the words a person reads.
 */

export function formatKnowledgeBytes(bytes: number, locale: string): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const number = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
  });
  if (bytes >= 1024 * 1024) {
    return `${number.format(bytes / (1024 * 1024))} MB`;
  }
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes)} B`;
}

export function formatKnowledgeDate(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "numeric",
  }).format(date);
}

/** "PDF", "Word", "Excel", "CSV", "Texto" or "Markdown", from the server's mime. */
export function knowledgeDocumentKind(mimeType: string): string {
  switch (mimeType) {
    case "application/pdf":
      return "PDF";
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      return "Word";
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
      return "Excel";
    case "text/csv":
      return "CSV";
    case "text/markdown":
      return "Markdown";
    case "text/plain":
      return "Texto";
    default:
      return mimeType.split("/").pop()?.toUpperCase() || "Arquivo";
  }
}

/** A citation's location, in the words the direction gives for each kind of document. */
export function knowledgeLocatorText(locator: Record<string, unknown>): string {
  const page = locator.page;
  if (typeof page === "number") return `página ${page}`;
  const sheet = locator.sheet;
  const rows = locator.rows;
  if (typeof sheet === "string") {
    return typeof rows === "string" || typeof rows === "number"
      ? `aba ${sheet} · linhas ${rows}`
      : `aba ${sheet}`;
  }
  const lines = locator.lines;
  if (typeof lines === "string" || typeof lines === "number") {
    return `linhas ${lines}`;
  }
  const heading = locator.heading;
  if (typeof heading === "string" && heading.trim()) return heading;
  return "trecho";
}

const STATE_KEYS: Record<KnowledgeDocumentStatus, string> = {
  queued: "Queued",
  extracting: "Reading",
  embedding: "Preparing search",
  ready: "Ready to use",
  failed: "Did not work",
};

export function knowledgeDocumentStateLabel(
  status: KnowledgeDocumentStatus,
): string {
  return i18n.t(STATE_KEYS[status]);
}

/**
 * The only cost figure the direction gives is the mocked "312 files · about 48 MB · about
 * US$ 0.14". The preview route does not return a price yet; the sheet labels the result as an
 * estimate and points to Settings › Usage for the real value. Replace this ratio when the server
 * sends its own estimate.
 */
const ESTIMATE_USD_PER_48_MB = 0.14;

export function estimateEmbeddingCostUsd(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return (bytes / (48 * 1024 * 1024)) * ESTIMATE_USD_PER_48_MB;
}

export function formatUsd(amount: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
  }).format(amount);
}

/** The size line a document carries: "PDF · 1,2 MB". */
export function knowledgeDocumentMeta(
  document: Pick<KnowledgeDocument, "mimeType" | "sizeBytes">,
  locale: string,
): string {
  return `${knowledgeDocumentKind(document.mimeType)} · ${formatKnowledgeBytes(document.sizeBytes, locale)}`;
}
