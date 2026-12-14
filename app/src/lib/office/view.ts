import {
  evaluateSheetFormula,
  formatOfficeCellDisplay,
  MAX_OFFICE_PREVIEW_ROWS,
  type OfficeCell,
  type OfficeCellFormat,
  type OfficeCommentRecord,
  type OfficeDocBlock,
  type OfficeDocumentRecord,
  type OfficeFileKind,
  type OfficePresenceEntry,
  type OfficeShareRecord,
  type OfficeSheetChart,
  type OfficeSheetLockRecord,
  type OfficeSheetTab,
  type OfficeSlide,
  type OfficeVersionRecord,
  parseA1Cell,
  type OfficeContentSnapshot as ServerContentSnapshot,
} from "@openbot/shared/office";

export type OfficeKind = OfficeFileKind;
export type OfficePermission = "owner" | "edit" | "comment" | "view";

export interface OfficeDiffEntry {
  sheetName?: string;
  location: string;
  before?: string;
  after?: string;
}

export interface OfficeSheet {
  id?: string;
  name: string;
  rows: string[][];
  totalRows?: number;
  cellFormats?: Record<string, OfficeCellFormat>;
  columnWidths?: Record<string, number>;
  rowHeights?: Record<string, number>;
  merges?: string[];
  frozenRows?: number;
  frozenCols?: number;
  charts?: OfficeSheetChart[];
}

export interface OfficeSpreadsheetSnapshot {
  kind: "xlsx" | "csv";
  sheets: OfficeSheet[];
  activeSheetId?: string;
  truncated?: boolean;
}

export interface OfficeDocumentSnapshot {
  kind: "docx";
  title?: string;
  html: string;
  plainText?: string;
  blocks?: OfficeDocBlock[];
  wordCount?: number;
  headerText?: string;
  footerText?: string;
  showPageNumber?: boolean;
}

export interface OfficePresentationSnapshot {
  kind: "pptx";
  slides: OfficeSlide[];
}

export type OfficeContentSnapshot =
  | OfficeSpreadsheetSnapshot
  | OfficeDocumentSnapshot
  | OfficePresentationSnapshot;

export interface OfficeDocumentDetail {
  id: string;
  fileId: string;
  ownerId: string;
  title: string;
  fileName: string;
  kind: OfficeKind;
  mimeType: string;
  sizeBytes: number;
  readOnly: boolean;
  currentVersion: number;
  snapshot: OfficeContentSnapshot;
  createdAt: string;
  updatedAt: string;
}

export interface OfficeDocumentSummary {
  id: string;
  fileId: string;
  title: string;
  fileName: string;
  kind: OfficeKind;
  currentVersion: number;
  updatedAt: string;
}

export interface OfficeVersionEntry {
  id: string;
  versionNumber: number;
  actorId: string;
  actorName: string;
  actorKind: string;
  summary: string;
  diffs: OfficeDiffEntry[];
  createdAt: string;
}

export interface OfficeComment {
  id: string;
  parentId?: string | null;
  authorName: string;
  body: string;
  resolved: boolean;
  createdAt: string;
}

export interface OfficeSheetLock {
  sheetId: string;
  sheetName: string;
  holderUserId: string;
  holderName: string;
  expiresAt: string;
}

export interface OfficeCollabPresence {
  actorId: string;
  name: string;
  actorKind: string;
  color: string;
  sheetId?: string;
  cellRef?: string;
  blockId?: string;
}

export interface OfficeShareEntry {
  id: string;
  scopeType: string;
  scopeId: string;
  scopeLabel: string;
  role: string;
}

function sheetToRows(sheet: OfficeSheetTab): string[][] {
  const maxRowFromCells = Object.keys(sheet.cells).reduce((max, ref) => {
    try {
      return Math.max(max, parseA1Cell(ref).row);
    } catch {
      return max;
    }
  }, 0);
  const rowCount = Math.min(
    Math.max(sheet.rowCount, maxRowFromCells + 1, 12),
    MAX_OFFICE_PREVIEW_ROWS,
  );
  const colCount = Math.max(sheet.colCount, 6);
  const rows = Array.from({ length: rowCount }, () =>
    Array.from({ length: colCount }, () => ""),
  );
  for (const [ref, cell] of Object.entries(sheet.cells)) {
    let parsed: { row: number; col: number };
    try {
      parsed = parseA1Cell(ref);
    } catch {
      continue;
    }
    if (parsed.row >= rowCount || parsed.col >= colCount) continue;
    const row = rows[parsed.row];
    if (!row) continue;
    row[parsed.col] =
      cell.formula ?? (cell.value === null ? "" : String(cell.value));
  }
  return rows;
}

