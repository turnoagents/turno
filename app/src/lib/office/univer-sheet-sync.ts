import {
  MAX_NUM_FMT_LENGTH,
  MAX_SHEET_MERGES,
  MAX_SHEET_STYLED_CELLS,
  type OfficeCellBorderSide,
  type OfficeCellBorders,
  type OfficeCellFormat,
  parseA1Cell,
} from "@openbot/shared/office";
import type { UniverCommandInfo } from "@/lib/office/univer-yjs-bridge";
import {
  columnIndexToLetter,
  type OfficeDiffEntry,
  type OfficeSheet,
} from "@/lib/office/view";

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

// Univer enum numeric values (avoids importing @univerjs/core in pure sync helpers)
const UNIVER_HT_LEFT = 1;
const UNIVER_HT_CENTER = 2;
const UNIVER_HT_RIGHT = 3;
const UNIVER_VT_TOP = 1;
const UNIVER_VT_MIDDLE = 2;
const UNIVER_VT_BOTTOM = 3;
const UNIVER_WRAP_STRATEGY_WRAP = 3;
const UNIVER_BORDER_THIN = 1;
const UNIVER_BORDER_MEDIUM = 8;
const UNIVER_BORDER_THICK = 13;
const UNIVER_BORDER_DASHED = 3;
const UNIVER_BORDER_DOTTED = 4;
const UNIVER_BORDER_DOUBLE = 6;

interface UniverRangeLike {
  startRow: number;
  endRow: number;
  startColumn: number;
  endColumn: number;
}

function normalizeHex(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toUpperCase();
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed.toUpperCase()}`;
  if (/^#?[0-9a-fA-F]{8}$/.test(trimmed)) {
    const clean = trimmed.replace(/^#/, "");
    return `#${clean.slice(2).toUpperCase()}`;
  }
  return undefined;
}

function columnLetterToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseA1Range(range: string): UniverRangeLike | null {
  const parts = range.split(":");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    const start = parseA1Cell(parts[0]);
    const end = parseA1Cell(parts[1]);
    return {
      startRow: Math.min(start.row, end.row),
      endRow: Math.max(start.row, end.row),
      startColumn: Math.min(start.col, end.col),
      endColumn: Math.max(start.col, end.col),
    };
  } catch {
    return null;
  }
}

function formatA1Range(range: UniverRangeLike): string {
  const start = `${columnIndexToLetter(range.startColumn)}${range.startRow + 1}`;
  const end = `${columnIndexToLetter(range.endColumn)}${range.endRow + 1}`;
  return `${start}:${end}`;
}

function borderStyleToUniver(
  style: OfficeCellBorderSide["style"] | undefined,
): number {
  switch (style) {
    case "medium":
      return UNIVER_BORDER_MEDIUM;
    case "thick":
      return UNIVER_BORDER_THICK;
    case "dashed":
      return UNIVER_BORDER_DASHED;
    case "dotted":
      return UNIVER_BORDER_DOTTED;
    case "double":
      return UNIVER_BORDER_DOUBLE;
    default:
      return UNIVER_BORDER_THIN;
  }
}

function univerBorderToOffice(side: unknown): OfficeCellBorderSide | undefined {
  if (!side || typeof side !== "object") return undefined;
  const s = side as { s?: number; cl?: { rgb?: string } };
  if (s.s === undefined || s.s === 0) return undefined;
  let style: OfficeCellBorderSide["style"] = "thin";
  if (s.s === UNIVER_BORDER_MEDIUM) style = "medium";
  else if (s.s === UNIVER_BORDER_THICK) style = "thick";
  else if (s.s === UNIVER_BORDER_DASHED) style = "dashed";
  else if (s.s === UNIVER_BORDER_DOTTED) style = "dotted";
  else if (s.s === UNIVER_BORDER_DOUBLE) style = "double";
  const color = normalizeHex(s.cl?.rgb);
  return { style, ...(color ? { color } : {}) };
}

