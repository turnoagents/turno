import { createRequire } from "node:module";
import type { Tiktoken } from "js-tiktoken";
import { MAX_CHUNKS_PER_DOCUMENT } from "./config";
import type { ExtractedPart } from "./extract";
import { KnowledgeError } from "./types";

/**
 * How much text one passage carries.
 *
 * 400–600 tokens is enough for a policy paragraph or a page fragment, and few enough that five
 * passages fit beside a question without crowding the model's own instructions. The overlap keeps a
 * sentence that crosses a boundary retrievable from both sides; it is not repeated in the answer.
 */
export const MAX_CHUNK_TOKENS = 550;
export const CHUNK_OVERLAP_TOKENS = 80;

/**
 * The tokenizer is ~35 MiB of BPE tables and only knowledge ingestion uses it. Loading it with
 * `require` on the first count keeps the API's startup heap free of it; the first upload pays
 * ~50 ms, not every request.
 */
let encoder: Tiktoken | undefined;
function tokenEncoder(): Tiktoken {
  if (!encoder) {
    const { getEncoding } = createRequire(import.meta.url)(
      "js-tiktoken",
    ) as typeof import("js-tiktoken");
    encoder = getEncoding("cl100k_base");
  }
  return encoder;
}

export function countTokens(text: string): number {
  return tokenEncoder().encode(text).length;
}

export type ChunkDraft = {
  content: string;
  locator: Record<string, unknown>;
  tokenCount: number;
};

export function chunkParts(
  parts: readonly ExtractedPart[],
  options: {
    maxTokens?: number;
    overlapTokens?: number;
    maxChunks?: number;
  } = {},
): ChunkDraft[] {
  const encoder = tokenEncoder();
  const maxTokens = options.maxTokens ?? MAX_CHUNK_TOKENS;
  const overlapTokens = Math.min(
    options.overlapTokens ?? CHUNK_OVERLAP_TOKENS,
    Math.floor(maxTokens / 2),
  );
  const maxChunks = options.maxChunks ?? MAX_CHUNKS_PER_DOCUMENT;
  const chunks: ChunkDraft[] = [];
  let lastContent = "";

  const push = (
    content: string,
    locator: Record<string, unknown>,
    tokens: number,
  ) => {
    const trimmed = content.trim();
    if (!trimmed || trimmed === lastContent) return;
    if (chunks.length >= maxChunks) {
      throw new KnowledgeError(
        "document_too_many_chunks",
        413,
        `This version accepts up to ${maxChunks} passages per document.`,
      );
    }
    lastContent = trimmed;
    chunks.push({ content: trimmed, locator, tokenCount: tokens });
  };

  for (const part of parts) {
    const paragraphs = part.text
      .split(/\n{2,}/)
      .map((paragraph) => paragraph.trim())
      .filter(Boolean);
    let current: string[] = [];
    let currentTokens = 0;

    const flush = (keepOverlap: boolean) => {
      if (current.length === 0) return;
      const text = current.join("\n\n");
      const tokens = countTokens(text);
      /*
       * After a long paragraph, `current` can be only the overlap carried into the next one. It is
       * not a passage of its own; skip it rather than storing 80 tokens with no new content.
       */
      if (!keepOverlap && chunks.length > 0 && tokens <= overlapTokens) {
        current = [];
        currentTokens = 0;
        return;
      }
      push(text, part.locator, tokens);
      if (keepOverlap) {
        const overlap = encoder
          .decode(encoder.encode(text).slice(-overlapTokens))
          .trim();
        current = overlap ? [overlap] : [];
        currentTokens = overlap ? countTokens(overlap) : 0;
      } else {
        current = [];
        currentTokens = 0;
      }
    };

    for (const paragraph of paragraphs) {
      const tokens = encoder.encode(paragraph);
      if (tokens.length > maxTokens) {
        flush(false);
        const step = maxTokens - overlapTokens;
        for (let start = 0; start < tokens.length; start += step) {
          const slice = tokens.slice(start, start + maxTokens);
          if (slice.length === 0) break;
          push(encoder.decode(slice), part.locator, slice.length);
          if (start + maxTokens >= tokens.length) break;
        }
        continue;
      }
      if (current.length > 0 && currentTokens + tokens.length > maxTokens) {
        flush(true);
      }
      current.push(paragraph);
      currentTokens += tokens.length;
    }
    flush(false);
  }

  return chunks;
}
