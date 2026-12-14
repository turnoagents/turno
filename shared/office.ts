import { z } from "zod";

export const MAX_OFFICE_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_YJS_STATE_BYTES = 5 * 1024 * 1024;
export const MAX_OFFICE_PREVIEW_ROWS = 10_000;
export const MAX_VISIBLE_TABS = 5;
export const SHEET_LOCK_TTL_SECONDS = 90;
export const MAX_SHEET_MERGES = 500;
export const MAX_SHEET_CHARTS = 20;
export const MAX_SHEET_STYLED_CELLS = 10_000;
export const MAX_NUM_FMT_LENGTH = 128;

const OFFICE_CHART_TYPES = ["bar", "line", "pie"] as const;
export type OfficeChartType = (typeof OFFICE_CHART_TYPES)[number];

const OFFICE_HEX_COLOR_REGEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const OFFICE_A1_RANGE_REGEX =
  /^\$?[A-Za-z]{1,4}\$?[1-9][0-9]*(?::\$?[A-Za-z]{1,4}\$?[1-9][0-9]*)?$/;
export const MAX_EXCEL_ROW = 1_048_576;
export const MAX_EXCEL_COL = 16_384;
const INVALID_SHEET_NAME_REGEX = /[[\]:*?/\\]/;
const MAX_DOCX_ATTACHMENTS = 50;
const MAX_DOCX_ATTACHMENT_BASE64_LEN = 14 * 1024 * 1024;

const officeSheetChartSchema = z.object({
  id: z.string().min(1).max(64),
  type: z.enum(OFFICE_CHART_TYPES),
  title: z.string().max(120).optional(),
  dataRange: z.string().regex(OFFICE_A1_RANGE_REGEX, "Invalid A1 chart range."),
});
export type OfficeSheetChart = z.infer<typeof officeSheetChartSchema>;

export const OFFICE_FILE_KINDS = ["xlsx", "csv", "docx", "pptx"] as const;
export type OfficeFileKind = (typeof OFFICE_FILE_KINDS)[number];

export const OFFICE_ACCESS_ROLES = [
  "owner",
  "edit",
  "comment",
  "view",
] as const;
export type OfficeAccessRole = (typeof OFFICE_ACCESS_ROLES)[number];

export const OFFICE_SHARE_ROLES = ["view", "comment", "edit"] as const;
export type OfficeShareRole = (typeof OFFICE_SHARE_ROLES)[number];

export const OFFICE_SHARE_SCOPES = ["person", "project", "channel"] as const;
export type OfficeShareScope = (typeof OFFICE_SHARE_SCOPES)[number];

export const OFFICE_ACTOR_KINDS = ["user", "agent", "system"] as const;
export type OfficeActorKind = (typeof OFFICE_ACTOR_KINDS)[number];

export const OFFICE_EDITOR_STATES = [
  "ready",
  "loading",
  "read_only",
  "tab_locked",
  "offline",
  "agent_conflict",
  "large_sheet",
  "no_access",
  "failed_open",
] as const;
export type OfficeEditorState = (typeof OFFICE_EDITOR_STATES)[number];

const officeHexColorSchema = z
  .string()
  .regex(OFFICE_HEX_COLOR_REGEX, "Color must be #RGB or #RRGGBB.");

const officeBorderSideSchema = z.object({
  style: z.enum(["thin", "medium", "thick", "dashed", "dotted", "double"]),
  color: officeHexColorSchema.optional(),
});
export type OfficeCellBorderSide = z.infer<typeof officeBorderSideSchema>;

const officeCellBordersSchema = z.object({
  top: officeBorderSideSchema.optional(),
  right: officeBorderSideSchema.optional(),
  bottom: officeBorderSideSchema.optional(),
  left: officeBorderSideSchema.optional(),
});
export type OfficeCellBorders = z.infer<typeof officeCellBordersSchema>;

export const officeCellFormatSchema = z.object({
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  strike: z.boolean().optional(),
  underline: z.boolean().optional(),
  wrap: z.boolean().optional(),
  align: z.enum(["left", "center", "right"]).optional(),
  vAlign: z.enum(["top", "middle", "bottom"]).optional(),
  numberFormat: z
    .enum(["general", "currency", "percent", "number", "date"])
    .optional(),
  numFmt: z.string().max(MAX_NUM_FMT_LENGTH).optional(),
  currencyCode: z.string().max(8).optional(),
  fillColor: officeHexColorSchema.optional(),
  textColor: officeHexColorSchema.optional(),
  borders: officeCellBordersSchema.optional(),
});
export type OfficeCellFormat = z.infer<typeof officeCellFormatSchema>;

