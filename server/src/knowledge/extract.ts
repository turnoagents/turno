import { createRequire } from "node:module";
import { parse } from "csv-parse/sync";
import type { Row as ExcelRow } from "exceljs";
import mammoth from "mammoth";
import { extractText } from "unpdf";
import {
  MAX_EXTRACTED_CHARS,
  MAX_PDF_PAGES,
  MAX_SPREADSHEET_COLUMNS,
  MAX_SPREADSHEET_ROWS,
} from "./config";
import type { SniffedKind } from "./sniff";
import { KnowledgeError } from "./types";

/**
 * ExcelJS is ~28 MiB and only an XLSX upload needs it. Loading it on the first spreadsheet keeps
 * it out of startup; the first upload pays ~100–250 ms.
 */
const exceljsRequire = createRequire(import.meta.url);
let exceljsSdk: typeof import("exceljs") | undefined;
function exceljs(): typeof import("exceljs") {
  if (!exceljsSdk) exceljsSdk = exceljsRequire("exceljs");
  return exceljsSdk as typeof import("exceljs");
}

export type ExtractedPart = {
  text: string;
  locator: Record<string, unknown>;
};

export type ExtractedDocument = {
  parts: ExtractedPart[];
  pageCount: number | null;
  mimeType: string;
};

const MIME_BY_KIND: Readonly<Record<SniffedKind, string>> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  text: "text/plain",
  csv: "text/csv",
};

function tooLarge(): never {
  throw new KnowledgeError(
    "document_too_large",
    413,
    "The extracted text is larger than this version accepts.",
  );
}

function noText(): never {
  throw new KnowledgeError(
    "document_no_text",
    422,
    "No text could be extracted. A scanned PDF is not supported in this version.",
  );
}

function pushPart(
  parts: ExtractedPart[],
  text: string,
  locator: Record<string, unknown>,
  total: { chars: number },
) {
  const trimmed = text.trim();
  if (!trimmed) return;
  total.chars += trimmed.length;
  if (total.chars > MAX_EXTRACTED_CHARS) tooLarge();
  parts.push({ text: trimmed, locator });
}

async function extractPdf(bytes: Uint8Array): Promise<ExtractedDocument> {
  const result = await extractText(bytes, { mergePages: false });
  if (result.totalPages > MAX_PDF_PAGES) {
    throw new KnowledgeError(
      "document_too_many_pages",
      413,
      `This version accepts up to ${MAX_PDF_PAGES} PDF pages.`,
    );
  }
  const pages = Array.isArray(result.text) ? result.text : [result.text];
  const parts: ExtractedPart[] = [];
  const total = { chars: 0 };
  pages.forEach((page, index) => {
    pushPart(parts, page, { page: index + 1 }, total);
  });
  if (parts.length === 0) noText();
  return {
    parts,
    pageCount: result.totalPages,
    mimeType: MIME_BY_KIND.pdf,
  };
}

async function extractDocx(bytes: Uint8Array): Promise<ExtractedDocument> {
  const result = await mammoth.extractRawText({
    buffer: Buffer.from(bytes) as unknown as Buffer,
  });
  const paragraphs = result.value
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  if (paragraphs.length === 0) noText();
  const parts: ExtractedPart[] = [];
  const total = { chars: 0 };
  const group = 20;
  for (let start = 0; start < paragraphs.length; start += group) {
    const slice = paragraphs.slice(start, start + group);
    pushPart(
      parts,
      slice.join("\n\n"),
      { paragraphs: [start + 1, start + slice.length] },
      total,
    );
  }
  return {
    parts,
    pageCount: null,
    mimeType: MIME_BY_KIND.docx,
  };
}

function cellText(row: ExcelRow, column: number): string {
  const cell = row.getCell(column);
  return String(cell.text ?? "").trim();
}