function officeFormatToUniverStyle(
  fmt: OfficeCellFormat,
): Record<string, unknown> {
  const style: Record<string, unknown> = {};
  if (fmt.bold !== undefined) style.bl = fmt.bold ? 1 : 0;
  if (fmt.italic !== undefined) style.it = fmt.italic ? 1 : 0;
  if (fmt.underline !== undefined) style.ul = { s: fmt.underline ? 1 : 0 };
  if (fmt.strike !== undefined) style.st = { s: fmt.strike ? 1 : 0 };
  if (fmt.textColor) style.cl = { rgb: fmt.textColor };
  if (fmt.fillColor) style.bg = { rgb: fmt.fillColor };
  if (fmt.align === "left") style.ht = UNIVER_HT_LEFT;
  else if (fmt.align === "center") style.ht = UNIVER_HT_CENTER;
  else if (fmt.align === "right") style.ht = UNIVER_HT_RIGHT;
  if (fmt.vAlign === "top") style.vt = UNIVER_VT_TOP;
  else if (fmt.vAlign === "middle") style.vt = UNIVER_VT_MIDDLE;
  else if (fmt.vAlign === "bottom") style.vt = UNIVER_VT_BOTTOM;
  if (fmt.wrap) style.tb = UNIVER_WRAP_STRATEGY_WRAP;
  if (fmt.numFmt) {
    style.n = { pattern: fmt.numFmt };
  } else if (fmt.numberFormat === "currency") {
    style.n = { pattern: '"R$" #,##0.00' };
  } else if (fmt.numberFormat === "percent") {
    style.n = { pattern: "0.00%" };
  } else if (fmt.numberFormat === "number") {
    style.n = { pattern: "#,##0.00" };
  } else if (fmt.numberFormat === "date") {
    style.n = { pattern: "dd/mm/yyyy" };
  }
  if (fmt.borders) {
    const bd: Record<string, unknown> = {};
    for (const [key, side] of [
      ["t", fmt.borders.top],
      ["r", fmt.borders.right],
      ["b", fmt.borders.bottom],
      ["l", fmt.borders.left],
    ] as const) {
      if (!side) continue;
      bd[key] = {
        s: borderStyleToUniver(side.style),
        cl: { rgb: side.color ?? "#000000" },
      };
    }
    if (Object.keys(bd).length > 0) style.bd = bd;
  }
  return style;
}