export const officeCellSchema = z.object({
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  formula: z.string().max(4000).optional(),
  formatted: z.string().max(4000).optional(),
  format: officeCellFormatSchema.optional(),
});
export type OfficeCell = z.infer<typeof officeCellSchema>;

export const officeSheetTabSchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine(
        (name) => !INVALID_SHEET_NAME_REGEX.test(name),
        "Sheet name cannot contain []:*?/\\ characters.",
      ),
    rowCount: z.number().int().min(1).max(MAX_EXCEL_ROW),
    colCount: z.number().int().min(1).max(MAX_EXCEL_COL),
    cells: z.record(z.string(), officeCellSchema),
    columnWidths: z
      .record(z.string(), z.number().int().min(40).max(600))
      .optional(),
    rowHeights: z
      .record(z.string(), z.number().int().min(12).max(600))
      .optional(),
    frozenRows: z.number().int().min(0).max(100).optional(),
    frozenCols: z.number().int().min(0).max(100).optional(),
    merges: z
      .array(z.string().regex(OFFICE_A1_RANGE_REGEX, "Invalid A1 merge range."))
      .max(MAX_SHEET_MERGES)
      .optional(),
    charts: z.array(officeSheetChartSchema).max(MAX_SHEET_CHARTS).optional(),
  })
  .superRefine((tab, ctx) => {
    let styledCells = 0;
    for (const [ref, cell] of Object.entries(tab.cells)) {
      if (!isValidExcelCellRef(ref)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["cells", ref],
          message: `Cell reference "${ref}" is outside Excel limits (A1:XFD1048576).`,
        });
        return;
      }
      if (cell.format && Object.keys(cell.format).length > 0) {
        styledCells += 1;
        if (styledCells > MAX_SHEET_STYLED_CELLS) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["cells"],
            message: `Sheet exceeds maximum of ${MAX_SHEET_STYLED_CELLS} styled cells.`,
          });
          return;
        }
      }
    }
  });
export type OfficeSheetTab = z.infer<typeof officeSheetTabSchema>;

export const officeWorkbookSnapshotSchema = z
  .object({
    kind: z.enum(["xlsx", "csv"]),
    sheets: z.array(officeSheetTabSchema).min(1),
    activeSheetId: z.string().min(1),
    truncated: z.boolean().optional(),
    totalRows: z.number().int().min(0).optional(),
  })
  .superRefine((wb, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < wb.sheets.length; i += 1) {
      const key = wb.sheets[i].name.trim().toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["sheets", i, "name"],
          message: `Duplicate sheet name "${wb.sheets[i].name}".`,
        });
        return;
      }
      seen.add(key);
    }
  });
export type OfficeWorkbookSnapshot = z.infer<
  typeof officeWorkbookSnapshotSchema
>;

export const officeDocBlockSchema = z.object({
  id: z.string().min(1).max(128),
  type: z.enum([
    "heading",
    "paragraph",
    "bullet_list",
    "ordered_list",
    "blockquote",
    "table",
    "code",
  ]),
  level: z.number().int().min(1).max(6).optional(),
  text: z.string(),
  html: z.string().optional(),
  items: z.array(z.string()).optional(),
  rows: z.array(z.array(z.string())).optional(),
});
export type OfficeDocBlock = z.infer<typeof officeDocBlockSchema>;

const officeDocumentAttachmentSchema = z.object({
  base64: z.string().min(1).max(MAX_DOCX_ATTACHMENT_BASE64_LEN),
  mimeType: z.enum(["image/png", "image/jpeg", "image/gif"]),
});

export const officeDocumentSnapshotSchema = z.object({
  kind: z.literal("docx"),
  title: z.string().max(240),
  html: z.string(),
  blocks: z.array(officeDocBlockSchema),
  wordCount: z.number().int().min(0),
  headerText: z.string().max(500).optional(),
  footerText: z.string().max(500).optional(),
  showPageNumber: z.boolean().optional(),
  attachments: z
    .record(
      z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
      officeDocumentAttachmentSchema,
    )
    .refine(
      (record) => Object.keys(record).length <= MAX_DOCX_ATTACHMENTS,
      `Document exceeds maximum of ${MAX_DOCX_ATTACHMENTS} attachments.`,
    )
    .optional(),
});
export type OfficeDocumentSnapshot = z.infer<
  typeof officeDocumentSnapshotSchema
