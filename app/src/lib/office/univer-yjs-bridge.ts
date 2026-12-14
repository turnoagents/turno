import type * as Y from "yjs";

/**
 * Matches `@univerjs/core` `CommandType` enum values without importing `@univerjs/core`
 * so the bridge remains lightweight and directly unit-testable outside DOM/Univer.
 */
const UNIVER_COMMAND_TYPE_MUTATION = 2;
const SET_RANGE_VALUES_MUTATION_ID = "sheet.mutation.set-range-values";
const BRIDGE_LOCAL_ORIGIN = "univer-yjs-bridge-local";

export interface UniverCommandInfo {
  id: string;
  type?: number;
  params?: Record<string, unknown>;
}

export interface UniverExecutionOptions {
  onlyLocal?: boolean;
  fromCollab?: boolean;
  [key: string]: unknown;
}

export interface UniverCommandServiceLike {
  onCommandExecuted(
    listener: (
      command: UniverCommandInfo,
      options?: UniverExecutionOptions,
    ) => void,
  ): { dispose(): void };
  executeCommand(
    id: string,
    params?: Record<string, unknown>,
    options?: UniverExecutionOptions,
  ): boolean | Promise<boolean>;
}

export interface YjsSheetCellRecord {
  sheetId?: string;
  sheetName: string;
  row: number;
  col: number;
  value: string | number | boolean | null;
  formula?: string;
  format?: Record<string, unknown>;
  actorId: string;
  ts: number;
}

export interface YjsSheetOpRecord {
  action: "add_sheet" | "rename_sheet" | "insert_rows";
  sheetId?: string;
  sheetName: string;
  newName?: string;
  atRow?: number;
  count?: number;
  rows?: unknown[][];
  actorId: string;
  ts: number;
}

export interface UniverYjsBridgeOptions {
  ydoc: Y.Doc;
  commandService: UniverCommandServiceLike;
  unitId: string;
  actorId: string;
  resolveSheetName: (subUnitId: string) => string;
  resolveSubUnitId: (sheetName: string) => string | undefined;
  isSheetLocked?: (sheetName: string) => boolean;
  onRemoteCellApplied?: (record: YjsSheetCellRecord) => void;
  onRemoteSheetOp?: (op: YjsSheetOpRecord) => void;
}

export interface UniverYjsBridgeHandle {
  dispose(): void;
}

interface UniverCellPayload {
  v?: string | number | boolean | null;
  f?: string | null;
}

function makeCellKey(sheetName: string, row: number, col: number): string {
  return `${sheetName}!R${row}C${col}`;
}

/**
 * Bidirectional bridge between Univer's `ICommandService` and a shared `Y.Doc`.
 *
 * Guarantees:
 * - Only `CommandType.MUTATION` (2) commands are forwarded to Yjs — local UI/selection
 *   operations (`CommandType.OPERATION = 1`, `CommandType.COMMAND = 0`) are ignored.
 * - Remote mutations from Yjs are applied to Univer with `{ onlyLocal: true, fromCollab: true }`
 *   and an in-flight guard so they NEVER echo back into Yjs.
 * - Different cells live under independent keys (`${sheetName}!R${row}C${col}`) in `Y.Map`
 *   so concurrent edits on different cells never interfere.
 * - Same-cell concurrent edits resolve deterministically via Yjs LWW (`Y.Map`).
 * - Locked tabs (`isSheetLocked`) block outbound local mutations.
 */