async function extractXlsx(bytes: Uint8Array): Promise<ExtractedDocument> {
  const ExcelJS = exceljs();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(
    Buffer.from(bytes) as unknown as Parameters<typeof workbook.xlsx.load>[0],
  );
  const parts: ExtractedPart[] = [];
  const total = { chars: 0 };
  let rowsSeen = 0;

  for (const worksheet of workbook.worksheets) {
    if ((worksheet.rowCount ?? 0) === 0) continue;
    if ((worksheet.columnCount ?? 0) > MAX_SPREADSHEET_COLUMNS) {
      throw new KnowledgeError(
        "document_too_many_columns",
        413,
        `This version accepts up to ${MAX_SPREADSHEET_COLUMNS} columns.`,
      );
    }
    const group: string[] = [];
    let groupStart = 1;
    for (let rowNumber = 1; rowNumber <= worksheet.rowCount; rowNumber += 1) {
      const row = worksheet.getRow(rowNumber);
      const values: string[] = [];
      const columns = Math.min(row.cellCount, MAX_SPREADSHEET_COLUMNS);
      for (let column = 1; column <= columns; column += 1) {
        values.push(cellText(row, column));
      }
      if (values.every((value) => value === "")) continue;
      rowsSeen += 1;
      if (rowsSeen > MAX_SPREADSHEET_ROWS) {
        throw new KnowledgeError(
          "document_too_many_rows",
          413,
          `This version accepts up to ${MAX_SPREADSHEET_ROWS} spreadsheet rows.`,
        );
      }
      group.push(values.join(" | "));
      if (group.length === 50) {
        pushPart(
          parts,
          group.join("\n"),
          { sheet: worksheet.name, rows: [groupStart, rowNumber] },
          total,
        );
        group.length = 0;
        groupStart = rowNumber + 1;
      }
    }
    if (group.length > 0) {
      pushPart(
        parts,
        group.join("\n"),
        {
          sheet: worksheet.name,
          rows: [groupStart, groupStart + group.length - 1],
        },
        total,
      );
    }
  }

  if (parts.length === 0) noText();
  return {
    parts,
    pageCount: null,
    mimeType: MIME_BY_KIND.xlsx,
  };
}

function extractCsv(text: string): ExtractedDocument {
  let rows: unknown[][];
  /*
   * A Brazilian spreadsheet exported by Google or Excel often uses semicolons. Reading the
   * delimiter off the first line keeps the columns rather than turning every row into one cell.
   */
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const delimiter =
    (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0)
      ? ";"
      : ",";
  try {
    rows = parse(text, {
      columns: false,
      skip_empty_lines: true,
      relax_column_count: true,
      bom: true,
      delimiter,
    }) as unknown[][];
  } catch {
    throw new KnowledgeError(
      "document_invalid_csv",
      415,
      "The CSV could not be read.",
    );
  }
  if (rows.length > MAX_SPREADSHEET_ROWS) {
    throw new KnowledgeError(
      "document_too_many_rows",
      413,
      `This version accepts up to ${MAX_SPREADSHEET_ROWS} CSV rows.`,
    );
  }
  const parts: ExtractedPart[] = [];
  const total = { chars: 0 };
  const group: string[] = [];
  let groupStart = 1;
  rows.forEach((row, index) => {
    const line = row.map((value) => String(value ?? "").trim()).join(" | ");
    if (!line.trim()) return;
    group.push(line);
    if (group.length === 50) {
      pushPart(
        parts,
        group.join("\n"),
        { rows: [groupStart, index + 1] },
        total,
      );
      group.length = 0;
      groupStart = index + 2;
    }
  });
  if (group.length > 0) {
    pushPart(
      parts,
      group.join("\n"),
      { rows: [groupStart, groupStart + group.length - 1] },
      total,
    );
  }
  if (parts.length === 0) noText();
  return {
    parts,
    pageCount: null,
    mimeType: MIME_BY_KIND.csv,
  };
}

function extractPlainText(text: string): ExtractedDocument {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const parts: ExtractedPart[] = [];
  const total = { chars: 0 };
  const group = 200;
  for (let start = 0; start < lines.length; start += group) {
    const slice = lines.slice(start, start + group);
    pushPart(
      parts,
      slice.join("\n"),
      { lines: [start + 1, start + slice.length] },
      total,
    );
  }
  if (parts.length === 0) noText();
  return {
    parts,
    pageCount: null,
    mimeType: MIME_BY_KIND.text,
  };
}

export async function extractDocument(input: {
  bytes: Uint8Array;
  kind: SniffedKind;
  text: string | null;
}): Promise<ExtractedDocument> {
  const decoded =
    input.text ??
    new TextDecoder("utf-8", { fatal: false }).decode(input.bytes);
  switch (input.kind) {
    case "pdf":
      return extractPdf(input.bytes);
    case "docx":
      return extractDocx(input.bytes);
    case "xlsx":
      return extractXlsx(input.bytes);
    case "csv":
      return extractCsv(decoded);
    case "text":
      return extractPlainText(decoded);
  }
}