>;

export type OfficeEditSelection =
  | {
      kind: "doc_text";
      selectedText: string;
    }
  | {
      kind: "sheet_range";
      sheetId: string;
      range: string;
      selectedText?: string;
    };

export interface OfficeEditProposalResponse {
  editId: string;
  documentId: string;
  baseVersion: number;
  beforeText: string;
  proposedText: string;
  summary: string;
  selection: OfficeEditSelection;
  instruction?: string;
  preset?: string;
  status: "pending";
}

export interface OfficeEditAcceptResponse {
  editId: string;
  status: "accepted";
  document: OfficeDocumentRecord;
  version: OfficeVersionRecord;
}

export const officeSlideSchema = z.object({
  index: z.number().int().min(1),
  title: z.string(),
  texts: z.array(z.string()),
  notes: z.string().optional(),
});
export type OfficeSlide = z.infer<typeof officeSlideSchema>;

export const officePresentationSnapshotSchema = z.object({
  kind: z.literal("pptx"),
  slides: z.array(officeSlideSchema),
});
export type OfficePresentationSnapshot = z.infer<
  typeof officePresentationSnapshotSchema
>;

export const officeContentSnapshotSchema = z.discriminatedUnion("kind", [
  officeWorkbookSnapshotSchema,
  officeDocumentSnapshotSchema,
  officePresentationSnapshotSchema,
]);
export type OfficeContentSnapshot = z.infer<typeof officeContentSnapshotSchema>;

export const officeCellDiffSchema = z.object({
  sheetId: z.string(),
  sheetName: z.string(),
  cell: z.string(),
  before: z.string(),
  after: z.string(),
});
export type OfficeCellDiff = z.infer<typeof officeCellDiffSchema>;

export const officeDocDiffSchema = z.object({
  blockId: z.string(),
  before: z.string(),
  after: z.string(),
});
export type OfficeDocDiff = z.infer<typeof officeDocDiffSchema>;

export const officeDiffSummarySchema = z.object({
  summary: z.string(),
  cellChanges: z.array(officeCellDiffSchema).default([]),
  docChanges: z.array(officeDocDiffSchema).default([]),
});
export type OfficeDiffSummary = z.infer<typeof officeDiffSummarySchema>;

export interface OfficeDocumentRecord {
  id: string;
  fileId: string;
  ownerId: string;
  title: string;
  fileName: string;
  kind: OfficeFileKind;
  mimeType: string;
  sizeBytes: number;
  readOnly: boolean;
  currentVersion: number;
  snapshot: OfficeContentSnapshot;
  createdAt: string;
  updatedAt: string;
}

export interface OfficeVersionRecord {
  id: string;
  documentId: string;
  versionNumber: number;
  actorId: string;
  actorName: string;
  actorKind: OfficeActorKind;
  summary: string;
  diff: OfficeDiffSummary;
  snapshot: OfficeContentSnapshot;
  createdAt: string;
}

export interface OfficeShareRecord {
  id: string;
  documentId: string;
  scopeType: OfficeShareScope;
  scopeId: string;
  scopeLabel: string;
  role: OfficeShareRole;
  createdBy: string;
  createdAt: string;
}

export interface OfficeCommentAnchor {
  type: "cell" | "range" | "block" | "selection";
  sheetId?: string;
  ref?: string;
  blockId?: string;
  quote?: string;
}

export interface OfficeCommentRecord {
  id: string;
  documentId: string;
  parentId: string | null;
  authorId: string;
  authorName: string;
  authorKind: OfficeActorKind;
  body: string;
  mentions: string[];
  anchor: OfficeCommentAnchor | null;
  resolved: boolean;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface OfficeSheetLockRecord {
  documentId: string;
  sheetId: string;
  holderId: string;
  holderName: string;
  holderKind: OfficeActorKind;
  acquiredAt: string;
  expiresAt: string;
  requestedBy: Array<{
    userId: string;
    userName: string;
    requestedAt: string;
  }>;
}

export interface OfficePresenceEntry {
  actorId: string;
  actorName: string;
  actorKind: OfficeActorKind;
  color: string;
  sheetId?: string;
  cellRef?: string;
  blockId?: string;
  statusText?: string;
  updatedAt: string;
}

export interface OfficeAgentConflict {
  id: string;
  documentId: string;
  agentId: string;
  agentName: string;
  target: string;
  humanValue: string;
  agentProposedValue: string;
  createdAt: string;
}

export function detectOfficeFileKind(
  fileName: string,
  mimeType?: string | null,
): OfficeFileKind | null {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith(".xlsx")) return "xlsx";
  if (lower.endsWith(".csv")) return "csv";
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".pptx")) return "pptx";

  const mime = (mimeType ?? "").toLowerCase();
  if (
    mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    return "xlsx";
  }
  if (mime === "text/csv" || mime === "application/csv") {
    return "csv";
  }
  if (
    mime ===
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return "docx";
  }
  if (
    mime ===
    "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  ) {
    return "pptx";
  }
  return null;
}

