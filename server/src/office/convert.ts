import { parse as parseCsv } from "csv-parse/sync";
import ExcelJS from "exceljs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import mammoth from "mammoth";
import {
  columnIndexToLetters,
  columnLettersToIndex,
  evaluateSheetFormula,
  formatA1Cell,
  MAX_EXCEL_COL,
  MAX_EXCEL_ROW,
  MAX_NUM_FMT_LENGTH,
  MAX_OFFICE_FILE_BYTES,
  MAX_OFFICE_PREVIEW_ROWS,
  MAX_SHEET_CHARTS,
  MAX_SHEET_MERGES,
  MAX_SHEET_STYLED_CELLS,
  type OfficeCell,
  type OfficeCellBorderSide,
  type OfficeCellBorders,
  type OfficeContentSnapshot,
  type OfficeDocBlock,
  type OfficeDocumentSnapshot,
  type OfficeFileKind,
  type OfficePresentationSnapshot,
  type OfficeSheetChart,
  type OfficeSheetTab,
  type OfficeSlide,
  type OfficeWorkbookSnapshot,
  parseA1Cell,
} from "../../../shared/office.js";
import {
  buildDocxFromSanitizedHtml,
  type DocxAttachmentAsset,
} from "./docx-ooxml.js";
import { evaluateWorkbookFormulas } from "./formula-engine.js";

export class OfficeConversionError extends Error {
  readonly code:
    | "TOO_LARGE"
    | "ENCRYPTED_OR_PROTECTED"
    | "CORRUPTED"
    | "UNSUPPORTED"
    | "WRONG_CONTENT_TYPE";

  constructor(
    code:
      | "TOO_LARGE"
      | "ENCRYPTED_OR_PROTECTED"
      | "CORRUPTED"
      | "UNSUPPORTED"
      | "WRONG_CONTENT_TYPE",
    message: string,
  ) {
    super(message);
    this.name = "OfficeConversionError";
    this.code = code;
  }
}

const ALLOWED_HTML_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "br",
  "hr",
  "a",
  "img",
]);

const ALIGNABLE_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6"]);

