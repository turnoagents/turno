import {
  DOC_MIME,
  DOCX_MIME,
  PPT_MIME,
  PPTX_MIME,
  XLS_MIME,
  XLSX_MIME,
} from "@openbot/shared/attachments";
import * as CFB from "cfb";
import { unzipSync } from "fflate";
import WordExtractor from "word-extractor";
import { extractDocument } from "../knowledge/extract";
import { KnowledgeError } from "../knowledge/types";

/**
 * Turning a document into text the model can read, without ever executing it.
 *
 * WHY A SEPARATE MODULE FROM `knowledge/extract.ts`. That file answers a different question: it
 * chunks a document into citable parts for a knowledge base, with a 2,000,000-character budget and
 * locators. Here the question is whether one attachment's text can be put in a chat turn, and the
 * answer is a single string — the existing extractors are reused for docx and xlsx so the two
 * paths do not grow different ideas of what a paragraph is.
 *
 * WHAT IS NEW HERE, AND WHY. PPTX has no extractor in the knowledge path; it is a zip of slide XML
 * and the text is the `<a:t>` runs. The three legacy formats (`.doc`, `.xls`, `.ppt`) are OLE
 * compound files, and each family stores its text differently. Word documents go through
 * `word-extractor` (MIT, pinned); Excel workbooks and PowerPoint decks are read from their OLE
 * streams here, because the pinned ExcelJS reads `.xlsx` only and there is no maintained,
 * permissively licensed `.ppt` reader. None of this opens a macro, a formula, an external link or
 * an embedded object: the bytes are read as data from beginning to end.
 *
 * PASSWORD-PROTECTED FILES DO NOT ARRIVE HERE. `sniffMimeType` marks an encrypted Office container
 * `ENCRYPTED_OFFICE_MIME` and the upload route refuses it; a PDF is checked by
 * `isPasswordProtectedPdf`. If a file somehow reaches this module anyway, the parser's failure is
 * translated into a sentence that says so rather than into mojibake.
 */

/** The most text one attachment may produce before `MAX_EXTRACTED_CHARACTERS` cuts it anyway. */
const MAX_EXTRACTED_SOURCE_CHARS = 2_000_000;
/**
 * The zip budget for a document that is about to be inflated. A 10 MB docx can expand to gigabytes
 * of XML, and mammoth, ExcelJS and the pptx reader all walk that XML in this process.
 */
const MAX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 5_000;
const MAX_ZIP_ENTRY_BYTES = 50 * 1024 * 1024;
/** Rows and columns kept from a legacy spreadsheet, matching the xlsx extractor's order of size. */
const MAX_LEGACY_ROWS = 50_000;
const MAX_LEGACY_COLUMNS = 200;
/** Slides read from one pptx, so a deck with thousands of slides cannot fill memory. */
const MAX_SLIDES = 500;

export type AttachmentTextFailure = "password" | "empty" | "unreadable";

export class AttachmentTextError extends Error {
  constructor(
    readonly failure: AttachmentTextFailure,
    message: string,
  ) {
    super(message);
    this.name = "AttachmentTextError";
  }
}

function passwordError(): AttachmentTextError {
  return new AttachmentTextError(
    "password",
    "This file is protected by a password. Remove the password and attach it again.",
  );
}

function emptyError(): AttachmentTextError {
  return new AttachmentTextError(
    "empty",
    "No text could be read from this file. If it is a scan, attach a text or PDF version.",
  );
}

function unreadableError(): AttachmentTextError {
  return new AttachmentTextError(
    "unreadable",
    "This file's text could not be read. It may be damaged or in an unsupported variant.",
  );
}

function translate(error: unknown): AttachmentTextError {
  if (error instanceof AttachmentTextError) return error;
  if (error instanceof KnowledgeError) {
    if (/password|encrypt/i.test(error.message)) return passwordError();
    if (error.code === "document_no_text") return emptyError();
    return new AttachmentTextError("unreadable", error.message);
  }
  if (error instanceof Error && /password|encrypt/i.test(error.message))
    return passwordError();
  return unreadableError();
}

/**
 * Refuses a zip that would expand past the budget before a parser ever sees it.
 *
 * `filter` returning false means fflate reads the central directory and does not inflate an entry,
 * so this is a cheap gate for the expensive work that follows. It is the same shape and the same
 * limits as `knowledge/sniff.ts`, kept separate because that module reports `KnowledgeError`s and
 * this one reports attachment failures.
 */
