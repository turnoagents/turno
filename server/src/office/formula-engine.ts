import {
  CellValueType,
  type ICellData,
  ICommandService,
  type IWorkbookData,
  LocaleType,
  Univer,
  UniverInstanceType,
} from "@univerjs/core";
import {
  FormulaExecutedStateType,
  FormulaExecuteStageType,
  SetFormulaCalculationNotificationMutation,
  SetFormulaCalculationResultMutation,
  SetFormulaCalculationStartMutation,
  UniverFormulaEnginePlugin,
} from "@univerjs/engine-formula";
import { UniverSheetsPlugin } from "@univerjs/sheets";
import { UniverSheetsFormulaPlugin } from "@univerjs/sheets-formula";
import {
  evaluateSheetFormula,
  formatOfficeCellDisplay,
  type OfficeWorkbookSnapshot,
  parseA1Cell,
} from "../../../shared/office.js";

const MAX_SERVER_FORMULA_CELLS = 50_000;
const DEFAULT_FORMULA_EVAL_TIMEOUT_MS = 5_000;
// Functions that require browser DOM/Image or external network requests must not execute headless.
const UNSAFE_SERVER_FORMULA_FN =
  /\b(?:IMAGE|WEBSERVICE|IMPORTXML|IMPORTHTML|IMPORTDATA)\s*\(/i;

export interface EvaluateWorkbookOptions {
  maxCells?: number;
  timeoutMs?: number;
}

function hasAnyFormula(snapshot: OfficeWorkbookSnapshot): boolean {
  for (const sheet of snapshot.sheets) {
    for (const cell of Object.values(sheet.cells)) {
      if (cell.formula?.trim().startsWith("=")) return true;
    }
  }
  return false;
}

function countWorkbookCells(snapshot: OfficeWorkbookSnapshot): number {
  let total = 0;
  for (const sheet of snapshot.sheets) {
    total += Object.keys(sheet.cells).length;
  }
  return total;
}

function snapshotToUniverData(snapshot: OfficeWorkbookSnapshot): IWorkbookData {
  const sheetOrder: string[] = [];
  const sheets: NonNullable<IWorkbookData["sheets"]> = {};

  for (const sheet of snapshot.sheets) {
    sheetOrder.push(sheet.id);
    const cellData: Record<number, Record<number, ICellData>> = {};
    let maxRow = Math.max(sheet.rowCount, 20);
    let maxCol = Math.max(sheet.colCount, 10);

    for (const [ref, cell] of Object.entries(sheet.cells)) {
      let parsed: ReturnType<typeof parseA1Cell>;
      try {
        parsed = parseA1Cell(ref);
      } catch {
        continue;
      }
      if (parsed.row + 1 > maxRow) maxRow = parsed.row + 1;
      if (parsed.col + 1 > maxCol) maxCol = parsed.col + 1;
      const rowBucket = cellData[parsed.row] ?? {};
      cellData[parsed.row] = rowBucket;

      if (cell.formula?.trim().startsWith("=")) {
        const trimmedFormula = cell.formula.trim();
        rowBucket[parsed.col] = UNSAFE_SERVER_FORMULA_FN.test(trimmedFormula)
          ? { f: "=NA()" }
          : {
              f: trimmedFormula,
              v:
                cell.value === null || cell.value === undefined
                  ? undefined
                  : cell.value,
            };
      } else if (typeof cell.value === "number") {
        rowBucket[parsed.col] = {
          v: cell.value,
          t: CellValueType.NUMBER,
        };
      } else if (typeof cell.value === "boolean") {
        rowBucket[parsed.col] = {
          v: cell.value ? 1 : 0,
          t: CellValueType.BOOLEAN,
        };
      } else if (typeof cell.value === "string") {
        rowBucket[parsed.col] = {
          v: cell.value,
          t: CellValueType.STRING,
        };
      } else {
        rowBucket[parsed.col] = { v: null };
      }
    }

    sheets[sheet.id] = {
      id: sheet.id,
      name: sheet.name,
      rowCount: maxRow,
      columnCount: maxCol,
      cellData,
    };
  }

  return {
    id: "turno-headless-wb",
    name: "TurnoWorkbook",
    appVersion: "1.6.3",
    locale: LocaleType.EN_US,
    styles: {},
    sheetOrder,
    sheets,
  };
}

function normalizeUniverCellValue(
  cell: ICellData | undefined | null,
): string | number | boolean | null {
  if (!cell || cell.v === undefined || cell.v === null) return null;
  if (cell.t === CellValueType.BOOLEAN) {
    return Boolean(cell.v);
  }
  if (typeof cell.v === "number") {
    if (!Number.isFinite(cell.v)) return "#NUM!";
    // Avoid floating point noise like 0.30000000000000004 while keeping precision.
    return Math.round(cell.v * 1e10) / 1e10;
  }
  if (typeof cell.v === "boolean" || typeof cell.v === "string") {
    return cell.v;
  }
  return String(cell.v);
}

/**
 * Evaluates all formulas across all sheets of an `OfficeWorkbookSnapshot` on the server
 * using headless Univer (`@univerjs/core`, `@univerjs/engine-formula`, `@univerjs/sheets`,
 * `@univerjs/sheets-formula`). Supports cross-sheet references, `#DIV/0!`, circular
 * references without hanging, and cell/time bounds.
 */
export async function evaluateWorkbookFormulas(
  snapshot: OfficeWorkbookSnapshot,
  options: EvaluateWorkbookOptions = {},
): Promise<OfficeWorkbookSnapshot> {
  const maxCells = options.maxCells ?? MAX_SERVER_FORMULA_CELLS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FORMULA_EVAL_TIMEOUT_MS;

  if (!hasAnyFormula(snapshot)) {
    for (const sheet of snapshot.sheets) {
      for (const [ref, cell] of Object.entries(sheet.cells)) {
        cell.formatted = formatOfficeCellDisplay(cell, sheet.cells);
        sheet.cells[ref] = cell;
      }
    }
    return snapshot;
  }

  if (countWorkbookCells(snapshot) > maxCells) {
    // Respect cell cap: fall back to lightweight evaluator for small formulas without OOMing.
    for (const sheet of snapshot.sheets) {
      for (const [ref, cell] of Object.entries(sheet.cells)) {
        if (cell.formula && cell.value === null) {
          cell.value = evaluateSheetFormula(cell.formula, sheet.cells);
        }
        cell.formatted = formatOfficeCellDisplay(cell, sheet.cells);
        sheet.cells[ref] = cell;
      }
    }
    return snapshot;
  }

  const univer = new Univer({ locale: LocaleType.EN_US });
  try {
    univer.registerPlugin(UniverFormulaEnginePlugin, {
      notExecuteFormula: false,
    });
    univer.registerPlugin(UniverSheetsPlugin);
    univer.registerPlugin(UniverSheetsFormulaPlugin, {
      notExecuteFormula: false,
    });

    const wbData = snapshotToUniverData(snapshot);
    const workbook = univer.createUnit(
      UniverInstanceType.UNIVER_SHEET,
      wbData,
    ) as unknown as {
      getSnapshot(): IWorkbookData;
    };

    const injector = (
      univer as unknown as {
        __getInjector(): {
          get<T>(token: unknown): T;
        };
      }
    ).__getInjector();

    const commandService = injector.get<{
      executeCommand(id: string, params?: unknown): Promise<boolean>;
      onCommandExecuted(
        listener: (command: { id: string; params?: unknown }) => void,
      ): { dispose(): void };
    }>(ICommandService);

    let resolveCalc: () => void = () => {};
    const calcDone = new Promise<void>((resolve) => {
      resolveCalc = resolve;
    });
    const doneSub = commandService.onCommandExecuted((cmd) => {
      if (cmd.id === SetFormulaCalculationResultMutation.id) {
        queueMicrotask(resolveCalc);
        return;
      }
      if (cmd.id !== SetFormulaCalculationNotificationMutation.id) return;
      const params = cmd.params as
        | {
            functionsExecutedState?: FormulaExecutedStateType;
            stageInfo?: { stage?: FormulaExecuteStageType };
          }
        | undefined;
      if (
        params?.functionsExecutedState === FormulaExecutedStateType.SUCCESS ||
        params?.functionsExecutedState ===
          FormulaExecutedStateType.STOP_EXECUTION ||
        params?.stageInfo?.stage === FormulaExecuteStageType.IDLE
      ) {
        queueMicrotask(resolveCalc);
      }
    });

    const calcPromise = (async () => {
      await commandService.executeCommand(
        SetFormulaCalculationStartMutation.id,
        { commands: [], forceCalculation: true },
      );
      await calcDone;
    })();

    const timeoutPromise = new Promise<"timeout">((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), timeoutMs);
      timer.unref?.();
    });

    await Promise.race([calcPromise, timeoutPromise]);
    doneSub.dispose();

    const evaluatedData = workbook.getSnapshot();

    for (const sheet of snapshot.sheets) {
      const evalSheet = evaluatedData.sheets?.[sheet.id];
      const cellData = evalSheet?.cellData;
      for (const [ref, cell] of Object.entries(sheet.cells)) {
        if (cell.formula?.trim().startsWith("=")) {
          try {
            const parsed = parseA1Cell(ref);
            const rawEvaluated = cellData?.[parsed.row]?.[parsed.col];
            const computed = normalizeUniverCellValue(rawEvaluated);
            if (computed !== null) {
              cell.value = computed;
            } else {
              cell.value = evaluateSheetFormula(cell.formula, sheet.cells);
            }
          } catch {
            // Keep existing value if ref cannot be parsed.
          }
        }
        cell.formatted = formatOfficeCellDisplay(cell, sheet.cells);
        sheet.cells[ref] = cell;
      }
    }

    return snapshot;
  } finally {
    try {
      univer.dispose();
    } catch {
      // Ignore disposal errors on timeout/cleanup.
    }
  }
}