export function toViewSnapshot(
  snapshot: ServerContentSnapshot,
): OfficeContentSnapshot {
  if (snapshot.kind === "xlsx" || snapshot.kind === "csv") {
    return {
      kind: snapshot.kind,
      activeSheetId: snapshot.activeSheetId,
      truncated: snapshot.truncated,
      sheets: snapshot.sheets.map((sheet) => {
        const cellFormats: Record<string, OfficeCellFormat> = {};
        for (const [ref, cell] of Object.entries(sheet.cells)) {
          if (cell.format && Object.keys(cell.format).length > 0) {
            cellFormats[ref] = cell.format;
          }
        }
        return {
          id: sheet.id,
          name: sheet.name,
          rows: sheetToRows(sheet),
          totalRows: sheet.rowCount,
          ...(Object.keys(cellFormats).length > 0 ? { cellFormats } : {}),
          ...(sheet.columnWidths ? { columnWidths: sheet.columnWidths } : {}),
          ...(sheet.rowHeights ? { rowHeights: sheet.rowHeights } : {}),
          ...(sheet.merges && sheet.merges.length > 0
            ? { merges: sheet.merges }
            : {}),
          ...(sheet.frozenRows !== undefined
            ? { frozenRows: sheet.frozenRows }
            : {}),
          ...(sheet.frozenCols !== undefined
            ? { frozenCols: sheet.frozenCols }
            : {}),
          ...(sheet.charts && sheet.charts.length > 0
            ? { charts: sheet.charts }
            : {}),
        };
      }),
    };
  }
  if (snapshot.kind === "docx") {
    return {
      kind: "docx",
      title: snapshot.title,
      html: snapshot.html,
      plainText: snapshot.blocks.map((block) => block.text).join("\n\n"),
      blocks: snapshot.blocks,
      wordCount: snapshot.wordCount,
      ...(snapshot.headerText ? { headerText: snapshot.headerText } : {}),
      ...(snapshot.footerText ? { footerText: snapshot.footerText } : {}),
      ...(snapshot.showPageNumber ? { showPageNumber: true } : {}),
    };
  }
  return {
    kind: "pptx",
    slides: (snapshot as { slides: OfficeSlide[] }).slides,
  };
}