export function officeMimeTypeForKind(kind: OfficeFileKind): string {
  switch (kind) {
    case "xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case "csv":
      return "text/csv";
    case "docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  }
}

export function columnIndexToLetters(colIndex: number): string {
  let n = colIndex + 1;
  let result = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

export function columnLettersToIndex(letters: string): number {
  const upper = letters.trim().toUpperCase();
  if (!/^[A-Z]{1,4}$/.test(upper)) {
    throw new Error(`Invalid column letters: ${letters}`);
  }
  let result = 0;
  for (let i = 0; i < upper.length; i += 1) {
    result = result * 26 + (upper.charCodeAt(i) - 64);
  }
  return result - 1;
}

export interface ParsedCellRef {
  row: number; // 0-based
  col: number; // 0-based
  ref: string;
}

export function parseA1Cell(ref: string): ParsedCellRef {
  const match = /^\$?([A-Za-z]{1,4})\$?([1-9][0-9]*)$/.exec(ref.trim());
  if (!match) {
    throw new Error(`Invalid cell reference: ${ref}`);
  }
  const colLetters = match[1].toUpperCase();
  const rowNum = Number.parseInt(match[2], 10);
  return {
    row: rowNum - 1,
    col: columnLettersToIndex(colLetters),
    ref: `${colLetters}${rowNum}`,
  };
}

function isValidExcelCellRef(ref: string): boolean {
  try {
    const parsed = parseA1Cell(ref);
    return (
      parsed.row >= 0 &&
      parsed.row < MAX_EXCEL_ROW &&
      parsed.col >= 0 &&
      parsed.col < MAX_EXCEL_COL
    );
  } catch {
    return false;
  }
}

export function formatA1Cell(row: number, col: number): string {
  return `${columnIndexToLetters(col)}${row + 1}`;
}

export interface ParsedA1Range {
  start: ParsedCellRef;
  end: ParsedCellRef;
}

export function parseA1Range(range: string): ParsedA1Range {
  const cleaned = range.trim();
  const parts = cleaned.split(":");
  if (parts.length === 1) {
    const cell = parseA1Cell(parts[0]);
    return { start: cell, end: cell };
  }
  if (parts.length === 2) {
    const a = parseA1Cell(parts[0]);
    const b = parseA1Cell(parts[1]);
    return {
      start: {
        row: Math.min(a.row, b.row),
        col: Math.min(a.col, b.col),
        ref: formatA1Cell(Math.min(a.row, b.row), Math.min(a.col, b.col)),
      },
      end: {
        row: Math.max(a.row, b.row),
        col: Math.max(a.col, b.col),
        ref: formatA1Cell(Math.max(a.row, b.row), Math.max(a.col, b.col)),
      },
    };
  }
  throw new Error(`Invalid range: ${range}`);
}

export function expandA1Range(range: string): string[] {
  const { start, end } = parseA1Range(range);
  const refs: string[] = [];
  for (let r = start.row; r <= end.row; r += 1) {
    for (let c = start.col; c <= end.col; c += 1) {
      refs.push(formatA1Cell(r, c));
    }
  }
  return refs;
}

export function evaluateSheetFormula(
  formula: string,
  cells: Record<string, OfficeCell>,
  visited: Set<string> = new Set(),
): number | string {
  const raw = formula.trim();
  if (!raw.startsWith("=")) {
    const num = Number(raw);
    return Number.isFinite(num) && raw !== "" ? num : raw;
  }
  const expr = raw.slice(1).trim();

  const fnMatch = /^([A-Za-zÀ-ÿ_]+)\(([^()]*)\)$/.exec(expr);
  if (fnMatch) {
    const fnName = fnMatch[1].toUpperCase();
    const knownFunctions = new Set([
      "SUM",
      "SOMA",
      "AVERAGE",
      "MEDIA",
      "MÉDIA",
      "MIN",
      "MÍNIMO",
      "MINIMO",
      "MAX",
      "MÁXIMO",
      "MAXIMO",
      "COUNT",
      "CONT.NÚM",
    ]);
    // An unknown function is refused before its arguments are parsed: a URL or an
    // external reference in `HYPERLINK(...)` must never be mistaken for an A1 range.
    if (!knownFunctions.has(fnName)) return "#NAME?";
    const args = fnMatch[2]
      .split(/[,;]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const numbers: number[] = [];

    for (const arg of args) {
      if (arg.includes(":")) {
        try {
          for (const ref of expandA1Range(arg)) {
            const v = resolveCellNumeric(ref, cells, visited);
            if (v !== null) numbers.push(v);
          }
        } catch {
          return "#VALUE!";
        }
      } else if (/^\$?[A-Za-z]{1,4}\$?[1-9][0-9]*$/.test(arg)) {
        const normalized = parseA1Cell(arg).ref;
        const v = resolveCellNumeric(normalized, cells, visited);
        if (v !== null) numbers.push(v);
      } else {
        const n = Number(arg.replace(",", "."));
        if (Number.isFinite(n)) numbers.push(n);
      }
    }

    if (fnName === "SUM" || fnName === "SOMA") {
      return numbers.reduce((acc, n) => acc + n, 0);
    }
    if (fnName === "AVERAGE" || fnName === "MEDIA" || fnName === "MÉDIA") {
      return numbers.length === 0
        ? 0
        : numbers.reduce((acc, n) => acc + n, 0) / numbers.length;
    }
    if (fnName === "MIN" || fnName === "MÍNIMO" || fnName === "MINIMO") {
      return numbers.length === 0 ? 0 : Math.min(...numbers);
    }
    if (fnName === "MAX" || fnName === "MÁXIMO" || fnName === "MAXIMO") {
      return numbers.length === 0 ? 0 : Math.max(...numbers);
    }
    if (fnName === "COUNT" || fnName === "CONT.NÚM") {
      return numbers.length;
    }
    return `#NAME?`;
  }

  // Safe arithmetic expression with cell references (no eval/Function).
  const replaced = expr.replace(/\$?([A-Za-z]{1,4})\$?([1-9][0-9]*)/g, (m) => {
    const normalized = parseA1Cell(m).ref;
    const v = resolveCellNumeric(normalized, cells, visited);
    return String(v ?? 0);
  });

  if (!/^[0-9+\-*/().\s]+$/.test(replaced)) {
    return "#VALUE!";
  }
  const result = evaluateArithmetic(replaced);
  return Number.isFinite(result) ? result : "#DIV/0!";
}

function resolveCellNumeric(
  ref: string,
  cells: Record<string, OfficeCell>,
  visited: Set<string>,
): number | null {
  if (visited.has(ref)) return 0;
  const cell = cells[ref];
  if (!cell) return null;
  if (cell.formula) {
    const nextVisited = new Set(visited);
    nextVisited.add(ref);
    const val = evaluateSheetFormula(cell.formula, cells, nextVisited);
    return typeof val === "number" ? val : null;
  }
  if (typeof cell.value === "number") return cell.value;
  if (typeof cell.value === "string" && cell.value.trim() !== "") {
    const parsed = Number(cell.value.replace(",", "."));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function evaluateArithmetic(expr: string): number {
  const tokens: string[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if ("+-*/()".includes(ch)) {
      tokens.push(ch);
      i += 1;
      continue;
    }
    let num = "";
    while (i < expr.length && /[0-9.]/.test(expr[i])) {
      num += expr[i];
      i += 1;
    }
    tokens.push(num);
  }

  let pos = 0;
  const parseExpr = (): number => {
    let left = parseTerm();
    while (tokens[pos] === "+" || tokens[pos] === "-") {
      const op = tokens[pos++];
      const right = parseTerm();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  };
  const parseTerm = (): number => {
    let left = parseFactor();
    while (tokens[pos] === "*" || tokens[pos] === "/") {
      const op = tokens[pos++];
      const right = parseFactor();
      left =
        op === "*" ? left * right : right === 0 ? Number.NaN : left / right;
    }
    return left;
  };
  const parseFactor = (): number => {
    if (tokens[pos] === "-") {
      pos += 1;
      return -parseFactor();
    }
    if (tokens[pos] === "(") {
      pos += 1;
      const val = parseExpr();
      if (tokens[pos] === ")") pos += 1;
      return val;
    }
    const raw = tokens[pos++];
    return Number(raw);
  };
  return parseExpr();
}

export function formatOfficeCellDisplay(
  cell: OfficeCell | undefined,
  allCells?: Record<string, OfficeCell>,
): string {
  if (!cell) return "";
  const rawValue =
    cell.formula && allCells
      ? evaluateSheetFormula(cell.formula, allCells)
      : cell.value;

  if (rawValue === null || rawValue === undefined) return "";
  if (typeof rawValue === "boolean") return rawValue ? "TRUE" : "FALSE";
  if (typeof rawValue === "number") {
    const fmt = cell.format?.numberFormat;
    if (fmt === "currency") {
      const code = cell.format?.currencyCode ?? "BRL";
      try {
        return new Intl.NumberFormat("pt-BR", {
          style: "currency",
          currency: code,
        }).format(rawValue);
      } catch {
        return rawValue.toFixed(2);
      }
    }
    if (fmt === "percent") {
      return `${(rawValue * 100).toFixed(1)}%`;
    }
    return Number.isInteger(rawValue)
      ? String(rawValue)
      : rawValue.toFixed(2).replace(/\.00$/, "");
  }
  return String(rawValue);
}

export function computeOfficeDiff(
  before: OfficeContentSnapshot,
  after: OfficeContentSnapshot,
): OfficeDiffSummary {
  if (
    (before.kind === "xlsx" || before.kind === "csv") &&
    (after.kind === "xlsx" || after.kind === "csv")
  ) {
    const beforeMap = new Map(before.sheets.map((s) => [s.id, s]));
    const cellChanges: OfficeCellDiff[] = [];
    const touchedSheets = new Set<string>();

    for (const afterSheet of after.sheets) {
      const prevSheet = beforeMap.get(afterSheet.id);
      const keys = new Set<string>([
        ...Object.keys(prevSheet?.cells ?? {}),
        ...Object.keys(afterSheet.cells),
      ]);
      for (const cellRef of keys) {
        const prevText = formatOfficeCellDisplay(
          prevSheet?.cells[cellRef],
          prevSheet?.cells,
        );
        const nextText = formatOfficeCellDisplay(
          afterSheet.cells[cellRef],
          afterSheet.cells,
        );
        const prevFormula = prevSheet?.cells[cellRef]?.formula ?? "";
        const nextFormula = afterSheet.cells[cellRef]?.formula ?? "";
        if (prevText !== nextText || prevFormula !== nextFormula) {
          touchedSheets.add(afterSheet.name);
          cellChanges.push({
            sheetId: afterSheet.id,
            sheetName: afterSheet.name,
            cell: cellRef,
            before: prevText || "(vazio)",
            after: nextText || "(vazio)",
          });
        }
      }
    }

    const sheetList = Array.from(touchedSheets);
    const summary =
      cellChanges.length === 0
        ? "Estrutura da planilha atualizada"
        : cellChanges.length === 1
          ? `1 célula mudou em ${sheetList[0] ?? "Planilha"}`
          : `${cellChanges.length} células mudaram${sheetList.length === 1 ? ` em ${sheetList[0]}` : ""}`;

    return { summary, cellChanges, docChanges: [] };
  }

  if (before.kind === "docx" && after.kind === "docx") {
    const beforeById = new Map(before.blocks.map((b) => [b.id, b.text]));
    const afterById = new Map(after.blocks.map((b) => [b.id, b.text]));
    const ids = new Set<string>([...beforeById.keys(), ...afterById.keys()]);
    const docChanges: OfficeDocDiff[] = [];
    for (const id of ids) {
      const prev = beforeById.get(id) ?? "";
      const next = afterById.get(id) ?? "";
      if (prev !== next) {
        docChanges.push({ blockId: id, before: prev, after: next });
      }
    }
    const summary =
      docChanges.length === 0
        ? "Formatação do documento atualizada"
        : docChanges.length === 1
          ? "1 trecho mudou no documento"
          : `${docChanges.length} trechos mudaram no documento`;
    return { summary, cellChanges: [], docChanges };
  }

  return { summary: "Documento atualizado", cellChanges: [], docChanges: [] };
}

export function extractMentions(text: string): string[] {
  const matches = new Set<string>();
  const regex = /(?:^|[\s(])@([a-zA-Z0-9._-]{2,48})/g;
  for (const match of text.matchAll(regex)) {
    matches.add(match[1]);
  }
  return Array.from(matches);
}