function assertZipBudget(bytes: Buffer): void {
  let entries = 0;
  let total = 0;
  try {
    unzipSync(bytes, {
      filter: (file) => {
        entries += 1;
        total += file.originalSize;
        if (
          entries > MAX_ZIP_ENTRIES ||
          file.originalSize > MAX_ZIP_ENTRY_BYTES ||
          total > MAX_UNCOMPRESSED_BYTES
        )
          throw unreadableError();
        return false;
      },
    });
  } catch (error) {
    if (error instanceof AttachmentTextError) throw error;
    throw unreadableError();
  }
}

/**
 * Every document format the conversation accepts, as text. PDFs are absent on purpose: the main
 * path sends the file itself, and the plan path asks for {@link extractPdfText} explicitly when the
 * harness cannot take a file.
 */
export async function extractAttachmentText(
  bytes: Buffer,
  mimeType: string,
): Promise<string> {
  try {
    let text: string;
    switch (mimeType) {
      case DOCX_MIME:
      case XLSX_MIME: {
        assertZipBudget(bytes);
        const document = await extractDocument({
          bytes: new Uint8Array(bytes),
          kind: mimeType === DOCX_MIME ? "docx" : "xlsx",
          text: null,
        });
        text = document.parts.map((part) => part.text).join("\n\n");
        break;
      }
      case PPTX_MIME:
        assertZipBudget(bytes);
        text = extractPptx(bytes);
        break;
      case DOC_MIME:
        text = await extractDoc(bytes);
        break;
      case XLS_MIME:
        text = extractXls(bytes);
        break;
      case PPT_MIME:
        text = extractPpt(bytes);
        break;
      default:
        throw unreadableError();
    }
    const trimmed = text.trim();
    if (trimmed === "") throw emptyError();
    return trimmed.slice(0, MAX_EXTRACTED_SOURCE_CHARS);
  } catch (error) {
    throw translate(error);
  }
}

/** PDF text, used only where a provider path cannot take the file itself (the plan harnesses). */
export async function extractPdfText(bytes: Buffer): Promise<string> {
  try {
    const document = await extractDocument({
      bytes: new Uint8Array(bytes),
      kind: "pdf",
      text: null,
    });
    const text = document.parts
      .map((part) => part.text)
      .join("\n\n")
      .trim();
    if (text === "") throw emptyError();
    return text.slice(0, MAX_EXTRACTED_SOURCE_CHARS);
  } catch (error) {
    throw translate(error);
  }
}

/** The stream of an OLE container, by any of the names a format gives it. */
function oleStream(bytes: Buffer, names: readonly string[]): Buffer | null {
  try {
    const container = CFB.read(bytes, { type: "buffer" });
    for (const name of names) {
      const entry = CFB.find(container, name);
      if (entry?.content && entry.content.length > 0)
        return Buffer.from(entry.content);
    }
    return null;
  } catch {
    return null;
  }
}

async function extractDoc(bytes: Buffer): Promise<string> {
  const document = await new WordExtractor().extract(bytes);
  return [
    document.getBody(),
    document.getHeaders(),
    document.getFooters(),
    document.getFootnotes(),
    document.getEndnotes(),
  ]
    .filter((part) => part && part.trim() !== "")
    .join("\n\n");
}

// ---------------------------------------------------------------------------------------------
// PPTX: a zip of DrawingML. Paragraphs and runs, and nothing else.
// ---------------------------------------------------------------------------------------------

const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeXml(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
    (whole, entity: string) => {
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        const code = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
      }
      if (entity.startsWith("#")) {
        const code = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
      }
      return XML_ENTITIES[entity.toLowerCase()] ?? whole;
    },
  );
}

/** The text of one DrawingML part, paragraph by paragraph. */
function drawingText(xml: string): string {
  const paragraphs = xml.match(/<a:p(?:\s[^>]*)?>[\s\S]*?<\/a:p>/g) ?? [];
  return paragraphs
    .map((paragraph) =>
      (paragraph.match(/<a:t(?:\s[^>]*)?>[\s\S]*?<\/a:t>/g) ?? [])
        .map((run) =>
          decodeXml(run.replace(/^<a:t(?:\s[^>]*)?>|<\/a:t>$/g, "")),
        )
        .join(""),
    )
    .filter((line) => line.trim() !== "")
    .join("\n");
}