export function toViewDocument(
  record: OfficeDocumentRecord,
): OfficeDocumentDetail {
  return {
    id: record.id,
    fileId: record.fileId,
    ownerId: record.ownerId,
    title: record.title,
    fileName: record.fileName,
    kind: record.kind,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    readOnly: record.readOnly,
    currentVersion: record.currentVersion,
    snapshot: toViewSnapshot(record.snapshot),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function blocksFromPlainText(
  text: string,
  existing: OfficeDocBlock[] = [],
): OfficeDocBlock[] {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
  return paragraphs.map((paragraph, index) => {
    const id = existing[index]?.id ?? `b${index + 1}`;
    if (paragraph.startsWith("## "))
      return { id, type: "heading", level: 2, text: paragraph.slice(3) };
    if (paragraph.startsWith("# "))
      return { id, type: "heading", level: 1, text: paragraph.slice(2) };
    if (paragraph.startsWith("- ")) {
      const items = paragraph
        .split("\n")
        .map((line) => line.replace(/^-\s+/, "").trim())
        .filter(Boolean);
      return { id, type: "bullet_list", text: items.join("\n"), items };
    }
    return { id, type: "paragraph", text: paragraph };
  });
}

export function toServerSnapshot(
  snapshot: OfficeContentSnapshot,
  title: string,
): ServerContentSnapshot {
  if (snapshot.kind === "xlsx" || snapshot.kind === "csv") {
    const sheets: OfficeSheetTab[] = snapshot.sheets.map((sheet, index) => {
      const id = sheet.id ?? `sheet-${index + 1}`;
      const cells: OfficeSheetTab["cells"] = {};
      const formats = sheet.cellFormats ?? {};
      let rowCount = 1;
      let colCount = 1;
      sheet.rows.forEach((row, rowIndex) => {
        row.forEach((raw, colIndex) => {
          const value = raw ?? "";
          const ref = `${columnLetter(colIndex)}${rowIndex + 1}`;
          const fmt = formats[ref];
          if (value === "" && !fmt) return;
          if (value.startsWith("=")) {
            cells[ref] = {
              value: null,
              formula: value,
              ...(fmt ? { format: fmt } : {}),
            };
          } else {
            cells[ref] = {
              value: value === "" ? null : value,
              ...(fmt ? { format: fmt } : {}),
            };
          }
          rowCount = Math.max(rowCount, rowIndex + 1);
          colCount = Math.max(colCount, colIndex + 1);
        });
      });
      for (const [ref, fmt] of Object.entries(formats)) {
        if (cells[ref]) continue;
        try {
          const parsed = parseA1Cell(ref);
          rowCount = Math.max(rowCount, parsed.row + 1);
          colCount = Math.max(colCount, parsed.col + 1);
          cells[ref] = { value: null, format: fmt };
        } catch {
          // ignore malformed ref
        }
      }
      for (const [ref, cell] of Object.entries(cells)) {
        if (cell.formula)
          cell.value = evaluateFormula(cell.formula, sheet.rows);
        cell.formatted = formatOfficeCellDisplay(cell, cells);
        void ref;
      }
      return {
        id,
        name: sheet.name,
        rowCount,
        colCount,
        cells,
        ...(sheet.columnWidths ? { columnWidths: sheet.columnWidths } : {}),
        ...(sheet.rowHeights ? { rowHeights: sheet.rowHeights } : {}),
        ...(sheet.merges && sheet.merges.length > 0
          ? { merges: sheet.merges }
          : {}),
        ...(sheet.frozenRows !== undefined
          ? { frozenRows: sheet.frozenRows }
          : {}),
        ...(sheet.frozenCols !== undefined
          ? { frozenCols: sheet.frozenCols }
          : {}),
        ...(sheet.charts && sheet.charts.length > 0
          ? { charts: sheet.charts }
          : {}),
      };
    });
    return {
      kind: snapshot.kind,
      sheets,
      activeSheetId: snapshot.activeSheetId ?? sheets[0]?.id ?? "sheet-1",
      ...(snapshot.truncated ? { truncated: true } : {}),
    };
  }
  if (snapshot.kind === "docx") {
    const blocks =
      snapshot.blocks && snapshot.blocks.length > 0
        ? snapshot.blocks
        : blocksFromPlainText(snapshot.plainText ?? "");
    const text = blocks
      .map((block) => block.text)
      .join(" ")
      .trim();
    return {
      kind: "docx",
      title: snapshot.title ?? title,
      html: snapshot.html,
      blocks,
      wordCount: text ? text.split(/\s+/).filter(Boolean).length : 0,
      ...(snapshot.headerText ? { headerText: snapshot.headerText } : {}),
      ...(snapshot.footerText ? { footerText: snapshot.footerText } : {}),
      ...(snapshot.showPageNumber ? { showPageNumber: true } : {}),
    };
  }
  return {
    kind: "pptx",
    slides: (snapshot as { slides: OfficeSlide[] }).slides,
  };
}

export function toViewLocks(
  locks: OfficeSheetLockRecord[],
  document: OfficeDocumentDetail,
): OfficeSheetLock[] {
  const names = new Map<string, string>();
  if (document.snapshot.kind === "xlsx" || document.snapshot.kind === "csv") {
    for (const sheet of document.snapshot.sheets) {
      if (sheet.id) names.set(sheet.id, sheet.name);
    }
  }
  return locks.map((lock) => ({
    sheetId: lock.sheetId,
    sheetName: names.get(lock.sheetId) ?? lock.sheetId,
    holderUserId: lock.holderId,
    holderName: lock.holderName,
    expiresAt: lock.expiresAt,
  }));
}

export function toViewPresence(
  presence: OfficePresenceEntry[],
): OfficeCollabPresence[] {
  return presence.map((entry) => ({
    actorId: entry.actorId,
    name: entry.actorName,
    actorKind: entry.actorKind,
    color: entry.color,
    sheetId: entry.sheetId,
    cellRef: entry.cellRef,
    blockId: entry.blockId,
  }));
}

export function toViewVersions(
  versions: OfficeVersionRecord[],
): OfficeVersionEntry[] {
  return versions.map((version) => ({
    id: version.id,
    versionNumber: version.versionNumber,
    actorId: version.actorId,
    actorName: version.actorName,
    actorKind: version.actorKind,
    summary: version.summary,
    diffs: [
      ...version.diff.cellChanges.map((change) => ({
        sheetName: change.sheetName,
        location: change.cell,
        before: change.before,
        after: change.after,
      })),
      ...version.diff.docChanges.map((change) => ({
        location: change.blockId,
        before: change.before,
        after: change.after,
      })),
    ],
    createdAt: version.createdAt,
  }));
}

export function toViewComment(comment: OfficeCommentRecord): OfficeComment {
  return {
    id: comment.id,
    parentId: comment.parentId,
    authorName: comment.authorName,
    body: comment.body,
    resolved: comment.resolved,
    createdAt: comment.createdAt,
  };
}

export function toViewShare(share: OfficeShareRecord): OfficeShareEntry {
  return {
    id: share.id,
    scopeType: share.scopeType,
    scopeId: share.scopeId,
    scopeLabel: share.scopeLabel,
    role: share.role,
  };
}

export function columnLetter(colIndex: number): string {
  let n = colIndex + 1;
  let result = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

export function evaluateFormula(formula: string, rows: string[][]): string {
  const cells: Record<
    string,
    { value: string | number | null; formula?: string }
  > = {};
  rows.forEach((row, rowIndex) => {
    row.forEach((raw, colIndex) => {
      if (raw === "") return;
      const ref = `${columnLetter(colIndex)}${rowIndex + 1}`;
      cells[ref] = raw.startsWith("=")
        ? { value: null, formula: raw }
        : { value: raw };
    });
  });
  const result = evaluateSheetFormula(
    formula,
    cells as Record<string, OfficeCell>,
  );
  return result === null || result === undefined ? "" : String(result);
}

export const columnIndexToLetter = columnLetter;
