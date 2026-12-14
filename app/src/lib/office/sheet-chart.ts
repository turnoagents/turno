import { parseA1Cell } from "@openbot/shared/office";
import { evaluateFormula, type OfficeSheet } from "@/lib/office/view";

export interface SheetChartSeriesData {
  seriesKeys: string[];
  data: Array<Record<string, string | number>>;
}

function parseRange(range: string): {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
} | null {
  const parts = range.replace(/\$/g, "").trim().split(":");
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

function resolveCellRaw(sheet: OfficeSheet, row: number, col: number): string {
  const raw = sheet.rows[row]?.[col] ?? "";
  if (raw.startsWith("=")) {
    return evaluateFormula(raw, sheet.rows);
  }
  return raw;
}

function toNumeric(raw: string): number | null {
  const cleaned = raw.trim().replace(/[R$€£%\s]/g, "");
  if (!cleaned) return null;
  // Support both "1234.56" and "1.234,56"
  const normalized =
    cleaned.includes(",") && cleaned.includes(".")
      ? cleaned.replace(/\./g, "").replace(",", ".")
      : cleaned.includes(",") && !cleaned.includes(".")
        ? cleaned.replace(",", ".")
        : cleaned;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

/**
 * Extracts Recharts-ready rows and series keys from an A1:C5 range on a sheet.
 * Treats the first row as series headers when its value columns are non-numeric,
 * and the first column as category labels.
 */
export function buildSheetChartData(
  sheet: OfficeSheet,
  dataRange: string,
): SheetChartSeriesData {
  const bounds = parseRange(dataRange);
  if (!bounds) return { seriesKeys: [], data: [] };

  const colCount = bounds.endCol - bounds.startCol + 1;
  const rowCount = bounds.endRow - bounds.startRow + 1;
  if (rowCount < 1 || colCount < 1) return { seriesKeys: [], data: [] };

  if (colCount === 1) {
    const data: Array<Record<string, string | number>> = [];
    for (let r = bounds.startRow; r <= bounds.endRow; r += 1) {
      const val = toNumeric(resolveCellRaw(sheet, r, bounds.startCol));
      if (val === null) continue;
      data.push({ name: `Item ${r - bounds.startRow + 1}`, value: val });
    }
    return { seriesKeys: ["value"], data };
  }

  // Detect whether the first row is a header row (value columns in first row are non-numeric).
  let hasHeaderRow = false;
  if (rowCount >= 2) {
    let allNonNumeric = true;
    for (let c = bounds.startCol + 1; c <= bounds.endCol; c += 1) {
      const raw = resolveCellRaw(sheet, bounds.startRow, c);
      if (toNumeric(raw) !== null) {
        allNonNumeric = false;
        break;
      }
    }
    hasHeaderRow = allNonNumeric;
  }

  const seriesKeys: string[] = [];
  for (let c = bounds.startCol + 1; c <= bounds.endCol; c += 1) {
    const header = hasHeaderRow
      ? resolveCellRaw(sheet, bounds.startRow, c).trim()
      : "";
    seriesKeys.push(header || `Série ${c - bounds.startCol}`);
  }

  const firstDataRow = hasHeaderRow ? bounds.startRow + 1 : bounds.startRow;
  const data: Array<Record<string, string | number>> = [];
  for (let r = firstDataRow; r <= bounds.endRow; r += 1) {
    const label =
      resolveCellRaw(sheet, r, bounds.startCol).trim() || `Linha ${r + 1}`;
    const point: Record<string, string | number> = { name: label };
    let hasValue = false;
    seriesKeys.forEach((key, idx) => {
      const num = toNumeric(
        resolveCellRaw(sheet, r, bounds.startCol + 1 + idx),
      );
      if (num !== null) {
        point[key] = num;
        hasValue = true;
      } else {
        point[key] = 0;
      }
    });
    if (hasValue || label) {
      data.push(point);
    }
  }

  return { seriesKeys, data };
}