function mergeUniverStyleIntoOfficeFormat(
  existing: OfficeCellFormat | undefined,
  rawStyle: Record<string, unknown>,
): OfficeCellFormat | undefined {
  const next: OfficeCellFormat = { ...(existing ?? {}) };
  if (typeof rawStyle.bl === "number") next.bold = rawStyle.bl === 1;
  if (typeof rawStyle.it === "number") next.italic = rawStyle.it === 1;
  if (rawStyle.ul && typeof rawStyle.ul === "object") {
    const ul = rawStyle.ul as { s?: number };
    if (typeof ul.s === "number") next.underline = ul.s === 1;
  }
  if (rawStyle.st && typeof rawStyle.st === "object") {
    const st = rawStyle.st as { s?: number };
    if (typeof st.s === "number") next.strike = st.s === 1;
  }
  if (rawStyle.cl && typeof rawStyle.cl === "object") {
    const color = normalizeHex((rawStyle.cl as { rgb?: unknown }).rgb);
    if (color) next.textColor = color;
  }
  if (rawStyle.bg && typeof rawStyle.bg === "object") {
    const fill = normalizeHex((rawStyle.bg as { rgb?: unknown }).rgb);
    if (fill) next.fillColor = fill;
  }
  if (rawStyle.ht === UNIVER_HT_LEFT) next.align = "left";
  else if (rawStyle.ht === UNIVER_HT_CENTER) next.align = "center";
  else if (rawStyle.ht === UNIVER_HT_RIGHT) next.align = "right";
  if (rawStyle.vt === UNIVER_VT_TOP) next.vAlign = "top";
  else if (rawStyle.vt === UNIVER_VT_MIDDLE) next.vAlign = "middle";
  else if (rawStyle.vt === UNIVER_VT_BOTTOM) next.vAlign = "bottom";
  if (typeof rawStyle.tb === "number") {
    next.wrap = rawStyle.tb === UNIVER_WRAP_STRATEGY_WRAP;
  }
  if (rawStyle.n && typeof rawStyle.n === "object") {
    const pattern = (rawStyle.n as { pattern?: unknown }).pattern;
    if (typeof pattern === "string" && pattern.trim()) {
      next.numFmt = pattern.trim().slice(0, MAX_NUM_FMT_LENGTH);
    }
  }
  if (rawStyle.bd && typeof rawStyle.bd === "object") {
    const rawBd = rawStyle.bd as Record<string, unknown>;
    const borders: OfficeCellBorders = { ...(next.borders ?? {}) };
    const t = univerBorderToOffice(rawBd.t);
    const r = univerBorderToOffice(rawBd.r);
    const b = univerBorderToOffice(rawBd.b);
    const l = univerBorderToOffice(rawBd.l);
    if (t) borders.top = t;
    if (r) borders.right = r;
    if (b) borders.bottom = b;
    if (l) borders.left = l;
    if (Object.keys(borders).length > 0) next.borders = borders;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * Hydrates persisted Turno cell styles, merges, column widths, row heights, and freeze panes
 * into Univer's initial worksheet data structure.
 */
export function hydrateUniverSheetStyleAndLayout(
  sheet: OfficeSheet,
  cellData: Record<number, Record<number, Record<string, unknown>>>,
): {
  mergeData?: UniverRangeLike[];
  columnData?: Record<number, { w: number }>;
  rowData?: Record<number, { h: number }>;
  freeze?: {
    xSplit: number;
    ySplit: number;
    startRow: number;
    startColumn: number;
  };
} {
  if (sheet.cellFormats) {
    for (const [ref, fmt] of Object.entries(sheet.cellFormats)) {
      let parsed: { row: number; col: number };
      try {
        parsed = parseA1Cell(ref);
      } catch {
        continue;
      }
      const style = officeFormatToUniverStyle(fmt);
      if (Object.keys(style).length === 0) continue;
      const rowMap = cellData[parsed.row] ?? {};
      cellData[parsed.row] = rowMap;
      rowMap[parsed.col] = {
        ...(rowMap[parsed.col] ?? {}),
        s: style,
      };
    }
  }

  const result: {
    mergeData?: UniverRangeLike[];
    columnData?: Record<number, { w: number }>;
    rowData?: Record<number, { h: number }>;
    freeze?: {
      xSplit: number;
      ySplit: number;
      startRow: number;
      startColumn: number;
    };
  } = {};

  if (sheet.merges && sheet.merges.length > 0) {
    const mergeData = sheet.merges
      .slice(0, MAX_SHEET_MERGES)
      .map(parseA1Range)
      .filter((r): r is UniverRangeLike => r !== null);
    if (mergeData.length > 0) result.mergeData = mergeData;
  }

  if (sheet.columnWidths) {
    const columnData: Record<number, { w: number }> = {};
    for (const [colKey, width] of Object.entries(sheet.columnWidths)) {
      if (typeof width !== "number" || !Number.isFinite(width) || width <= 0)
        continue;
      const colIdx = /^[A-Z]+$/i.test(colKey)
        ? columnLetterToIndex(colKey.toUpperCase())
        : Number(colKey);
      if (Number.isInteger(colIdx) && colIdx >= 0) {
        columnData[colIdx] = { w: Math.round(width) };
      }
    }
    if (Object.keys(columnData).length > 0) result.columnData = columnData;
  }

  if (sheet.rowHeights) {
    const rowData: Record<number, { h: number }> = {};
    for (const [rowKey, height] of Object.entries(sheet.rowHeights)) {
      if (typeof height !== "number" || !Number.isFinite(height) || height <= 0)
        continue;
      const rowNum = Number(rowKey);
      if (Number.isInteger(rowNum) && rowNum >= 1) {
        rowData[rowNum - 1] = { h: Math.round(height) };
      }
    }
    if (Object.keys(rowData).length > 0) result.rowData = rowData;
  }

  const frozenRows = sheet.frozenRows ?? 0;
  const frozenCols = sheet.frozenCols ?? 0;
  if (frozenRows > 0 || frozenCols > 0) {
    result.freeze = {
      xSplit: frozenCols,
      ySplit: frozenRows,
      startRow: frozenRows,
      startColumn: frozenCols,
    };
  }

  return result;
}

function cloneSheets(sheets: OfficeSheet[]): OfficeSheet[] {
  return sheets.map((s) => ({
    ...s,
    rows: s.rows.map((r) => [...r]),
    ...(s.cellFormats ? { cellFormats: { ...s.cellFormats } } : {}),
    ...(s.columnWidths ? { columnWidths: { ...s.columnWidths } } : {}),
    ...(s.rowHeights ? { rowHeights: { ...s.rowHeights } } : {}),
    ...(s.merges ? { merges: [...s.merges] } : {}),
    ...(s.charts ? { charts: s.charts.map((c) => ({ ...c })) } : {}),
  }));
}

function ensureSheet(copy: OfficeSheet[], sheetName: string): OfficeSheet {
  let target = copy.find((s) => s.name === sheetName);
  if (!target) {
    target = { name: sheetName, rows: [] };
    copy.push(target);
  }
  return target;
}

/**
 * Applies a local Univer sheet mutation (cell values, cell styles, number formats,
 * merges, column widths, row heights, or freeze panes) to the Turno view snapshot
 * so it can be persisted via the existing debounced `PATCH /api/office/:id`.
 */
export function applyUniverMutationToSheets(
  sheets: OfficeSheet[],
  sheetName: string,
  command: UniverCommandInfo,
  resolveStyle?: (styleId: string) => Record<string, unknown> | undefined,
): {
  sheets: OfficeSheet[];
  changed: boolean;
  summary: string;
  diffs: OfficeDiffEntry[];
} {
  const params = command.params;
  if (!params) {
    return { sheets, changed: false, summary: "", diffs: [] };
  }

  if (command.id === "sheet.mutation.set-range-values") {
    const cellValue = params.cellValue as
      | Record<
          string,
          Record<string, { v?: unknown; f?: string | null; s?: unknown } | null>
        >
      | undefined;
    if (!cellValue) {
      return { sheets, changed: false, summary: "", diffs: [] };
    }
    const copy = cloneSheets(sheets);
    const target = ensureSheet(copy, sheetName);
    const diffs: OfficeDiffEntry[] = [];
    let styleChangedCount = 0;

    for (const [rKey, cols] of Object.entries(cellValue)) {
      const r = Number(rKey);
      if (!Number.isInteger(r) || r < 0 || !cols) continue;
      for (const [cKey, data] of Object.entries(cols)) {
        const c = Number(cKey);
        if (!Number.isInteger(c) || c < 0) continue;
        const ref = `${columnIndexToLetter(c)}${r + 1}`;
        const hasValueKey =
          data !== null &&
          (Object.hasOwn(data, "v") || Object.hasOwn(data, "f"));
        if (data === null || hasValueKey) {
          while (target.rows.length <= r) target.rows.push([]);
          const rowArr = target.rows[r];
          if (!rowArr) continue;
          while (rowArr.length <= c) rowArr.push("");
          const rawStr =
            typeof data?.f === "string" && data.f
              ? data.f
              : data?.v === null || data?.v === undefined
                ? ""
                : String(data.v);
          rowArr[c] = rawStr;
          diffs.push({ sheetName, location: ref, after: rawStr });
        }
        if (data && data.s !== undefined && data.s !== null) {
          const styleObj =
            typeof data.s === "string"
              ? resolveStyle?.(data.s)
              : typeof data.s === "object"
                ? (data.s as Record<string, unknown>)
                : undefined;
          if (styleObj) {
            const formats = target.cellFormats ?? {};
            const merged = mergeUniverStyleIntoOfficeFormat(
              formats[ref],
              styleObj,
            );
            if (
              merged &&
              (formats[ref] !== undefined ||
                Object.keys(formats).length < MAX_SHEET_STYLED_CELLS)
            ) {
              formats[ref] = merged;
              target.cellFormats = formats;
              styleChangedCount += 1;
            }
          }
        }
      }
    }

    if (diffs.length === 0 && styleChangedCount === 0) {
      return { sheets, changed: false, summary: "", diffs: [] };
    }
    const summary =
      diffs.length > 0
        ? `${diffs.length} célula(s) mudou em ${sheetName}`
        : `Formatação atualizada em ${sheetName}`;
    return { sheets: copy, changed: true, summary, diffs };
  }

  if (command.id === "sheet.mutation.set-numfmt-mutation") {
    const refMap = params.refMap as
      | Record<string, { pattern?: string }>
      | undefined;
    const values = params.values as
      | Record<string, { ranges?: UniverRangeLike[] }>
      | undefined;
    if (!refMap || !values) {
      return { sheets, changed: false, summary: "", diffs: [] };
    }
    const copy = cloneSheets(sheets);
    const target = ensureSheet(copy, sheetName);
    const formats = target.cellFormats ?? {};
    let updated = 0;
    for (const [id, entry] of Object.entries(values)) {
      const pattern = refMap[id]?.pattern;
      if (typeof pattern !== "string" || !pattern.trim()) continue;
      const safePattern = pattern.trim().slice(0, MAX_NUM_FMT_LENGTH);
      for (const range of entry.ranges ?? []) {
        for (let r = range.startRow; r <= range.endRow; r += 1) {
          for (let c = range.startColumn; c <= range.endColumn; c += 1) {
            const ref = `${columnIndexToLetter(c)}${r + 1}`;
            if (
              formats[ref] === undefined &&
              Object.keys(formats).length >= MAX_SHEET_STYLED_CELLS
            ) {
              continue;
            }
            formats[ref] = { ...(formats[ref] ?? {}), numFmt: safePattern };
            updated += 1;
          }
        }
      }
    }
    if (updated === 0) {
      return { sheets, changed: false, summary: "", diffs: [] };
    }
    target.cellFormats = formats;
    return {
      sheets: copy,
      changed: true,
      summary: `Formato numérico atualizado em ${sheetName}`,
      diffs: [],
    };
  }

  if (command.id === "sheet.mutation.set-worksheet-col-width") {
    const ranges = (params.ranges as UniverRangeLike[] | undefined) ?? [];
    const colWidth = params.colWidth;
    const copy = cloneSheets(sheets);
    const target = ensureSheet(copy, sheetName);
    const widths = target.columnWidths ?? {};
    let updated = 0;

    if (
      typeof colWidth === "number" &&
      Number.isFinite(colWidth) &&
      colWidth > 0
    ) {
      for (const range of ranges) {
        for (let c = range.startColumn; c <= range.endColumn; c += 1) {
          widths[columnIndexToLetter(c)] = Math.round(colWidth);
          updated += 1;
        }
      }
    } else if (colWidth && typeof colWidth === "object") {
      for (const [colKey, val] of Object.entries(
        colWidth as Record<string, number | { w?: number }>,
      )) {
        const c = Number(colKey);
        const w = typeof val === "number" ? val : val?.w;
        if (Number.isInteger(c) && c >= 0 && typeof w === "number" && w > 0) {
          widths[columnIndexToLetter(c)] = Math.round(w);
          updated += 1;
        }
      }
    }
    if (updated === 0) {
      return { sheets, changed: false, summary: "", diffs: [] };
    }
    target.columnWidths = widths;
    return {
      sheets: copy,
      changed: true,
      summary: `Largura de coluna ajustada em ${sheetName}`,
      diffs: [],
    };
  }

  if (command.id === "sheet.mutation.set-worksheet-row-height") {
    const ranges = (params.ranges as UniverRangeLike[] | undefined) ?? [];
    const rowHeight = params.rowHeight;
    const copy = cloneSheets(sheets);
    const target = ensureSheet(copy, sheetName);
    const heights = target.rowHeights ?? {};
    let updated = 0;

    if (
      typeof rowHeight === "number" &&
      Number.isFinite(rowHeight) &&
      rowHeight > 0
    ) {
      for (const range of ranges) {
        for (let r = range.startRow; r <= range.endRow; r += 1) {
          heights[String(r + 1)] = Math.round(rowHeight);
          updated += 1;
        }
      }
    } else if (rowHeight && typeof rowHeight === "object") {
      for (const [rowKey, val] of Object.entries(
        rowHeight as Record<string, number | { h?: number }>,
      )) {
        const r = Number(rowKey);
        const h = typeof val === "number" ? val : val?.h;
        if (Number.isInteger(r) && r >= 0 && typeof h === "number" && h > 0) {
          heights[String(r + 1)] = Math.round(h);
          updated += 1;
        }
      }
    }
    if (updated === 0) {
      return { sheets, changed: false, summary: "", diffs: [] };
    }
    target.rowHeights = heights;
    return {
      sheets: copy,
      changed: true,
      summary: `Altura de linha ajustada em ${sheetName}`,
      diffs: [],
    };
  }

  if (command.id === "sheet.mutation.add-worksheet-merge") {
    const ranges = (params.ranges as UniverRangeLike[] | undefined) ?? [];
    if (ranges.length === 0) {
      return { sheets, changed: false, summary: "", diffs: [] };
    }
    const copy = cloneSheets(sheets);
    const target = ensureSheet(copy, sheetName);
    const existing = new Set(target.merges ?? []);
    let added = 0;
    for (const range of ranges) {
      if (existing.size >= MAX_SHEET_MERGES) break;
      const a1 = formatA1Range(range);
      if (!existing.has(a1)) {
        existing.add(a1);
        added += 1;
      }
    }
    if (added === 0) {
      return { sheets, changed: false, summary: "", diffs: [] };
    }
    target.merges = Array.from(existing);
    return {
      sheets: copy,
      changed: true,
      summary: `Células mescladas em ${sheetName}`,
      diffs: [],
    };
  }

  if (command.id === "sheet.mutation.remove-worksheet-merge") {
    const ranges = (params.ranges as UniverRangeLike[] | undefined) ?? [];
    if (ranges.length === 0) {
      return { sheets, changed: false, summary: "", diffs: [] };
    }
    const copy = cloneSheets(sheets);
    const target = ensureSheet(copy, sheetName);
    const toRemove = new Set(ranges.map(formatA1Range));
    const prev = target.merges ?? [];
    const next = prev.filter((m) => !toRemove.has(m));
    if (next.length === prev.length) {
      return { sheets, changed: false, summary: "", diffs: [] };
    }
    target.merges = next;
    return {
      sheets: copy,
      changed: true,
      summary: `Mesclagem removida em ${sheetName}`,
      diffs: [],
    };
  }

  if (command.id === "sheet.mutation.set-frozen") {
    const ySplit =
      typeof params.ySplit === "number" && params.ySplit >= 0
        ? Math.floor(params.ySplit)
        : undefined;
    const xSplit =
      typeof params.xSplit === "number" && params.xSplit >= 0
        ? Math.floor(params.xSplit)
        : undefined;
    if (ySplit === undefined && xSplit === undefined) {
      return { sheets, changed: false, summary: "", diffs: [] };
    }
    const copy = cloneSheets(sheets);
    const target = ensureSheet(copy, sheetName);
    if (ySplit !== undefined) target.frozenRows = ySplit;
    if (xSplit !== undefined) target.frozenCols = xSplit;
    return {
      sheets: copy,
      changed: true,
      summary: `Painel congelado atualizado em ${sheetName}`,
      diffs: [],
    };
  }

  return { sheets, changed: false, summary: "", diffs: [] };
}
