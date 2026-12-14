import type { FilePreview } from "@openbot/shared/delivered-file";
import { boundHtml } from "./html-bound";

/**
 * The preview for one stored file, or the "just a card" answer for a file nothing can render.
 *
 * THE BYTES DECIDE, NOT THE NAME. A `.pdf` that is really a zip, a `.png` that is really HTML: the
 * extension is a display fact and the person may have produced the file any way at all — a Bot wrote
 * it, a script wrote it, a model wrote it from a description. Every branch below checks a signature
 * before it trusts an extension, and a mismatch falls back to `none`, which is a card with a name, a
 * size and a download. Refusing to render is always available here; there is nothing to get wrong by
 * choosing it.
 *
 * NOTHING A BROWSER WOULD EXECUTE IS EVER RETURNED AS HTML. A delivered `.html` file is shown in a
 * frame with `sandbox=""` (no scripts, no same-origin), and a `.docx` is converted and then run
 * through {@link boundHtml}. The `html` field this file produces is untrusted-by-construction and
 * the panel must treat it that way — the sandbox is the real boundary, not the sanitizer.
 */
export async function buildPreview(input: {
  id: string;
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}): Promise<FilePreview> {
  const { id, name, mimeType, bytes } = input;
  const base = { id, name, size: bytes.byteLength, mimeType };
  const extension = extensionOfName(name);

  if (looksLikePdf(bytes)) return { ...base, kind: "pdf" };

  const imageKind = imageSignature(bytes);
  if (imageKind) return { ...base, kind: "image", mimeType: imageKind };

  const text = decodeText(bytes);

  if (extension === "docx" || looksLikeZip(bytes)) {
    /*
     * THE NAME PICKS THE PARSER, THE BYTES ONLY CONFIRM IT IS AN OFFICE ARCHIVE. Both a docx and an
     * xlsx are zips, so trying one parser and then the other gets it wrong in the direction that
     * matters: ExcelJS happily opens a Word package and returns a workbook with no sheets, so a
     * delivered Word file came back as an empty spreadsheet instead of its text.
     */
    if (looksLikeZip(bytes) && extension === "docx") {
      const generated = await docxToHtml(bytes);
      if (generated !== null)
        return { ...base, kind: "document", html: boundHtml(generated) };
    }
    if (looksLikeZip(bytes)) {
      const sheets = await xlsxSheets(bytes);
      if (sheets && sheets.length > 0)
        return { ...base, kind: "spreadsheet", sheets };
    }
    return { ...base, kind: "none" };
  }

  if (extension === "csv" && text !== null) {
    const rows = parseCsv(text);
    return {
      ...base,
      kind: "spreadsheet",
      sheets: [
        {
          name: name.replace(/\.csv$/i, ""),
          rows: rows.slice(0, MAX_ROWS).map((row) => row.slice(0, MAX_COLUMNS)),
          totalRows: rows.length,
        },
      ],
    };
  }

  /*
   * THE TEXT-BACKED KINDS NEED THE BYTES TO ACTUALLY BE TEXT.
   *
   * An earlier version read `text ?? ""` here, and a `.txt` whose bytes were a PNG header and a
   * bunch of NULs came back as an empty code preview: a panel that opens on nothing rather than the
   * download card the person needed. `decodeText` is the gate for every one of these, and a file
   * that fails it falls through to `none` below.
   */
  if (text === null) {
    /*
     * THE BYTES DECIDE, NOT THE NAME. A `.txt` whose bytes are binary is NOT code: it is a file
     * nothing here can render, and the person gets the card with a download. The exception is a
     * name whose type the panel shows structurally without needing to read the text — an `.html`
     * opens in a sandboxed frame from its bytes either way.
     */
    if (extension === "html" || extension === "htm")
      return { ...base, kind: "html" };
    return { ...base, kind: "none" };
  }

  if (extension === "html" || extension === "htm") {
    return { ...base, kind: "html", text: cut(text, MAX_TEXT) };
  }

  if (MARKDOWN.has(extension)) return markdownPreview(base, text);

  if (extension in CODE_LANGUAGES)
    return {
      ...base,
      kind: "code",
      language: CODE_LANGUAGES[extension],
      ...cutText(text),
    };

  /*
   * A name with no extension, or one nobody classified, still shows as text when its bytes ARE
   * text: a `.log`, a `Makefile`, a `README`. The signature checks above are what make this safe —
   * `decodeText` refuses anything with a NUL or a high proportion of control bytes.
   */
  return { ...base, kind: "code", language: "text", ...cutText(text) };
}

function extensionOfName(name: string): string {
  const last = name.split(/[\\/]/).at(-1) ?? name;
  const dot = last.lastIndexOf(".");
  if (dot <= 0 || dot === last.length - 1) return "";
  return last.slice(dot + 1).toLowerCase();
}

const PDF_PREFIX = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