function slideNumber(name: string): number {
  const match = /slide(\d+)\.xml$/.exec(name);
  return match ? Number.parseInt(match[1], 10) : Number.MAX_SAFE_INTEGER;
}

function extractPptx(bytes: Buffer): string {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) =>
        file.name.startsWith("ppt/slides/") && file.name.endsWith(".xml"),
    });
  } catch {
    throw unreadableError();
  }
  const names = Object.keys(files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => slideNumber(a) - slideNumber(b))
    .slice(0, MAX_SLIDES);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const slides = names
    .map((name, index) => {
      const text = drawingText(decoder.decode(files[name]));
      return text.trim() === "" ? "" : `## Slide ${index + 1}\n${text}`;
    })
    .filter(Boolean);
  if (slides.length === 0) throw emptyError();
  return slides.join("\n\n");
}

// ---------------------------------------------------------------------------------------------
// XLS: BIFF8 (Excel 97-2003) in an OLE workbook stream. BIFF5 is read as far as it shares records.
// ---------------------------------------------------------------------------------------------

type BiffRecord = { id: number; data: Buffer };

const BIFF_BOF = 0x0809;
const BIFF_EOF = 0x000a;
const BIFF_BOUNDSHEET = 0x0085;
const BIFF_SST = 0x00fc;
const BIFF_CONTINUE = 0x003c;
const BIFF_LABELSST = 0x00fd;
const BIFF_LABEL = 0x0204;
const BIFF_NUMBER = 0x0203;
const BIFF_RK = 0x027e;
const BIFF_MULRK = 0x00bd;
const BIFF_FORMULA = 0x0006;
const BIFF_BOOLERR = 0x0205;

function biffRecords(stream: Buffer): BiffRecord[] {
  const records: BiffRecord[] = [];
  let offset = 0;
  while (offset + 4 <= stream.length && records.length < 200_000) {
    const id = stream.readUInt16LE(offset);
    const length = stream.readUInt16LE(offset + 2);
    if (offset + 4 + length > stream.length) break;
    records.push({
      id,
      data: stream.subarray(offset + 4, offset + 4 + length),
    });
    offset += 4 + length;
  }
  return records;
}

/**
 * A reader over the SST record and its CONTINUE records.
 *
 * BIFF8 splits a long shared-string table across records. When a string's CHARACTERS cross a
 * record boundary, the next record begins with a one-byte option field that says whether the
 * remainder is compressed or UTF-16. The headers themselves do not carry that byte. This reader
 * keeps the segment boundaries so it can read the flag exactly when the format wrote one, which
 * concatenating the payloads would lose.
 */
class SegmentReader {
  private segment = 0;
  private offset = 0;

  constructor(private readonly segments: readonly Buffer[]) {}

  private seek(): boolean {
    while (
      this.segment < this.segments.length &&
      this.offset >= this.segments[this.segment].length
    ) {
      this.segment += 1;
      this.offset = 0;
    }
    return this.segment < this.segments.length;
  }

  atEnd(): boolean {
    return !this.seek();
  }

  u8(): number {
    if (!this.seek()) throw new Error("short SST");
    return this.segments[this.segment][this.offset++];
  }

  u16(): number {
    return this.u8() | (this.u8() << 8);
  }

  u32(): number {
    return (this.u16() | (this.u16() << 16)) >>> 0;
  }

  skip(length: number): void {
    let remaining = length;
    while (remaining > 0) {
      if (!this.seek()) throw new Error("short SST");
      const available = this.segments[this.segment].length - this.offset;
      const take = Math.min(remaining, available);
      this.offset += take;
      remaining -= take;
    }
  }

  chars(count: number, wide: boolean): string {
    let remaining = count;
    let characters = "";
    while (remaining > 0) {
      if (!this.seek()) break;
      const segment = this.segments[this.segment];
      const available = segment.length - this.offset;
      if (available <= 0) continue;
      if (wide) {
        const take = Math.min(remaining, Math.floor(available / 2));
        characters += segment.toString(
          "utf16le",
          this.offset,
          this.offset + take * 2,
        );
        this.offset += take * 2;
        remaining -= take;
      } else {
        const take = Math.min(remaining, available);
        characters += segment.toString(
          "latin1",
          this.offset,
          this.offset + take,
        );
        this.offset += take;
        remaining -= take;
      }
      if (remaining > 0) {
        this.segment += 1;
        this.offset = 0;
        if (!this.seek()) break;
        const flags = this.u8();
        wide = (flags & 0x01) !== 0;
      }
    }
    return characters;
  }
}

