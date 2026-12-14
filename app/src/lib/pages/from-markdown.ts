import {
  MAX_PAGE_BLOCKS,
  MAX_PAGE_DOCUMENT_BYTES,
  MAX_PAGE_TITLE_CHARS,
  type PageBlock,
  type PageBlockSource,
  type PageDocument,
} from "@openbot/shared/pages";

const SAFE_BYTE_CEILING = MAX_PAGE_DOCUMENT_BYTES - 8 * 1024;
const DEFAULT_TITLE_MAX = Math.min(120, MAX_PAGE_TITLE_CHARS);

/**
 * Neutralize raw HTML tags, script/style blocks, inline event handlers, and dangerous URI schemes
 * so every string placed in a `PageDocument` passes the server's `sanitizePageDocument` check.
 */
function sanitizeForPage(value: string): string {
  return value
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!doctype[^>]*>/gi, "")
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?>/gi, "")
    .replace(/\b(?:javascript|vbscript)\s*:/gi, "")
    .replace(/data\s*:\s*text\/html\s*[;,]/gi, "")
    .replace(/\bon[a-z]+\s*=/gi, "")
    .replace(/[<>]/g, "");
}

function cleanSingleLine(value: string): string {
  return sanitizeForPage(value)
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s*/, "")
    .replace(/^(?:[-*+]|\d+\.)\s+/, "")
    .replace(/[*_`~]/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Derive a clean default page title from an assistant Markdown reply:
 * first ATX heading if present, otherwise the first non-empty line, capped below
 * `MAX_PAGE_TITLE_CHARS`.
 */
export function extractPageTitleFromMarkdown(
  markdown: string,
  fallback = "Agent reply",
): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  for (const rawLine of lines) {
    const heading = rawLine.trim().match(/^#{1,6}\s+(.+?)\s*#*$/);
    if (heading?.[1]) {
      const cleaned = cleanSingleLine(heading[1]);
      if (cleaned) return truncateTitle(cleaned);
    }
  }
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^```/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed))
      continue;
    const cleaned = cleanSingleLine(trimmed);
    if (cleaned) return truncateTitle(cleaned);
  }
  return truncateTitle(cleanSingleLine(fallback) || "Agent reply");
}

function truncateTitle(value: string): string {
  if (value.length <= DEFAULT_TITLE_MAX) return value;
  return `${value.slice(0, DEFAULT_TITLE_MAX - 1).trimEnd()}…`;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => sanitizeForPage(cell.trim()));
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("-")) return false;
  return /^\|?[\s:|-]+\|?$/.test(trimmed);
}