export function attachUniverYjsBridge(
  options: UniverYjsBridgeOptions,
): UniverYjsBridgeHandle {
  const {
    ydoc,
    commandService,
    unitId,
    actorId,
    resolveSheetName,
    resolveSubUnitId,
    isSheetLocked,
    onRemoteCellApplied,
    onRemoteSheetOp,
  } = options;

  const cellsMap = ydoc.getMap<YjsSheetCellRecord>("sheet_cells");
  const opsArray = ydoc.getArray<YjsSheetOpRecord>("sheet_ops");
  let applyingRemote = false;

  const commandDisposable = commandService.onCommandExecuted(
    (command, execOptions) => {
      // Never echo remote/collab-originated commands back to Yjs.
      if (applyingRemote || execOptions?.fromCollab || execOptions?.onlyLocal) {
        return;
      }
      // Strictly forward ONLY MUTATION commands (ignore selection, scroll, UI ops).
      if (command.type !== UNIVER_COMMAND_TYPE_MUTATION) {
        return;
      }
      if (command.id !== SET_RANGE_VALUES_MUTATION_ID) {
        return;
      }

      const params = command.params as
        | {
            unitId?: string;
            subUnitId?: string;
            cellValue?: Record<
              string,
              Record<string, UniverCellPayload | null>
            >;
          }
        | undefined;
      if (!params?.cellValue || !params.subUnitId) return;
      if (params.unitId && params.unitId !== unitId) return;

      const sheetName = resolveSheetName(params.subUnitId);
      if (isSheetLocked?.(sheetName)) {
        return;
      }

      const ts = Date.now();
      ydoc.transact(() => {
        for (const [rowKey, cols] of Object.entries(params.cellValue ?? {})) {
          const row = Number(rowKey);
          if (!Number.isInteger(row) || row < 0 || !cols) continue;
          for (const [colKey, cellData] of Object.entries(cols)) {
            const col = Number(colKey);
            if (!Number.isInteger(col) || col < 0) continue;
            const record: YjsSheetCellRecord = {
              sheetId: params.subUnitId,
              sheetName,
              row,
              col,
              value: cellData?.v ?? null,
              ...(cellData?.f ? { formula: cellData.f } : {}),
              actorId,
              ts,
            };
            cellsMap.set(makeCellKey(sheetName, row, col), record);
          }
        }
      }, BRIDGE_LOCAL_ORIGIN);
    },
  );

  const applyRecords = (keys: Iterable<string>) => {
    const groupedBySubUnit = new Map<
      string,
      {
        cellValue: Record<number, Record<number, UniverCellPayload>>;
        records: YjsSheetCellRecord[];
      }
    >();

    for (const key of keys) {
      const record = cellsMap.get(key);
      if (!record) continue;
      const subUnitId =
        resolveSubUnitId(record.sheetName) ?? record.sheetId ?? "";
      if (!subUnitId) continue;

      let bucket = groupedBySubUnit.get(subUnitId);
      if (!bucket) {
        bucket = { cellValue: {}, records: [] };
        groupedBySubUnit.set(subUnitId, bucket);
      }
      if (!bucket.cellValue[record.row]) {
        bucket.cellValue[record.row] = {};
      }
      bucket.cellValue[record.row]![record.col] = {
        v: record.value,
        ...(record.formula ? { f: record.formula } : { f: null }),
      };
      bucket.records.push(record);
    }

    if (groupedBySubUnit.size === 0) return;

    applyingRemote = true;
    try {
      for (const [subUnitId, bucket] of groupedBySubUnit.entries()) {
        void commandService.executeCommand(
          SET_RANGE_VALUES_MUTATION_ID,
          {
            unitId,
            subUnitId,
            cellValue: bucket.cellValue,
          },
          { onlyLocal: true, fromCollab: true },
        );
        for (const rec of bucket.records) {
          onRemoteCellApplied?.(rec);
        }
      }
    } finally {
      applyingRemote = false;
    }
  };

  const handleRemoteCells = (event: Y.YMapEvent<YjsSheetCellRecord>) => {
    if (event.transaction.origin === BRIDGE_LOCAL_ORIGIN) return;
    applyRecords(event.keysChanged);
  };

  const handleRemoteOps = (event: Y.YArrayEvent<YjsSheetOpRecord>) => {
    if (event.transaction.origin === BRIDGE_LOCAL_ORIGIN) return;
    for (const delta of event.changes.delta) {
      if (Array.isArray(delta.insert)) {
        for (const item of delta.insert as YjsSheetOpRecord[]) {
          onRemoteSheetOp?.(item);
        }
      }
    }
  };

  // Cells edited live before this grid opened are already in the room: lay them
  // over the saved file first, then follow new edits.
  applyRecords(Array.from(cellsMap.keys()));
  cellsMap.observe(handleRemoteCells);
  opsArray.observe(handleRemoteOps);

  return {
    dispose() {
      commandDisposable.dispose();
      cellsMap.unobserve(handleRemoteCells);
      opsArray.unobserve(handleRemoteOps);
    },
  };
}