function isAllowedImageSrc(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (/^https:\/\//i.test(trimmed)) return true;
  if (/^attachment:[A-Za-z0-9._-]{1,128}$/.test(trimmed)) return true;
  if (
    /^\/api\/(?:files|office\/[A-Za-z0-9_-]+\/attachments)\/[A-Za-z0-9._-]{1,128}$/.test(
      trimmed,
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Strict allowlist sanitizer for HTML coming from `.docx` conversion or client edits.
 * Strips `<script>`, `<style>`, `<iframe>`, `<object>`, `<svg>`, event handlers (`on*`),
 * and dangerous `javascript:` / `data:` / `http:` / `file:` URLs.
 */
export function sanitizeOfficeHtml(rawHtml: string): string {
  if (!rawHtml) return "";

  let cleaned = rawHtml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      /<\s*(script|style|iframe|object|embed|svg|math|form|input|button|textarea|select|meta|link|base)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
      "",
    )
    .replace(
      /<\s*(script|style|iframe|object|embed|svg|math|form|input|button|textarea|select|meta|link|base)[^>]*\/?>/gi,
      "",
    );

  cleaned = cleaned.replace(
    /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g,
    (_full, slash: string, rawTag: string, rawAttrs: string) => {
      const tag = rawTag.toLowerCase();
      if (!ALLOWED_HTML_TAGS.has(tag)) {
        return "";
      }
      if (slash === "/") {
        if (tag === "img" || tag === "br" || tag === "hr") return "";
        return `</${tag}>`;
      }
      if (tag === "a") {
        const hrefMatch =
          /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(rawAttrs);
        const href = (
          hrefMatch?.[1] ??
          hrefMatch?.[2] ??
          hrefMatch?.[3] ??
          ""
        ).trim();
        if (/^(https?:|mailto:)/i.test(href)) {
          const safeHref = escapeHtmlAttr(href);
          return `<a href="${safeHref}" rel="noopener noreferrer" target="_blank">`;
        }
        return "<a>";
      }
      if (tag === "img") {
        const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(
          rawAttrs,
        );
        const src = (
          srcMatch?.[1] ??
          srcMatch?.[2] ??
          srcMatch?.[3] ??
          ""
        ).trim();
        if (!isAllowedImageSrc(src)) {
          return "";
        }
        const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(
          rawAttrs,
        );
        const alt = (
          altMatch?.[1] ??
          altMatch?.[2] ??
          altMatch?.[3] ??
          ""
        ).trim();
        const safeSrc = escapeHtmlAttr(src);
        return alt
          ? `<img src="${safeSrc}" alt="${escapeHtmlAttr(alt)}">`
          : `<img src="${safeSrc}">`;
      }
      if (ALIGNABLE_TAGS.has(tag)) {
        const alignMatch =
          /\btext-align\s*:\s*(left|center|right|justify)\b/i.exec(rawAttrs);
        if (alignMatch) {
          return `<${tag} style="text-align:${alignMatch[1].toLowerCase()}">`;
        }
      }
      if (tag === "hr") {
        if (/\bdata-page-break\s*=\s*(?:"true"|'true'|true)/i.test(rawAttrs)) {
          return '<hr data-page-break="true">';
        }
        return "<hr>";
      }
      if (tag === "br") {
        return "<br>";
      }
      return `<${tag}>`;
    },
  );

  return cleaned.trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeHtmlAttr(value: string): string {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeXml(text: string): string {
  return text
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

function stripTags(html: string): string {
  return unescapeXml(
    html
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

/**
 * Checks whether an OOXML file is encrypted (OLE2 Compound File Binary Format, D0 CF 11 E0).
 */
function isEncryptedOleCompound(buf: Uint8Array): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0xd0 &&
    buf[1] === 0xcf &&
    buf[2] === 0x11 &&
    buf[3] === 0xe0
  );
}

const MAX_OFFICE_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_OFFICE_ZIP_ENTRIES = 2_000;
const MAX_OFFICE_ZIP_RATIO = 100;
const MIN_RATIO_CHECK_BYTES = 1024 * 1024;

function assertSizeLimit(buf: Uint8Array): void {
  if (buf.byteLength > MAX_OFFICE_FILE_BYTES) {
    throw new OfficeConversionError(
      "TOO_LARGE",
      `Arquivo excede o limite de ${Math.round(MAX_OFFICE_FILE_BYTES / (1024 * 1024))} MB.`,
    );
  }
}

/**
 * Inspects an OOXML ZIP container (`.xlsx`, `.docx`, `.pptx`) with `fflate` before
 * handing it to ExcelJS, mammoth, or XML parsers. Enforces entry count, declared
 * and actual decompressed byte caps, and compression-ratio bounds to block zip-bombs.
 */
function wrongContentTypeMessage(kind: "xlsx" | "docx" | "pptx"): string {
  if (kind === "xlsx") return "Este arquivo não é uma planilha.";
  if (kind === "docx") return "Este arquivo não é um documento.";
  return "Este arquivo não é uma apresentação.";
}

function assertDecompressedZipBounds(
  kind: "xlsx" | "docx" | "pptx",
  buf: Uint8Array,
): void {
  if (buf.byteLength < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new OfficeConversionError(
      "WRONG_CONTENT_TYPE",
      wrongContentTypeMessage(kind),
    );
  }

  let entryCount = 0;
  let declaredBytes = 0;
  let violation: string | null = null;

  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(buf, {
      filter(file) {
        entryCount += 1;
        if (entryCount > MAX_OFFICE_ZIP_ENTRIES) {
          violation = `Arquivo compactado excede o limite de ${MAX_OFFICE_ZIP_ENTRIES} entradas internas.`;
          return false;
        }
        const entrySize = Math.max(0, file.originalSize || 0);
        declaredBytes += entrySize;
        if (declaredBytes > MAX_OFFICE_ZIP_UNCOMPRESSED_BYTES) {
          violation = `Arquivo compactado excede o limite de ${Math.round(MAX_OFFICE_ZIP_UNCOMPRESSED_BYTES / (1024 * 1024))} MB ao descompactar.`;
          return false;
        }
        if (
          declaredBytes > MIN_RATIO_CHECK_BYTES &&
          declaredBytes / Math.max(1, buf.byteLength) > MAX_OFFICE_ZIP_RATIO
        ) {
          violation =
            "Arquivo compactado rejeitado por taxa de compressão suspeita (possível zip-bomb).";
          return false;
        }
        return true;
      },
    });
  } catch (err) {
    if (violation) {
      throw new OfficeConversionError("TOO_LARGE", violation);
    }
    throw new OfficeConversionError(
      "CORRUPTED",
      `Arquivo compactado inválido ou corrompido: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (violation) {
    throw new OfficeConversionError("TOO_LARGE", violation);
  }

  let actualBytes = 0;
  for (const data of Object.values(entries)) {
    actualBytes += data.byteLength;
    if (actualBytes > MAX_OFFICE_ZIP_UNCOMPRESSED_BYTES) {
      throw new OfficeConversionError(
        "TOO_LARGE",
        `Arquivo compactado excede o limite de ${Math.round(MAX_OFFICE_ZIP_UNCOMPRESSED_BYTES / (1024 * 1024))} MB ao descompactar.`,
      );
    }
  }
  if (
    actualBytes > MIN_RATIO_CHECK_BYTES &&
    actualBytes / Math.max(1, buf.byteLength) > MAX_OFFICE_ZIP_RATIO
  ) {
    throw new OfficeConversionError(
      "TOO_LARGE",
      "Arquivo compactado rejeitado por taxa de compressão suspeita (possível zip-bomb).",
    );
  }

  const entryNames = Object.keys(entries).map((name) =>
    name.replace(/^\.?\//, "").toLowerCase(),
  );
  if (kind === "xlsx" && !entryNames.includes("xl/workbook.xml")) {
    throw new OfficeConversionError(
      "WRONG_CONTENT_TYPE",
      wrongContentTypeMessage("xlsx"),
    );
  }
  if (kind === "docx" && !entryNames.includes("word/document.xml")) {
    throw new OfficeConversionError(
      "WRONG_CONTENT_TYPE",
      wrongContentTypeMessage("docx"),
    );
  }
  if (
    kind === "pptx" &&
    !entryNames.includes("ppt/presentation.xml") &&
    !entryNames.some((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
  ) {
    throw new OfficeConversionError(
      "WRONG_CONTENT_TYPE",
      wrongContentTypeMessage("pptx"),
    );
  }
}

export async function importOfficeBuffer(
  kind: OfficeFileKind,
  buffer: Uint8Array,
  title: string,
): Promise<OfficeContentSnapshot> {
  assertSizeLimit(buffer);

  if (kind === "xlsx" || kind === "docx" || kind === "pptx") {
    if (isEncryptedOleCompound(buffer)) {
      throw new OfficeConversionError(
        "ENCRYPTED_OR_PROTECTED",
        "Este arquivo está protegido por senha ou criptografado.",
      );
    }
    assertDecompressedZipBounds(kind, buffer);
  }

  switch (kind) {
    case "xlsx":
      return importXlsxBuffer(buffer);
    case "csv":
      return importCsvBuffer(buffer, title);
    case "docx":
      return importDocxBuffer(buffer, title);
    case "pptx":
      return importPptxBuffer(buffer);
    default:
      throw new OfficeConversionError(
        "UNSUPPORTED",
        `Formato não suportado: ${String(kind)}`,
      );
  }
}

async function importXlsxBuffer(
  buffer: Uint8Array,
): Promise<OfficeWorkbookSnapshot> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(Buffer.from(buffer) as unknown as ArrayBuffer);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/password|encrypt|protected/i.test(msg)) {
      throw new OfficeConversionError(
        "ENCRYPTED_OR_PROTECTED",
        "Planilha protegida por senha.",
      );
    }
    throw new OfficeConversionError(
      "CORRUPTED",
      `Não foi possível ler a planilha .xlsx: ${msg}`,
    );
  }

  const sheets: OfficeSheetTab[] = [];
  let truncated = false;
  let maxTotalRows = 0;

  workbook.eachSheet((ws, sheetIndex) => {
    const cells: Record<string, OfficeCell> = {};
    let styledCellCount = 0;
    const totalRows = ws.rowCount || 0;
    if (totalRows > maxTotalRows) maxTotalRows = totalRows;
    const rowLimit = Math.min(totalRows, MAX_OFFICE_PREVIEW_ROWS);
    if (totalRows > MAX_OFFICE_PREVIEW_ROWS) {
      truncated = true;
    }

    let maxCol = Math.max(ws.columnCount || 0, 8);

    for (let r = 1; r <= rowLimit; r += 1) {
      const row = ws.getRow(r);
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        if (colNumber > maxCol) maxCol = colNumber;
        const ref = formatA1Cell(r - 1, colNumber - 1);
        const raw = cell.value;

        let value: string | number | boolean | null = null;
        let formula: string | undefined;

        if (raw === null || raw === undefined) {
          value = null;
        } else if (typeof raw === "object" && "formula" in raw && raw.formula) {
          formula = raw.formula.startsWith("=")
            ? raw.formula
            : `=${raw.formula}`;
          const res = (raw as { result?: unknown }).result;
          if (
            typeof res === "number" ||
            typeof res === "string" ||
            typeof res === "boolean"
          ) {
            value = res;
          } else {
            value = null;
          }
        } else if (raw instanceof Date) {
          value = raw.toISOString().slice(0, 10);
        } else if (
          typeof raw === "object" &&
          "richText" in raw &&
          Array.isArray(raw.richText)
        ) {
          value = raw.richText.map((part) => part.text ?? "").join("");
        } else if (
          typeof raw === "object" &&
          "text" in raw &&
          typeof raw.text === "string"
        ) {
          value = raw.text;
        } else if (
          typeof raw === "string" ||
          typeof raw === "number" ||
          typeof raw === "boolean"
        ) {
          value = raw;
        } else {
          value = String(raw);
        }

        const format: NonNullable<OfficeCell["format"]> = {};
        if (cell.font?.bold) format.bold = true;
        if (cell.font?.italic) format.italic = true;
        if (cell.font?.strike) format.strike = true;
        if (cell.font?.underline) format.underline = true;
        const textColor = argbToHex(cell.font?.color?.argb);
        if (textColor) format.textColor = textColor;
        if (
          cell.fill?.type === "pattern" &&
          cell.fill.pattern === "solid" &&
          cell.fill.fgColor?.argb
        ) {
          const fillColor = argbToHex(cell.fill.fgColor.argb);
          if (fillColor) format.fillColor = fillColor;
        }
        if (
          cell.alignment?.horizontal === "left" ||
          cell.alignment?.horizontal === "center" ||
          cell.alignment?.horizontal === "right"
        ) {
          format.align = cell.alignment.horizontal;
        }
        if (
          cell.alignment?.vertical === "top" ||
          cell.alignment?.vertical === "middle" ||
          cell.alignment?.vertical === "bottom"
        ) {
          format.vAlign = cell.alignment.vertical;
        }
        if (cell.alignment?.wrapText) format.wrap = true;
        const borders = readExcelBorders(cell.border);
        if (borders) format.borders = borders;
        if (typeof cell.numFmt === "string" && cell.numFmt.trim()) {
          const trimmedFmt = cell.numFmt.trim();
          if (trimmedFmt.toLowerCase() !== "general") {
            format.numFmt = trimmedFmt.slice(0, MAX_NUM_FMT_LENGTH);
          }
          if (trimmedFmt.includes("%")) format.numberFormat = "percent";
          else if (/R\$|\$|€|£/.test(trimmedFmt)) {
            format.numberFormat = "currency";
            format.currencyCode = trimmedFmt.includes("R$") ? "BRL" : "USD";
          }
        }

        const hasStyle = Object.keys(format).length > 0;
        const includeStyle =
          hasStyle && styledCellCount < MAX_SHEET_STYLED_CELLS;
        if (includeStyle) styledCellCount += 1;

        cells[ref] = {
          value,
          ...(formula ? { formula } : {}),
          ...(includeStyle ? { format } : {}),
        };
      });
    }

    const columnWidths: Record<string, number> = {};
    for (const col of ws.columns ?? []) {
      if (
        typeof col.number === "number" &&
        typeof col.width === "number" &&
        col.width > 0
      ) {
        columnWidths[String(col.number)] = Math.max(
          40,
          Math.min(600, Math.round(col.width * 7)),
        );
      }
    }

    const rowHeights: Record<string, number> = {};
    for (let r = 1; r <= rowLimit; r += 1) {
      const row = ws.getRow(r);
      if (typeof row.height === "number" && row.height > 0) {
        rowHeights[String(r)] = Math.max(
          12,
          Math.min(600, Math.round(row.height * 1.333)),
        );
      }
    }

    const rawMerges = Array.isArray((ws.model as { merges?: unknown }).merges)
      ? (ws.model as { merges: unknown[] }).merges.filter(
          (m): m is string =>
            typeof m === "string" &&
            /^\$?[A-Za-z]{1,4}\$?[1-9][0-9]*(?::\$?[A-Za-z]{1,4}\$?[1-9][0-9]*)?$/.test(
              m,
            ),
        )
      : [];
    const merges = rawMerges.slice(0, MAX_SHEET_MERGES);

    const frozenView = (ws.views ?? []).find((v) => v?.state === "frozen") as
      | { ySplit?: number; xSplit?: number }
      | undefined;
    const frozenRows =
      typeof frozenView?.ySplit === "number" && frozenView.ySplit > 0
        ? Math.min(100, Math.round(frozenView.ySplit))
        : undefined;
    const frozenCols =
      typeof frozenView?.xSplit === "number" && frozenView.xSplit > 0
        ? Math.min(100, Math.round(frozenView.xSplit))
        : undefined;

    sheets.push({
      id: `sheet-${sheetIndex}`,
      name: ws.name || `Aba ${sheetIndex}`,
      rowCount: Math.max(rowLimit, 20),
      colCount: Math.max(maxCol, 8),
      cells,
      ...(Object.keys(columnWidths).length > 0 ? { columnWidths } : {}),
      ...(Object.keys(rowHeights).length > 0 ? { rowHeights } : {}),
      ...(merges.length > 0 ? { merges } : {}),
      ...(frozenRows !== undefined ? { frozenRows } : {}),
      ...(frozenCols !== undefined ? { frozenCols } : {}),
    });
  });

  if (sheets.length === 0) {
    sheets.push({
      id: "sheet-1",
      name: "Planilha 1",
      rowCount: 20,
      colCount: 8,
      cells: {},
    });
  }

  const extractedCharts = extractChartsFromXlsx(buffer, sheets.length);
  for (let i = 0; i < sheets.length; i += 1) {
    const sheetCharts = extractedCharts.get(i + 1);
    if (sheetCharts && sheetCharts.length > 0) {
      sheets[i] = {
        ...sheets[i],
        charts: sheetCharts.slice(0, MAX_SHEET_CHARTS),
      };
    }
  }

  return evaluateWorkbookFormulas({
    kind: "xlsx",
    sheets,
    activeSheetId: sheets[0].id,
    truncated,
    totalRows: maxTotalRows,
  });
}

async function importCsvBuffer(
  buffer: Uint8Array,
  title: string,
): Promise<OfficeWorkbookSnapshot> {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  let records: string[][];
  try {
    records = parseCsv(text, {
      relax_column_count: true,
      skip_empty_lines: false,
      bom: true,
    }) as string[][];
  } catch (err) {
    throw new OfficeConversionError(
      "CORRUPTED",
      `Não foi possível ler o CSV: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const totalRows = records.length;
  const truncated = totalRows > MAX_OFFICE_PREVIEW_ROWS;
  const rowLimit = Math.min(totalRows, MAX_OFFICE_PREVIEW_ROWS);
  const cells: Record<string, OfficeCell> = {};
  let maxCol = 8;

  for (let r = 0; r < rowLimit; r += 1) {
    const row = records[r] ?? [];
    if (row.length > maxCol) maxCol = row.length;
    for (let c = 0; c < row.length; c += 1) {
      const raw = row[c];
      if (raw === undefined || raw === "") continue;
      const ref = formatA1Cell(r, c);
      const trimmed = raw.trim();
      if (trimmed.startsWith("=")) {
        cells[ref] = { value: null, formula: trimmed };
      } else if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
        cells[ref] = { value: Number(trimmed) };
      } else {
        cells[ref] = { value: raw };
      }
    }
  }

  const sheetName = title.replace(/\.csv$/i, "").slice(0, 60) || "Dados";
  return evaluateWorkbookFormulas({
    kind: "csv",
    sheets: [
      {
        id: "sheet-1",
        name: sheetName,
        rowCount: Math.max(rowLimit, 20),
        colCount: maxCol,
        cells,
      },
    ],
    activeSheetId: "sheet-1",
    truncated,
    totalRows,
  });
}

export function htmlToDocBlocks(safeHtml: string): OfficeDocBlock[] {
  const blocks: OfficeDocBlock[] = [];
  const blockRegex =
    /<(h[1-6]|p|blockquote|pre|ul|ol|table)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
  let index = 0;

  for (const match of safeHtml.matchAll(blockRegex)) {
    index += 1;
    const tag = match[1].toLowerCase();
    const inner = match[2];
    const id = `b-${index}`;

    if (tag.startsWith("h")) {
      const level = Number.parseInt(tag.slice(1), 10) || 1;
      blocks.push({
        id,
        type: "heading",
        level,
        text: stripTags(inner),
        html: `<${tag}>${inner}</${tag}>`,
      });
    } else if (tag === "p") {
      const text = stripTags(inner);
      if (text.length > 0) {
        blocks.push({
          id,
          type: "paragraph",
          text,
          html: `<p>${inner}</p>`,
        });
      }
    } else if (tag === "blockquote") {
      blocks.push({
        id,
        type: "blockquote",
        text: stripTags(inner),
        html: `<blockquote>${inner}</blockquote>`,
      });
    } else if (tag === "pre") {
      blocks.push({
        id,
        type: "code",
        text: stripTags(inner),
        html: `<pre>${inner}</pre>`,
      });
    } else if (tag === "ul" || tag === "ol") {
      const items: string[] = [];
      const liRegex = /<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/gi;
      for (const liMatch of inner.matchAll(liRegex)) {
        items.push(stripTags(liMatch[1]));
      }
      blocks.push({
        id,
        type: tag === "ul" ? "bullet_list" : "ordered_list",
        text: items.join("\n"),
        items,
        html: `<${tag}>${inner}</${tag}>`,
      });
    } else if (tag === "table") {
      const rows: string[][] = [];
      const trRegex = /<tr(?:\s[^>]*)?>([\s\S]*?)<\/tr>/gi;
      for (const trMatch of inner.matchAll(trRegex)) {
        const rowCells: string[] = [];
        const cellRegex = /<(?:td|th)(?:\s[^>]*)?>([\s\S]*?)<\/(?:td|th)>/gi;
        for (const cellMatch of trMatch[1].matchAll(cellRegex)) {
          rowCells.push(stripTags(cellMatch[1]));
        }
        if (rowCells.length > 0) rows.push(rowCells);
      }
      blocks.push({
        id,
        type: "table",
        text: rows.map((r) => r.join(" | ")).join("\n"),
        rows,
        html: `<table>${inner}</table>`,
      });
    }
  }

  if (blocks.length === 0) {
    const plain = stripTags(safeHtml);
    if (plain.length > 0) {
      blocks.push({
        id: "b-1",
        type: "paragraph",
        text: plain,
        html: `<p>${escapeHtml(plain)}</p>`,
      });
    }
  }

  return blocks;
}

export function docBlocksToHtml(blocks: OfficeDocBlock[]): string {
  return blocks
    .map((block) => {
      if (block.html) return sanitizeOfficeHtml(block.html);
      switch (block.type) {
        case "heading": {
          const lvl = Math.min(Math.max(block.level ?? 1, 1), 6);
          return `<h${lvl}>${escapeHtml(block.text)}</h${lvl}>`;
        }
        case "blockquote":
          return `<blockquote><p>${escapeHtml(block.text)}</p></blockquote>`;
        case "code":
          return `<pre><code>${escapeHtml(block.text)}</code></pre>`;
        case "bullet_list": {
          const items = block.items ?? block.text.split("\n").filter(Boolean);
          return `<ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul>`;
        }
        case "ordered_list": {
          const items = block.items ?? block.text.split("\n").filter(Boolean);
          return `<ol>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ol>`;
        }
        case "table": {
          const rows = block.rows ?? [];
          return `<table><tbody>${rows
            .map(
              (r) =>
                `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`,
            )
            .join("")}</tbody></table>`;
        }
        default:
          return `<p>${escapeHtml(block.text)}</p>`;
      }
    })
    .join("\n");
}

function countWords(blocks: OfficeDocBlock[]): number {
  const joined = blocks
    .map((b) => b.text)
    .join(" ")
    .trim();
  if (!joined) return 0;
  return joined.split(/\s+/).filter(Boolean).length;
}

const ALLOWED_DOCX_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
]);
const MAX_IN_MEMORY_DOCX_ATTACHMENTS = 200;
const inMemoryDocxAttachments = new Map<string, DocxAttachmentAsset>();

function rememberDocxAttachment(id: string, asset: DocxAttachmentAsset): void {
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) return;
  if (inMemoryDocxAttachments.size >= MAX_IN_MEMORY_DOCX_ATTACHMENTS) {
    const oldest = inMemoryDocxAttachments.keys().next().value;
    if (oldest !== undefined) inMemoryDocxAttachments.delete(oldest);
  }
  inMemoryDocxAttachments.set(id, asset);
}

function resolveDocxAttachments(
  snapshot: OfficeDocumentSnapshot,
  explicit?: Record<string, DocxAttachmentAsset>,
): Record<string, DocxAttachmentAsset> | undefined {
  const merged: Record<string, DocxAttachmentAsset> = {};
  if (snapshot.attachments) {
    for (const [id, entry] of Object.entries(snapshot.attachments)) {
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) continue;
      const bytes = new Uint8Array(Buffer.from(entry.base64, "base64"));
      if (bytes.byteLength > 0) {
        merged[id] = { bytes, mimeType: entry.mimeType };
      }
    }
  }
  if (explicit) {
    for (const [id, asset] of Object.entries(explicit)) {
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) continue;
      merged[id] = asset;
      rememberDocxAttachment(id, asset);
    }
  }
  // Resolve any remaining internal `attachment:<id>` references from the bounded in-process cache.
  const html = snapshot.html ?? "";
  for (const match of html.matchAll(/attachment:([A-Za-z0-9._-]{1,128})/g)) {
    const id = match[1];
    if (!merged[id]) {
      const cached = inMemoryDocxAttachments.get(id);
      if (cached) merged[id] = cached;
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

const PAGE_BREAK_SENTINEL = "__TURNO_DOCX_PAGE_BREAK__";

function extractDocxMetadataAndMarkBreaks(buffer: Uint8Array): {
  processedBuffer: Uint8Array;
  headerText?: string;
  footerText?: string;
  showPageNumber?: boolean;
} {
  try {
    const entries = unzipSync(buffer);
    let headerText: string | undefined;
    let footerText: string | undefined;
    let showPageNumber: boolean | undefined;

    const extractWordText = (xml: string): string => {
      const withoutFields = xml.replace(
        /<w:r(?:\s[^>]*)?>\s*<w:fldChar[^>]*w:fldCharType="begin"[^>]*\/>[\s\S]*?<w:fldChar[^>]*w:fldCharType="end"[^>]*\/>\s*<\/w:r>/g,
        "",
      );
      const parts: string[] = [];
      for (const m of withoutFields.matchAll(
        /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g,
      )) {
        const t = unescapeXml(m[1]);
        if (t) parts.push(t);
      }
      return parts.join("").trim();
    };

    const headerEntry =
      entries["word/header1.xml"] ??
      entries["word/header.xml"] ??
      Object.entries(entries).find(([k]) =>
        /^word\/header\d+\.xml$/i.test(k),
      )?.[1];
    if (headerEntry) {
      const text = extractWordText(strFromU8(headerEntry));
      if (text) headerText = text.slice(0, 300);
    }

    const footerEntry =
      entries["word/footer1.xml"] ??
      entries["word/footer.xml"] ??
      Object.entries(entries).find(([k]) =>
        /^word\/footer\d+\.xml$/i.test(k),
      )?.[1];
    if (footerEntry) {
      const footerXml = strFromU8(footerEntry);
      if (
        /<w:instrText[^>]*>\s*PAGE\b/i.test(footerXml) ||
        /<w:fldSimple[^>]*\bPAGE\b/i.test(footerXml)
      ) {
        showPageNumber = true;
      }
      const rawFooter = extractWordText(footerXml)
        .replace(/\s*[|·]\s*$/, "")
        .trim();
      if (rawFooter) footerText = rawFooter.slice(0, 300);
    }

    let processedBuffer = buffer;
    const docEntry = entries["word/document.xml"];
    if (docEntry) {
      const docXml = strFromU8(docEntry);
      if (/<w:br\b[^>]*w:type="page"[^>]*\/>/i.test(docXml)) {
        const markedXml = docXml
          .replace(
            /<w:p\b[^>]*>(?:\s*<w:pPr>[\s\S]*?<\/w:pPr>)?\s*<w:r\b[^>]*>\s*<w:br\b[^>]*w:type="page"[^>]*\/>\s*<\/w:r>\s*<\/w:p>/gi,
            `<w:p><w:r><w:t>${PAGE_BREAK_SENTINEL}</w:t></w:r></w:p>`,
          )
          .replace(
            /<w:br\b[^>]*w:type="page"[^>]*\/>/gi,
            `</w:t></w:r></w:p><w:p><w:r><w:t>${PAGE_BREAK_SENTINEL}</w:t></w:r></w:p><w:p><w:r><w:t>`,
          );
        entries["word/document.xml"] = strToU8(markedXml);
        processedBuffer = zipSync(entries);
      }
    }

    return {
      processedBuffer,
      ...(headerText ? { headerText } : {}),
      ...(footerText ? { footerText } : {}),
      ...(showPageNumber ? { showPageNumber } : {}),
    };
  } catch {
    return { processedBuffer: buffer };
  }
}

async function importDocxBuffer(
  buffer: Uint8Array,
  title: string,
): Promise<OfficeDocumentSnapshot> {
  try {
    const meta = extractDocxMetadataAndMarkBreaks(buffer);
    const attachments: Record<
      string,
      { base64: string; mimeType: "image/png" | "image/jpeg" | "image/gif" }
    > = {};
    let imageSeq = 0;
    const result = await mammoth.convertToHtml(
      { buffer: Buffer.from(meta.processedBuffer) },
      {
        styleMap: ["u => u", "strike => s"],
        convertImage: mammoth.images.imgElement(async (image) => {
          const rawMime = (image.contentType || "").toLowerCase();
          const normalizedMime =
            rawMime === "image/jpg" ? "image/jpeg" : rawMime;
          if (!ALLOWED_DOCX_IMAGE_MIMES.has(normalizedMime)) {
            return { src: "" };
          }
          const base64 = await image.read("base64");
          if (!base64 || imageSeq >= 50) {
            return { src: "" };
          }
          imageSeq += 1;
          const id = `img-${imageSeq}`;
          const mimeType = normalizedMime as
            | "image/png"
            | "image/jpeg"
            | "image/gif";
          attachments[id] = { base64, mimeType };
          rememberDocxAttachment(id, {
            bytes: new Uint8Array(Buffer.from(base64, "base64")),
            mimeType,
          });
          return { src: `attachment:${id}` };
        }),
      },
    );
    const htmlWithBreaks = result.value
      .replace(
        new RegExp(`<p[^>]*>\\s*${PAGE_BREAK_SENTINEL}\\s*</p>`, "g"),
        '<hr data-page-break="true">',
      )
      .replace(
        new RegExp(PAGE_BREAK_SENTINEL, "g"),
        '<hr data-page-break="true">',
      );
    const safeHtml = sanitizeOfficeHtml(htmlWithBreaks);
    const blocks = htmlToDocBlocks(safeHtml);
    return {
      kind: "docx",
      title,
      html: safeHtml || docBlocksToHtml(blocks),
      blocks,
      wordCount: countWords(blocks),
      ...(meta.headerText ? { headerText: meta.headerText } : {}),
      ...(meta.footerText ? { footerText: meta.footerText } : {}),
      ...(meta.showPageNumber ? { showPageNumber: true } : {}),
      ...(Object.keys(attachments).length > 0 ? { attachments } : {}),
    };
  } catch (err) {
    throw new OfficeConversionError(
      "CORRUPTED",
      `Não foi possível ler o documento .docx: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function importPptxBuffer(buffer: Uint8Array): OfficePresentationSnapshot {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(buffer);
  } catch (err) {
    throw new OfficeConversionError(
      "CORRUPTED",
      `Não foi possível ler a apresentação .pptx: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const slideKeys = Object.keys(entries)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number.parseInt(/slide(\d+)\.xml/i.exec(a)?.[1] ?? "0", 10);
      const nb = Number.parseInt(/slide(\d+)\.xml/i.exec(b)?.[1] ?? "0", 10);
      return na - nb;
    });

  const slides: OfficeSlide[] = slideKeys.map((key, idx) => {
    const xml = strFromU8(entries[key]);
    const texts: string[] = [];
    const textRegex = /<a:t[^>]*>([\s\S]*?)<\/a:t>/g;
    for (const m of xml.matchAll(textRegex)) {
      const t = unescapeXml(m[1]).trim();
      if (t) texts.push(t);
    }

    const slideNum = idx + 1;
    const notesKey = `ppt/notesSlides/notesSlide${slideNum}.xml`;
    let notes: string | undefined;
    if (entries[notesKey]) {
      const notesXml = strFromU8(entries[notesKey]);
      const noteParts: string[] = [];
      const noteRegex = /<a:t[^>]*>([\s\S]*?)<\/a:t>/g;
      for (const nm of notesXml.matchAll(noteRegex)) {
        const t = unescapeXml(nm[1]).trim();
        if (t) noteParts.push(t);
      }
      if (noteParts.length > 0) notes = noteParts.join(" ");
    }

    return {
      index: slideNum,
      title: texts[0] ?? `Slide ${slideNum}`,
      texts: texts.slice(1),
      ...(notes ? { notes } : {}),
    };
  });

  return { kind: "pptx", slides };
}

export async function exportOfficeSnapshot(
  snapshot: OfficeContentSnapshot,
  targetFormat?: "xlsx" | "csv" | "docx",
  options?: { sheet?: string },
): Promise<{ buffer: Uint8Array; mimeType: string; extension: string }> {
  if (snapshot.kind === "xlsx" || snapshot.kind === "csv") {
    const format = targetFormat ?? snapshot.kind;
    if (format === "csv") {
      const csvText = exportWorkbookToCsv(snapshot, options?.sheet);
      return {
        buffer: new TextEncoder().encode(csvText),
        mimeType: "text/csv; charset=utf-8",
        extension: "csv",
      };
    }
    const xlsxBuf = await exportWorkbookToXlsx(snapshot);
    return {
      buffer: xlsxBuf,
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      extension: "xlsx",
    };
  }

  if (snapshot.kind === "docx") {
    const docxBuf = exportDocumentToDocx(snapshot);
    return {
      buffer: docxBuf,
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      extension: "docx",
    };
  }

  throw new OfficeConversionError(
    "UNSUPPORTED",
    "Apresentações .pptx são somente visualização e devem ser baixadas no formato original.",
  );
}

const DANGEROUS_DDE_FORMULA =
  /^[\s=+\-@]*(?:(?:cmd|powershell|wscript|cscript|mshta|bash|sh|rundll32|regsvr32|webservice|importdata|importxml|importhtml|importrange)\b|[A-Za-z0-9_.-]+\|)/i;

function hexToArgb(hex: string): string {
  const raw = hex.replace(/^#/, "").toUpperCase();
  const six =
    raw.length === 3
      ? raw
          .split("")
          .map((c) => c + c)
          .join("")
      : raw;
  return `FF${six}`;
}

function argbToHex(argb: string | undefined): string | undefined {
  if (!argb || typeof argb !== "string") return undefined;
  const cleaned = argb.trim().replace(/^#/, "").toUpperCase();
  if (cleaned === "00000000") return undefined;
  if (/^[0-9A-F]{8}$/.test(cleaned)) {
    if (cleaned.startsWith("00")) return undefined;
    return `#${cleaned.slice(2)}`;
  }
  if (/^[0-9A-F]{6}$/.test(cleaned)) {
    return `#${cleaned}`;
  }
  return undefined;
}

const ALLOWED_BORDER_STYLES = new Set([
  "thin",
  "medium",
  "thick",
  "dashed",
  "dotted",
  "double",
]);

function readExcelBorderSide(
  side: Partial<ExcelJS.Border> | undefined,
): OfficeCellBorderSide | undefined {
  if (!side?.style || !ALLOWED_BORDER_STYLES.has(side.style)) return undefined;
  const color = argbToHex(side.color?.argb);
  return {
    style: side.style as OfficeCellBorderSide["style"],
    ...(color ? { color } : {}),
  };
}

function readExcelBorders(
  border: Partial<ExcelJS.Borders> | undefined,
): OfficeCellBorders | undefined {
  if (!border) return undefined;
  const top = readExcelBorderSide(border.top);
  const right = readExcelBorderSide(border.right);
  const bottom = readExcelBorderSide(border.bottom);
  const left = readExcelBorderSide(border.left);
  if (!top && !right && !bottom && !left) return undefined;
  return {
    ...(top ? { top } : {}),
    ...(right ? { right } : {}),
    ...(bottom ? { bottom } : {}),
    ...(left ? { left } : {}),
  };
}

function toExcelBorderSide(
  side: OfficeCellBorderSide | undefined,
): Partial<ExcelJS.Border> | undefined {
  if (!side) return undefined;
  return {
    style: side.style,
    ...(side.color ? { color: { argb: hexToArgb(side.color) } } : {}),
  };
}

async function exportWorkbookToXlsx(
  snapshot: OfficeWorkbookSnapshot,
): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Turno";
  workbook.modified = new Date();

  const usedSheetNames = new Set<string>();
  for (const sheet of snapshot.sheets) {
    const sanitizedBase =
      sheet.name
        .replace(/[[\]:*?/\\]/g, "_")
        .trim()
        .slice(0, 31) || "Planilha";
    let uniqueName = sanitizedBase;
    let suffix = 2;
    while (usedSheetNames.has(uniqueName.toLowerCase())) {
      const tail = `_${suffix++}`;
      uniqueName = `${sanitizedBase.slice(0, 31 - tail.length)}${tail}`;
    }
    usedSheetNames.add(uniqueName.toLowerCase());
    const ws = workbook.addWorksheet(uniqueName);
    for (const [ref, cell] of Object.entries(sheet.cells)) {
      let parsed: ReturnType<typeof parseA1Cell>;
      try {
        parsed = parseA1Cell(ref);
      } catch {
        continue;
      }
      if (
        parsed.row < 0 ||
        parsed.row >= MAX_EXCEL_ROW ||
        parsed.col < 0 ||
        parsed.col >= MAX_EXCEL_COL
      ) {
        continue;
      }
      const excelCell = ws.getCell(parsed.row + 1, parsed.col + 1);
      if (cell.formula) {
        const trimmedFormula = cell.formula.trim();
        if (DANGEROUS_DDE_FORMULA.test(trimmedFormula)) {
          // Never emit DDE / command-execution formulas; write as harmless text.
          excelCell.value = trimmedFormula;
        } else {
          const cleanFormula = trimmedFormula.startsWith("=")
            ? trimmedFormula.slice(1)
            : trimmedFormula;
          const result =
            cell.value !== null && cell.value !== undefined
              ? cell.value
              : evaluateSheetFormula(trimmedFormula, sheet.cells);
          excelCell.value = { formula: cleanFormula, result };
        }
      } else {
        excelCell.value = cell.value;
      }

      const fmt = cell.format;
      if (fmt) {
        if (
          fmt.bold ||
          fmt.italic ||
          fmt.strike ||
          fmt.underline ||
          fmt.textColor
        ) {
          excelCell.font = {
            ...(fmt.bold ? { bold: true } : {}),
            ...(fmt.italic ? { italic: true } : {}),
            ...(fmt.strike ? { strike: true } : {}),
            ...(fmt.underline ? { underline: true } : {}),
            ...(fmt.textColor
              ? { color: { argb: hexToArgb(fmt.textColor) } }
              : {}),
          };
        }
        if (fmt.fillColor) {
          excelCell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: hexToArgb(fmt.fillColor) },
          };
        }
        if (fmt.align || fmt.vAlign || fmt.wrap) {
          excelCell.alignment = {
            ...(fmt.align ? { horizontal: fmt.align } : {}),
            ...(fmt.vAlign ? { vertical: fmt.vAlign } : {}),
            ...(fmt.wrap ? { wrapText: true } : {}),
          };
        }
        if (fmt.borders) {
          const excelBorder: Partial<ExcelJS.Borders> = {};
          const top = toExcelBorderSide(fmt.borders.top);
          const right = toExcelBorderSide(fmt.borders.right);
          const bottom = toExcelBorderSide(fmt.borders.bottom);
          const left = toExcelBorderSide(fmt.borders.left);
          if (top) excelBorder.top = top;
          if (right) excelBorder.right = right;
          if (bottom) excelBorder.bottom = bottom;
          if (left) excelBorder.left = left;
          if (Object.keys(excelBorder).length > 0) {
            excelCell.border = excelBorder;
          }
        }
        if (fmt.numFmt) {
          excelCell.numFmt = fmt.numFmt.slice(0, MAX_NUM_FMT_LENGTH);
        } else if (fmt.numberFormat === "currency") {
          excelCell.numFmt =
            fmt.currencyCode === "USD" ? "$#,##0.00" : "R$ #,##0.00";
        } else if (fmt.numberFormat === "percent") {
          excelCell.numFmt = "0.0%";
        } else if (fmt.numberFormat === "number") {
          excelCell.numFmt = "#,##0.00";
        } else if (fmt.numberFormat === "date") {
          excelCell.numFmt = "yyyy-mm-dd";
        }
      }
    }

    if (sheet.columnWidths) {
      for (const [colKey, widthPx] of Object.entries(sheet.columnWidths)) {
        let colIdx: number | undefined;
        if (/^\d+$/.test(colKey)) {
          colIdx = Number.parseInt(colKey, 10);
        } else if (/^[A-Za-z]{1,4}$/.test(colKey)) {
          colIdx = columnLettersToIndex(colKey) + 1;
        }
        if (colIdx && colIdx >= 1) {
          ws.getColumn(colIdx).width = Math.max(8, Math.round(widthPx / 7));
        }
      }
    }

    if (sheet.rowHeights) {
      for (const [rowKey, heightPx] of Object.entries(sheet.rowHeights)) {
        const rowIdx = /^\d+$/.test(rowKey)
          ? Number.parseInt(rowKey, 10)
          : undefined;
        if (rowIdx) {
          ws.getRow(rowIdx).height = Math.max(
            9,
            Math.round((heightPx / 1.333) * 10) / 10,
          );
        }
      }
    }

    if (sheet.merges && sheet.merges.length > 0) {
      for (const range of sheet.merges.slice(0, MAX_SHEET_MERGES)) {
        try {
          ws.mergeCells(range);
        } catch {
          // Skip overlapping or malformed merge ranges.
        }
      }
    }

    if ((sheet.frozenRows ?? 0) > 0 || (sheet.frozenCols ?? 0) > 0) {
      ws.views = [
        {
          state: "frozen",
          ySplit: sheet.frozenRows ?? 0,
          xSplit: sheet.frozenCols ?? 0,
        },
      ];
    }
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return injectChartsIntoXlsx(new Uint8Array(arrayBuffer), snapshot.sheets);
}

function parseChartRangeBounds(range: string): {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
} | null {
  const parts = range.replace(/\$/g, "").split(":");
  if (parts.length !== 2) return null;
  try {
    const a = parseA1Cell(parts[0]);
    const b = parseA1Cell(parts[1]);
    return {
      startRow: Math.min(a.row, b.row),
      startCol: Math.min(a.col, b.col),
      endRow: Math.max(a.row, b.row),
      endCol: Math.max(a.col, b.col),
    };
  } catch {
    return null;
  }
}

function buildOoxmlChartXml(
  chart: OfficeSheetChart,
  sheetName: string,
): string {
  const quotedSheet = `'${sheetName.replace(/'/g, "''")}'`;
  const bounds = parseChartRangeBounds(chart.dataRange) ?? {
    startRow: 0,
    startCol: 0,
    endRow: 4,
    endCol: 1,
  };
  const catStart = `$${columnIndexToLetters(bounds.startCol)}$${bounds.startRow + 1}`;
  const catEnd = `$${columnIndexToLetters(bounds.startCol)}$${bounds.endRow + 1}`;
  const catRef = `${quotedSheet}!${catStart}:${catEnd}`;

  const seriesCols: number[] = [];
  if (bounds.endCol > bounds.startCol) {
    for (let c = bounds.startCol + 1; c <= bounds.endCol; c += 1) {
      seriesCols.push(c);
    }
  } else {
    seriesCols.push(bounds.startCol);
  }

  const seriesXml = seriesCols
    .map((col, idx) => {
      const colL = columnIndexToLetters(col);
      const valRef = `${quotedSheet}!$${colL}$${bounds.startRow + 1}:$${colL}$${bounds.endRow + 1}`;
      return `<c:ser><c:idx val="${idx}"/><c:order val="${idx}"/><c:cat><c:strRef><c:f>${escapeXml(catRef)}</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>${escapeXml(valRef)}</c:f></c:numRef></c:val></c:ser>`;
    })
    .join("");

  const plotXml =
    chart.type === "line"
      ? `<c:lineChart><c:grouping val="standard"/>${seriesXml}<c:axId val="1"/><c:axId val="2"/></c:lineChart><c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:crossAx val="1"/></c:valAx>`
      : chart.type === "pie"
        ? `<c:pieChart><c:varyColors val="1"/>${seriesXml}</c:pieChart>`
        : `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${seriesXml}<c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:crossAx val="1"/></c:valAx>`;

  const titleXml = chart.title
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXml(chart.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`
    : "";

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<c:chart>${titleXml}<c:plotArea><c:layout/>${plotXml}</c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart>` +
    "</c:chartSpace>"
  );
}

function injectChartsIntoXlsx(
  xlsxBuffer: Uint8Array,
  sheets: OfficeSheetTab[],
): Uint8Array {
  const hasAnyChart = sheets.some((s) => (s.charts?.length ?? 0) > 0);
  if (!hasAnyChart) return xlsxBuffer;

  const entries = unzipSync(xlsxBuffer);
  const contentTypesRaw = entries["[Content_Types].xml"]
    ? strFromU8(entries["[Content_Types].xml"])
    : "";
  const extraOverrides: string[] = [];
  let chartSeq = 0;

  for (let i = 0; i < sheets.length; i += 1) {
    const sheet = sheets[i];
    const charts = (sheet.charts ?? []).slice(0, MAX_SHEET_CHARTS);
    if (charts.length === 0) continue;

    const sheetIdx = i + 1;
    const sheetPath = `xl/worksheets/sheet${sheetIdx}.xml`;
    if (!entries[sheetPath]) continue;

    const drawingPath = `xl/drawings/drawing${sheetIdx}.xml`;
    const drawingRelsPath = `xl/drawings/_rels/drawing${sheetIdx}.xml.rels`;
    const sheetRelsPath = `xl/worksheets/_rels/sheet${sheetIdx}.xml.rels`;

    const drawingAnchors: string[] = [];
    const drawingRels: string[] = [];

    charts.forEach((chart, idx) => {
      chartSeq += 1;
      const chartPath = `xl/charts/chart${chartSeq}.xml`;
      entries[chartPath] = strToU8(buildOoxmlChartXml(chart, sheet.name));
      extraOverrides.push(
        `<Override PartName="/${chartPath}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`,
      );
      const rId = `rIdChart${idx + 1}`;
      drawingRels.push(
        `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${chartSeq}.xml"/>`,
      );
      const fromRow = idx * 16 + 1;
      const toRow = fromRow + 14;
      drawingAnchors.push(
        `<xdr:twoCellAnchor><xdr:from><xdr:col>5</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${fromRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>12</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${toRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${idx + 2}" name="Chart ${idx + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${rId}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`,
      );
    });

    entries[drawingPath] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
        drawingAnchors.join("") +
        "</xdr:wsDr>",
    );
    entries[drawingRelsPath] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        drawingRels.join("") +
        "</Relationships>",
    );
    extraOverrides.push(
      `<Override PartName="/${drawingPath}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`,
    );

    const drawingRelId = "rIdTurnoDrawing1";
    const existingRels = entries[sheetRelsPath]
      ? strFromU8(entries[sheetRelsPath])
      : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    entries[sheetRelsPath] = strToU8(
      existingRels.replace(
        "</Relationships>",
        `<Relationship Id="${drawingRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${sheetIdx}.xml"/></Relationships>`,
      ),
    );

    const sheetXml = strFromU8(entries[sheetPath]);
    const withDrawing = sheetXml.includes("xmlns:r=")
      ? sheetXml.replace(
          "</worksheet>",
          `<drawing r:id="${drawingRelId}"/></worksheet>`,
        )
      : sheetXml
          .replace(
            "<worksheet ",
            '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ',
          )
          .replace(
            "</worksheet>",
            `<drawing r:id="${drawingRelId}"/></worksheet>`,
          );
    entries[sheetPath] = strToU8(withDrawing);
  }

  if (contentTypesRaw && extraOverrides.length > 0) {
    entries["[Content_Types].xml"] = strToU8(
      contentTypesRaw.replace("</Types>", `${extraOverrides.join("")}</Types>`),
    );
  }

  return zipSync(entries);
}

function parseOoxmlChartXml(
  xml: string,
  fallbackId: string,
): OfficeSheetChart | null {
  let type: OfficeSheetChart["type"] = "bar";
  if (/<c:lineChart\b/i.test(xml)) type = "line";
  else if (/<c:pieChart\b/i.test(xml)) type = "pie";
  else if (/<c:barChart\b/i.test(xml)) type = "bar";
  else return null;

  let title: string | undefined;
  const titleBlock = /<c:title\b[^>]*>([\s\S]*?)<\/c:title>/i.exec(xml)?.[1];
  if (titleBlock) {
    const titleTexts = [...titleBlock.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)]
      .map((m) => unescapeXml(m[1]))
      .join("")
      .trim();
    if (titleTexts) title = titleTexts.slice(0, 120);
  }

  let minRow = Number.POSITIVE_INFINITY;
  let minCol = Number.POSITIVE_INFINITY;
  let maxRow = -1;
  let maxCol = -1;

  for (const m of xml.matchAll(/<c:f>([\s\S]*?)<\/c:f>/g)) {
    const refText = unescapeXml(m[1]);
    const afterBang = refText.includes("!")
      ? (refText.split("!").pop() ?? "")
      : refText;
    const bounds = parseChartRangeBounds(afterBang.trim());
    if (!bounds) continue;
    if (bounds.startRow < minRow) minRow = bounds.startRow;
    if (bounds.startCol < minCol) minCol = bounds.startCol;
    if (bounds.endRow > maxRow) maxRow = bounds.endRow;
    if (bounds.endCol > maxCol) maxCol = bounds.endCol;
  }

  const dataRange =
    maxRow >= minRow && maxCol >= minCol
      ? `${formatA1Cell(minRow, minCol)}:${formatA1Cell(maxRow, maxCol)}`
      : "A1:B5";

  return {
    id: fallbackId,
    type,
    ...(title ? { title } : {}),
    dataRange,
  };
}

function extractChartsFromXlsx(
  buffer: Uint8Array,
  sheetCount: number,
): Map<number, OfficeSheetChart[]> {
  const result = new Map<number, OfficeSheetChart[]>();
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(buffer);
  } catch {
    return result;
  }

  for (let sheetIdx = 1; sheetIdx <= sheetCount; sheetIdx += 1) {
    const sheetRelsPath = `xl/worksheets/_rels/sheet${sheetIdx}.xml.rels`;
    const sheetRelsEntry = entries[sheetRelsPath];
    if (!sheetRelsEntry) continue;
    const sheetRelsXml = strFromU8(sheetRelsEntry);
    const drawingTargets = [
      ...sheetRelsXml.matchAll(
        /<Relationship[^>]*Type="[^"]*\/drawing"[^>]*Target="([^"]+)"/gi,
      ),
    ].map((m) => m[1]);

    const sheetCharts: OfficeSheetChart[] = [];
    for (const rawDrawingTarget of drawingTargets) {
      const drawingName = rawDrawingTarget
        .replace(/^(\.\.\/)+/, "")
        .replace(/^xl\//, "");
      const drawingFile = drawingName.split("/").pop() ?? "";
      const drawingRelsPath = `xl/drawings/_rels/${drawingFile}.rels`;
      const drawingRelsEntry = entries[drawingRelsPath];
      if (!drawingRelsEntry) continue;
      const drawingRelsXml = strFromU8(drawingRelsEntry);
      const chartTargets = [
        ...drawingRelsXml.matchAll(
          /<Relationship[^>]*Type="[^"]*\/chart"[^>]*Target="([^"]+)"/gi,
        ),
      ].map((m) => m[1]);

      for (const rawChartTarget of chartTargets) {
        const chartRelPath = rawChartTarget
          .replace(/^(\.\.\/)+/, "")
          .replace(/^xl\//, "");
        const chartPath = `xl/${chartRelPath}`;
        const chartEntry = entries[chartPath];
        if (!chartEntry) continue;
        const parsed = parseOoxmlChartXml(
          strFromU8(chartEntry),
          `chart-${sheetIdx}-${sheetCharts.length + 1}`,
        );
        if (parsed) sheetCharts.push(parsed);
      }
    }
    if (sheetCharts.length > 0) {
      result.set(sheetIdx, sheetCharts);
    }
  }

  return result;
}

const CSV_FORMULA_TRIGGER = /^(?:[\t\r]|[\s\u00A0]*[=+\-@])/;

/**
 * Defends exported CSV text cells against formula injection (OWASP CSV Injection)
 * by prefixing values starting with tab, CR, or optional whitespace/NBSP followed by
 * `=`, `+`, `-`, or `@` with `'`. Legitimate numeric cells are emitted as numbers.
 */
function escapeCsvFormulaCell(value: string): string {
  if (value.length > 0 && CSV_FORMULA_TRIGGER.test(value)) {
    return `'${value}`;
  }
  return value;
}

function escapeCsvCell(value: string, isNumeric = false): string {
  const safe = isNumeric ? value : escapeCsvFormulaCell(value);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function exportWorkbookToCsv(
  snapshot: OfficeWorkbookSnapshot,
  sheetSelector?: string,
): string {
  let active = snapshot.sheets[0];
  if (sheetSelector) {
    const lower = sheetSelector.trim().toLowerCase();
    const matched =
      snapshot.sheets.find((s) => s.id === sheetSelector) ??
      snapshot.sheets.find((s) => s.name.trim().toLowerCase() === lower);
    if (matched) active = matched;
  } else {
    active =
      snapshot.sheets.find((s) => s.id === snapshot.activeSheetId) ??
      snapshot.sheets[0];
  }
  if (!active) return "";

  let maxRow = 0;
  let maxCol = 0;
  const grid = new Map<string, { text: string; isNumeric: boolean }>();

  for (const [ref, cell] of Object.entries(active.cells)) {
    let parsed: ReturnType<typeof parseA1Cell>;
    try {
      parsed = parseA1Cell(ref);
    } catch {
      continue;
    }
    if (parsed.row > maxRow) maxRow = parsed.row;
    if (parsed.col > maxCol) maxCol = parsed.col;
    let display = "";
    let isNumeric = false;
    if (cell.formula) {
      const computed =
        cell.value !== null && cell.value !== undefined
          ? cell.value
          : evaluateSheetFormula(cell.formula, active.cells);
      if (typeof computed === "number") {
        isNumeric = true;
        display = String(computed);
      } else {
        display =
          computed === null || computed === undefined ? "" : String(computed);
      }
    } else if (typeof cell.value === "number") {
      isNumeric = true;
      display = String(cell.value);
    } else if (cell.value !== null && cell.value !== undefined) {
      display = String(cell.value);
    }
    grid.set(`${parsed.row}:${parsed.col}`, { text: display, isNumeric });
  }

  const lines: string[] = [];
  for (let r = 0; r <= maxRow; r += 1) {
    const cols: string[] = [];
    for (let c = 0; c <= maxCol; c += 1) {
      const entry = grid.get(`${r}:${c}`);
      cols.push(escapeCsvCell(entry?.text ?? "", entry?.isNumeric ?? false));
    }
    lines.push(cols.join(","));
  }
  return lines.join("\r\n");
}

/**
 * Generates a standards-compliant OOXML `.docx` package from the document's sanitized HTML
 * (falling back to `blocks` for legacy snapshots that have no HTML).
 */
export function exportDocumentToDocx(
  snapshot: OfficeDocumentSnapshot,
  options?: { attachments?: Record<string, DocxAttachmentAsset> },
): Uint8Array {
  const rawHtml = snapshot.html?.trim()
    ? snapshot.html
    : docBlocksToHtml(snapshot.blocks);
  const safeHtml = sanitizeOfficeHtml(rawHtml);
  const attachments = resolveDocxAttachments(snapshot, options?.attachments);
  return buildDocxFromSanitizedHtml(safeHtml, {
    ...(attachments ? { attachments } : {}),
    ...(snapshot.headerText ? { headerText: snapshot.headerText } : {}),
    ...(snapshot.footerText ? { footerText: snapshot.footerText } : {}),
    ...(snapshot.showPageNumber ? { showPageNumber: true } : {}),
  });
}

export function createMinimalPptxBuffer(
  slides: Array<{ title: string; bullets: string[] }>,
): Uint8Array {
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    ),
  };
  slides.forEach((slide, idx) => {
    const parts = [slide.title, ...slide.bullets]
      .map((t) => `<a:p><a:r><a:t>${escapeXml(t)}</a:t></a:r></a:p>`)
      .join("");
    files[`ppt/slides/slide${idx + 1}.xml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody>${parts}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    );
  });
  return zipSync(files);
}

export function previewColumnHeader(colIndex: number): string {
  return columnIndexToLetters(colIndex);
}