function isHorizontalRule(line: string): boolean {
  return /^(?:-{3,}|\*{3,}|_{3,})$/.test(line.trim());
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

function trimBlocksToByteCeiling(blocks: PageBlock[]): PageBlock[] {
  const capped = blocks.slice(0, MAX_PAGE_BLOCKS);
  const doc: PageDocument = { schemaVersion: 1, layout: "stack", blocks: [] };

  for (const block of capped) {
    const candidate = [...doc.blocks, block];
    const size = utf8Bytes(JSON.stringify({ ...doc, blocks: candidate }));
    if (size <= SAFE_BYTE_CEILING) {
      doc.blocks = candidate;
      continue;
    }

    // If a single text-bearing block pushes us over the ceiling, truncate its text to fit.
    if (typeof block.props.text === "string" && doc.blocks.length === 0) {
      const text = block.props.text;
      let end = Math.min(text.length, SAFE_BYTE_CEILING - 2048);
      while (end > 64) {
        const sliced: PageBlock = {
          ...block,
          props: { ...block.props, text: `${text.slice(0, end).trimEnd()}…` },
        };
        if (
          utf8Bytes(JSON.stringify({ ...doc, blocks: [sliced] })) <=
          SAFE_BYTE_CEILING
        ) {
          doc.blocks = [sliced];
          break;
        }
        end = Math.floor(end * 0.75);
      }
    }
    break;
  }

  return doc.blocks;
}

/**
 * Convert an assistant Markdown reply into a declarative `PageDocument` (`schemaVersion: 1`)
 * using exclusively A2UI 1.0 catalog components (`Title`, `Markdown`, `Code`, `Blockquote`,
 * `Table`, `Divider`), strictly bounded by `MAX_PAGE_BLOCKS` and `MAX_PAGE_DOCUMENT_BYTES`.
 */
export function markdownToPageDocument(
  markdown: string,
  options?: {
    channelId?: string;
    sourceLabel?: string;
    fetchedAt?: string;
  },
): PageDocument {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: PageBlock[] = [];
  let nextId = 1;
  const makeId = () => `blk-${nextId++}`;

  let i = 0;
  while (i < lines.length && blocks.length < MAX_PAGE_BLOCKS) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = trimmed.match(/^```([a-zA-Z0-9_+-]*)\s*$/);
    if (fence) {
      const language = sanitizeForPage(fence[1] ?? "").trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1; // closing fence
      const text = sanitizeForPage(codeLines.join("\n"));
      if (text.trim()) {
        blocks.push({
          id: makeId(),
          component: "Code",
          props: {
            text,
            ...(language ? { language } : {}),
          },
        });
      }
      continue;
    }

    // Heading
    const heading = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (heading?.[1] && heading[2]) {
      const level = heading[1].length;
      const text = sanitizeForPage(heading[2]).trim();
      if (text) {
        blocks.push({
          id: makeId(),
          component: "Title",
          props: {
            text,
            size: level === 1 ? "lg" : level === 2 ? "md" : "sm",
          },
        });
      }
      i += 1;
      continue;
    }

    // Horizontal rule
    if (isHorizontalRule(trimmed)) {
      blocks.push({
        id: makeId(),
        component: "Divider",
        props: {},
      });
      i += 1;
      continue;
    }

    // GFM table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1] ?? "")
    ) {
      const columns = splitTableRow(trimmed).filter(Boolean);
      i += 2;
      const rows: string[][] = [];
      while (
        i < lines.length &&
        (lines[i] ?? "").trim().includes("|") &&
        (lines[i] ?? "").trim() !== ""
      ) {
        const cells = splitTableRow(lines[i] ?? "");
        if (columns.length > 0) {
          const normalized = columns.map((_, idx) => cells[idx] ?? "");
          rows.push(normalized);
        }
        i += 1;
      }
      if (columns.length > 0) {
        blocks.push({
          id: makeId(),
          component: "Table",
          props: {
            columns,
            rows,
          },
        });
        continue;
      }
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      const text = sanitizeForPage(quoteLines.join("\n")).trim();
      if (text) {
        blocks.push({
          id: makeId(),
          component: "Blockquote",
          props: { text },
        });
      }
      continue;
    }

    // Paragraph or list block (Markdown component preserves inline formatting and bullets)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const current = lines[i] ?? "";
      const currentTrimmed = current.trim();
      if (
        !currentTrimmed ||
        /^```/.test(currentTrimmed) ||
        /^#{1,6}\s+/.test(currentTrimmed) ||
        isHorizontalRule(currentTrimmed) ||
        currentTrimmed.startsWith(">") ||
        (currentTrimmed.includes("|") &&
          i + 1 < lines.length &&
          isTableSeparator(lines[i + 1] ?? ""))
      ) {
        break;
      }
      paraLines.push(current);
      i += 1;
    }
    const text = sanitizeForPage(paraLines.join("\n")).trim();
    if (text) {
      blocks.push({
        id: makeId(),
        component: "Markdown",
        props: { text },
      });
    }
  }

  if (blocks.length === 0) {
    const fallbackText = sanitizeForPage(markdown).trim() || "—";
    blocks.push({
      id: makeId(),
      component: "Text",
      props: { text: fallbackText },
    });
  }

  const safeBlocks = trimBlocksToByteCeiling(blocks);

  const channelRef = options?.channelId
    ? sanitizeForPage(options.channelId).trim()
    : "";
  if (channelRef && safeBlocks[0]) {
    const source: PageBlockSource = {
      kind: "conversation",
      label:
        sanitizeForPage(options?.sourceLabel ?? "Conversation").trim() ||
        "Conversation",
      ref: channelRef,
      fetchedAt: options?.fetchedAt ?? new Date().toISOString(),
    };
    safeBlocks[0] = {
      ...safeBlocks[0],
      sources: [source],
    };
  }

  return {
    schemaVersion: 1,
    layout: "stack",
    blocks: safeBlocks,
  };
}
