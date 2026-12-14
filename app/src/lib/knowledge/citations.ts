import { asText } from "../plugins/tool-result";
import type { KnowledgeCitation } from "./types";

/** The tool the server exposes; the answer cites its `n` values as `[n]`. */
export const KNOWLEDGE_TOOL_NAME = "search_knowledge";

/**
 * The citations in one tool result. The server wraps the search in an untrusted envelope and
 * returns `{query, results}`; a result that is not that shape contributes nothing rather than
 * breaking the transcript.
 */
export function readKnowledgeCitations(
  result: string | undefined,
): KnowledgeCitation[] {
  if (!result) return [];
  let body: unknown;
  // The runtime hands the tool's string back JSON-encoded (quotes and escapes around it), so decode
  // that layer first, as the tool activity does; otherwise the object is never reached.
  try {
    body = JSON.parse(asText(result));
  } catch {
    return [];
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return [];
  const { query, results } = body as { query?: unknown; results?: unknown };
  const search = typeof query === "string" ? query : "";
  if (!Array.isArray(results)) return [];

  return results.flatMap((value): KnowledgeCitation[] => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const item = value as {
      n?: unknown;
      documentId?: unknown;
      title?: unknown;
      locator?: unknown;
      snippet?: unknown;
      url?: unknown;
      score?: unknown;
    };
    if (
      typeof item.n !== "number" ||
      !Number.isInteger(item.n) ||
      item.n < 1 ||
      typeof item.documentId !== "string" ||
      typeof item.title !== "string" ||
      typeof item.snippet !== "string"
    ) {
      return [];
    }
    const locator =
      item.locator &&
      typeof item.locator === "object" &&
      !Array.isArray(item.locator)
        ? (item.locator as Record<string, unknown>)
        : {};
    return [
      {
        n: item.n,
        documentId: item.documentId,
        title: item.title,
        locator,
        snippet: item.snippet,
        url:
          typeof item.url === "string" && item.url.length > 0 ? item.url : null,
        score:
          typeof item.score === "number" && Number.isFinite(item.score)
            ? item.score
            : 0,
        query: search,
      },
    ];
  });
}