function sharedStrings(records: readonly BiffRecord[]): string[] {
  const segments: Buffer[] = [];
  let collecting = false;
  for (const record of records) {
    if (record.id === BIFF_SST) {
      collecting = true;
      segments.push(record.data);
      continue;
    }
    if (collecting && record.id === BIFF_CONTINUE) {
      segments.push(record.data);
      continue;
    }
    if (collecting) break;
  }
  if (segments.length === 0) return [];

  const reader = new SegmentReader(segments);
  reader.u32();
  const unique = reader.u32();
  const strings: string[] = [];
  for (let index = 0; index < unique && !reader.atEnd(); index += 1) {
    const cch = reader.u16();
    const flags = reader.u8();
    const wide = (flags & 0x01) !== 0;
    const rich = (flags & 0x08) !== 0;
    const farEast = (flags & 0x04) !== 0;
    const runs = rich ? reader.u16() : 0;
    const extension = farEast ? reader.u32() : 0;
    strings.push(reader.chars(cch, wide));
    if (runs > 0) reader.skip(runs * 4);
    if (extension > 0) reader.skip(extension);
    if (strings.length > 500_000) break;
  }
  return strings;
}

function rkNumber(rk: number): number {
  let value: number;
  if (rk & 0x02) {
    value = rk >> 2;
  } else {
    const buffer = Buffer.alloc(8);
    buffer.writeUInt32LE((rk & 0xfffffffc) >>> 0, 4);
    value = buffer.readDoubleLE(0);
  }
  return rk & 0x01 ? value / 100 : value;
}

function labelText(data: Buffer, biff8: boolean): string {
  if (data.length < 8) return "";
  const cch = data.readUInt16LE(6);
  if (!biff8) return data.toString("latin1", 8, 8 + cch);
  if (data.length < 9) return "";
  const flags = data.readUInt8(8);
  return (flags & 0x01) !== 0
    ? data.toString("utf16le", 9, 9 + cch * 2)
    : data.toString("latin1", 9, 9 + cch);
}

function sheetName(data: Buffer, biff8: boolean): string {
  if (data.length < 7) return "";
  const cch = data.readUInt8(6);
  if (!biff8) return data.toString("latin1", 7, 7 + cch);
  if (data.length < 8) return "";
  const flags = data.readUInt8(7);
  return (flags & 0x01) !== 0
    ? data.toString("utf16le", 8, 8 + cch * 2)
    : data.toString("latin1", 8, 8 + cch);
}