export function looksLikePdf(bytes: Uint8Array): boolean {
  if (bytes.length < PDF_PREFIX.length) return false;
  return PDF_PREFIX.every((value, index) => bytes[index] === value);
}

export function looksLikeZip(bytes: Uint8Array): boolean {
  // PK\x03\x04 (a local header) or PK\x05\x06 (an empty archive).
  if (bytes.length < 4) return false;
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

/** The media type an image's bytes really are, or null when they are not a known image. */
export function imageSignature(bytes: Uint8Array): string | null {
  const starts = (prefix: readonly number[]) =>
    bytes.length >= prefix.length &&
    prefix.every((value, index) => bytes[index] === value);
  if (starts([0x89, 0x50, 0x4e, 0x47])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (starts([0x42, 0x4d])) return "image/bmp";
  // RIFF....WEBP
  if (
    starts([0x52, 0x49, 0x46, 0x46]) &&
    bytes.length > 11 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return "image/webp";
  // SVG is text that starts with a tag; the panel shows it as an <img>, never as markup.
  if (startsWithText(bytes, "<svg") || startsWithText(bytes, "<?xml"))
    return "image/svg+xml";
  return null;
}

function startsWithText(bytes: Uint8Array, prefix: string): boolean {
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(0, 512))
    .trimStart()
    .toLowerCase();
  return head.startsWith(prefix.toLowerCase());
}

/**
 * The bytes as text, or null when they are not text.
 *
 * A NUL is the cheapest reliable sign of a binary: images, PDFs and Office archives all carry them,
 * a file a person wrote does not. A few control characters are legitimate, so only a high share
 * refuses as well.
 */
export function decodeText(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  if (text.includes("\u0000")) return null;
  let control = 0;
  for (let index = 0; index < Math.min(text.length, 4096); index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)
      control += 1;
  }
  return control > 32 ? null : text;
}

const MAX_TEXT = 512 * 1024;
const MAX_ROWS = 1000;
const MAX_COLUMNS = 100;

function cut(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, limit);
}

/** The text and a note that it was cut, or just the text when it fits. */
export function cutText(text: string): { text: string; truncated?: true } {
  if (text.length <= MAX_TEXT) return { text };
  return { text: text.slice(0, MAX_TEXT), truncated: true };
}

const MARKDOWN = new Set(["md", "markdown", "mdown"]);

const CODE_LANGUAGES: Readonly<Record<string, string>> = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  mts: "typescript",
  tsx: "tsx",
  py: "python",
  rb: "ruby",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  sql: "sql",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  xml: "xml",
  css: "css",
  scss: "scss",
  txt: "text",
  log: "text",
  csv: "text",
  diff: "diff",
  patch: "diff",
};

function markdownPreview(
  base: { id: string; name: string; size: number; mimeType: string },
  text: string,
): FilePreview {
  return { ...base, kind: "markdown", ...cutText(text) };
}

/** Minimal RFC 4180 reader: quotes, doubled quotes, CRLF, and a final row without a newline. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += character;
      continue;
    }
    if (character === '"') {
      quoted = true;
      continue;
    }
    if (character === ",") {
      row.push(field);
      field = "";
      continue;
    }
    if (character === "\r" && text[index + 1] === "\n") continue;
    if (character === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      continue;
    }
    field += character;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** A docx rendered to HTML, or null when these bytes are not one. */
async function docxToHtml(bytes: Uint8Array): Promise<string | null> {
  try {
    const mammoth = await import("mammoth");
    const result = await mammoth.convertToHtml({
      buffer: Buffer.from(bytes) as unknown as never,
    });
    return result.value;
  } catch {
    return null;
  }
}

/** Every sheet of an xlsx, cut to the preview's rows and columns, or null when not one. */
async function xlsxSheets(
  bytes: Uint8Array,
): Promise<FilePreview["sheets"] | null> {
  try {
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(bytes) as unknown as never);
    const sheets = [];
    for (const sheet of workbook.worksheets) {
      const rows: string[][] = [];
      const total = sheet.rowCount;
      for (let index = 1; index <= Math.min(total, MAX_ROWS); index += 1) {
        const row = sheet.getRow(index);
        const cells: string[] = [];
        for (let column = 1; column <= MAX_COLUMNS; column += 1) {
          cells.push(cellText(row.getCell(column)));
        }
        rows.push(cells);
      }
      sheets.push({ name: sheet.name, rows, totalRows: total });
    }
    return sheets;
  } catch {
    return null;
  }
}

function cellText(cell: unknown): string {
  const value = (cell as { value?: unknown })?.value;
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const record = value as {
      text?: unknown;
      result?: unknown;
      richText?: { text?: unknown }[];
      formula?: unknown;
    };
    if (typeof record.text === "string") return record.text;
    if (Array.isArray(record.richText))
      return record.richText.map((part) => String(part.text ?? "")).join("");
    if (record.result !== undefined) return String(record.result);
    if (record.formula !== undefined) return `=${String(record.formula)}`;
  }
  return String(value);
}