function extractXls(bytes: Buffer): string {
  const stream = oleStream(bytes, ["Workbook", "Book"]);
  if (!stream) throw unreadableError();
  const records = biffRecords(stream);
  const biff8 = records.some((record) => record.id === BIFF_SST);
  const strings = sharedStrings(records);
  const names = records
    .filter((record) => record.id === BIFF_BOUNDSHEET)
    .map((record) => sheetName(record.data, biff8));

  type Rows = Map<number, Map<number, string>>;
  const sheets: Array<{ name: string; rows: Rows }> = [];
  let current: { name: string; rows: Rows } | null = null;
  let sheetIndex = 0;

  const put = (row: number, column: number, value: string) => {
    if (!current) return;
    if (
      row < 0 ||
      row >= MAX_LEGACY_ROWS ||
      column < 0 ||
      column >= MAX_LEGACY_COLUMNS
    )
      return;
    let line = current.rows.get(row);
    if (!line) {
      line = new Map();
      current.rows.set(row, line);
    }
    line.set(column, value);
  };

  for (const record of records) {
    const { id, data } = record;
    if (id === BIFF_BOF) {
      const type = data.length >= 4 ? data.readUInt16LE(2) : 0;
      if (type === 0x0010) {
        current = {
          name: names[sheetIndex] ?? `Sheet ${sheetIndex + 1}`,
          rows: new Map(),
        };
        sheets.push(current);
        sheetIndex += 1;
      }
      continue;
    }
    if (id === BIFF_EOF) {
      current = null;
      continue;
    }
    if (!current || data.length < 6) continue;
    const row = data.readUInt16LE(0);
    const column = data.readUInt16LE(2);
    switch (id) {
      case BIFF_LABELSST: {
        if (data.length < 10) break;
        const index = data.readUInt32LE(6);
        put(row, column, strings[index] ?? "");
        break;
      }
      case BIFF_LABEL:
        put(row, column, labelText(data, biff8));
        break;
      case BIFF_NUMBER:
        if (data.length >= 14) put(row, column, String(data.readDoubleLE(6)));
        break;
      case BIFF_RK:
        if (data.length >= 10)
          put(row, column, String(rkNumber(data.readInt32LE(6))));
        break;
      case BIFF_MULRK: {
        const count = Math.max(0, Math.floor((data.length - 6) / 6));
        for (let index = 0; index < count; index += 1) {
          const rk = data.readInt32LE(4 + index * 6 + 2);
          put(row, column + index, String(rkNumber(rk)));
        }
        break;
      }
      case BIFF_FORMULA:
        if (data.length >= 14) {
          const result = data.readDoubleLE(6);
          if (Number.isFinite(result)) put(row, column, String(result));
        }
        break;
      case BIFF_BOOLERR:
        if (data.length >= 8 && data.readUInt8(7) === 0)
          put(row, column, data.readUInt8(6) ? "TRUE" : "FALSE");
        break;
    }
  }

  const lines: string[] = [];
  let size = 0;
  for (const sheet of sheets) {
    if (sheet.rows.size === 0) continue;
    lines.push(`## ${sheet.name}`);
    size += sheet.name.length + 4;
    const rows = [...sheet.rows.keys()].sort((a, b) => a - b);
    for (const row of rows) {
      const cells = sheet.rows.get(row);
      if (!cells) continue;
      const last = Math.max(...cells.keys());
      const values: string[] = [];
      for (let column = 0; column <= last; column += 1)
        values.push(cells.get(column) ?? "");
      if (values.every((value) => value === "")) continue;
      const line = `${row + 1} | ${values.join(" | ")}`;
      lines.push(line);
      size += line.length + 1;
      if (size > MAX_EXTRACTED_SOURCE_CHARS) break;
    }
    if (size > MAX_EXTRACTED_SOURCE_CHARS) break;
  }
  if (lines.length === 0) throw emptyError();
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// PPT: text atoms in the PowerPoint Document stream.
// ---------------------------------------------------------------------------------------------

const PPT_TEXT_CHARS = 0x0fa0;
const PPT_TEXT_BYTES = 0x0fa8;

function extractPpt(bytes: Buffer): string {
  const stream = oleStream(bytes, ["PowerPoint Document"]);
  if (!stream) throw unreadableError();
  const parts: string[] = [];
  let total = 0;
  /*
   * A linear scan, not a recursive record walk. The PowerPoint binary format nests containers and
   * pads records to four bytes; a walker that guesses one padding rule wrong stops at the first
   * slide and reports a deck as empty. The two text atoms have a fixed two-byte type and a
   * four-byte length, and scanning for that pair finds them wherever they sit in the stream. A
   * false positive is possible only if those exact bytes occur in text data with a plausible
   * length, which reads as a little more text rather than as a failure.
   */
  for (let offset = 0; offset + 8 <= stream.length; offset += 2) {
    const type = stream.readUInt16LE(offset + 2);
    if (type !== PPT_TEXT_CHARS && type !== PPT_TEXT_BYTES) continue;
    const length = stream.readUInt32LE(offset + 4);
    if (length === 0 || offset + 8 + length > stream.length) continue;
    const body = offset + 8;
    const text =
      type === PPT_TEXT_CHARS
        ? stream.toString("utf16le", body, body + (length & ~1))
        : stream.toString("latin1", body, body + length);
    if (text.trim() !== "") {
      parts.push(text.replace(/\0+$/g, ""));
      total += text.length;
      if (total > MAX_EXTRACTED_SOURCE_CHARS) break;
    }
    offset = body + length - 2;
  }
  if (parts.length === 0) throw emptyError();
  return parts.join("\n");
}
