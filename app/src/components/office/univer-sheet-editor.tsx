// Univer CSS is imported ONLY inside this lazy chunk so main app CSS stays untouched.
import "@univerjs/design/lib/index.css";
import "@univerjs/ui/lib/index.css";
import "@univerjs/docs-ui/lib/index.css";
import "@univerjs/sheets-ui/lib/index.css";
import "@univerjs/sheets-formula-ui/lib/index.css";
import "@univerjs/sheets-numfmt-ui/lib/index.css";
import "@univerjs/sheets-sort-ui/lib/index.css";
import "@univerjs/sheets-filter-ui/lib/index.css";
import "@univerjs/sheets/facade";
import "@univerjs/sheets-ui/facade";

import type { OfficeSheetChart } from "@openbot/shared/office";
import {
  IconAlignCenter,
  IconAlignLeft,
  IconAlignRight,
  IconArrowBackUp,
  IconArrowForwardUp,
  IconBold,
  IconBorderAll,
  IconChartBar,
  IconChartLine,
  IconChartPie,
  IconCheck,
  IconFilter,
  IconItalic,
  IconLayoutGrid,
  IconMathFunction,
  IconMessageQuestion,
  IconPaint,
  IconPencil,
  IconPercentage,
  IconPlus,
  IconSnowflake,
  IconSortAscending,
  IconStrikethrough,
  IconTrash,
} from "@tabler/icons-react";
import {
  BorderStyleTypes,
  BorderType,
  HorizontalAlign,
  ICommandService,
  type IWorkbookData,
  LocaleType,
  mergeLocales,
  Univer,
  UniverInstanceType,
  VerticalAlign,
} from "@univerjs/core";
import { FUniver } from "@univerjs/core/facade";
import DesignEnUS from "@univerjs/design/locale/en-US";
import DesignPtBR from "@univerjs/design/locale/pt-BR";
import { UniverDocsPlugin } from "@univerjs/docs";
import { UniverDocsUIPlugin } from "@univerjs/docs-ui";
import DocsUIEnUS from "@univerjs/docs-ui/locale/en-US";
import DocsUIPtBR from "@univerjs/docs-ui/locale/pt-BR";
import { UniverFormulaEnginePlugin } from "@univerjs/engine-formula";
import { UniverRenderEnginePlugin } from "@univerjs/engine-render";
import { UniverSheetsPlugin } from "@univerjs/sheets";
import { UniverSheetsFilterPlugin } from "@univerjs/sheets-filter";
import { UniverSheetsFilterUIPlugin } from "@univerjs/sheets-filter-ui";
import SheetsFilterUIEnUS from "@univerjs/sheets-filter-ui/locale/en-US";
import SheetsFilterUIPtBR from "@univerjs/sheets-filter-ui/locale/pt-BR";
import { UniverSheetsFormulaPlugin } from "@univerjs/sheets-formula";
import { UniverSheetsFormulaUIPlugin } from "@univerjs/sheets-formula-ui";
import SheetsFormulaUIEnUS from "@univerjs/sheets-formula-ui/locale/en-US";
import SheetsFormulaUIPtBR from "@univerjs/sheets-formula-ui/locale/pt-BR";
import { UniverSheetsNumfmtPlugin } from "@univerjs/sheets-numfmt";
import { UniverSheetsNumfmtUIPlugin } from "@univerjs/sheets-numfmt-ui";
import SheetsNumfmtUIEnUS from "@univerjs/sheets-numfmt-ui/locale/en-US";
import SheetsNumfmtUIPtBR from "@univerjs/sheets-numfmt-ui/locale/pt-BR";
import { UniverSheetsSortPlugin } from "@univerjs/sheets-sort";
import { UniverSheetsSortUIPlugin } from "@univerjs/sheets-sort-ui";
import SheetsSortUIEnUS from "@univerjs/sheets-sort-ui/locale/en-US";
import SheetsSortUIPtBR from "@univerjs/sheets-sort-ui/locale/pt-BR";
import { UniverSheetsUIPlugin } from "@univerjs/sheets-ui";
import SheetsUIEnUS from "@univerjs/sheets-ui/locale/en-US";
import SheetsUIPtBR from "@univerjs/sheets-ui/locale/pt-BR";
import { defaultTheme } from "@univerjs/themes";
import { UniverUIPlugin } from "@univerjs/ui";
import UIEnUS from "@univerjs/ui/locale/en-US";
import UIPtBR from "@univerjs/ui/locale/pt-BR";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { buildSheetChartData } from "@/lib/office/sheet-chart";
import {
  applyUniverMutationToSheets,
  hydrateUniverSheetStyleAndLayout,
} from "@/lib/office/univer-sheet-sync";
import {
  attachUniverYjsBridge,
  type UniverCommandServiceLike,
} from "@/lib/office/univer-yjs-bridge";
import {
  columnIndexToLetter,
  type OfficeDiffEntry,
  type OfficeSheet,
  type OfficeSheetLock,
  type OfficeSpreadsheetSnapshot,
} from "@/lib/office/view";
import type { OfficeYjsProvider } from "@/lib/office/yjs-provider";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

export interface UniverSheetEditorProps {
  docId: string;
  snapshot: OfficeSpreadsheetSnapshot;
  provider: OfficeYjsProvider | null;
  readOnly: boolean;
  fullScreen?: boolean;
  locks: OfficeSheetLock[];
  currentUserId?: string;
  showDiffs?: boolean;
  diffs?: OfficeDiffEntry[];
  diffMeta?: { actorName: string; createdAt: string } | null;
  /** Shown under the formula bar while the last version's changes are on. */
  changesBanner?: ReactNode;
  onChange: (
    next: OfficeSpreadsheetSnapshot,
    summary: string,
    diffs: OfficeDiffEntry[],
  ) => void;
  onSelectSheet?: (sheetName: string) => void;
  onAskAgent?: (selectionRef: string, sheetName: string) => void;
  onTargetedEdit?: (selection: {
    sheetId: string;
    sheetName: string;
    range: string;
    selectedText: string;
  }) => void;
  onRequestTurn?: (sheetName: string) => void;
}

const CHART_COLORS = ["#0284C7", "#10B981", "#F59E0B", "#8B5CF6", "#EF4444"];

/**
 * Figma grid cell text: Inter 13px (Univer sizes fonts in points), centred in
 * the 28px row with 8px on each side.
 */
const TURNO_CELL_STYLE = {
  ff: "Inter Variable",
  fs: 10,
  vt: VerticalAlign.MIDDLE,
  pd: { l: 8, r: 8 },
};

/**
 * Figma selects cells with a neutral ink outline, not Univer's blue: the
 * selection reads `primary.600`. Univer's dark mode inverts canvas colours,
 * so one dark ink becomes the light outline of the dark frame.
 */
const TURNO_UNIVER_THEME: typeof defaultTheme = {
  ...defaultTheme,
  primary: { ...defaultTheme.primary, 600: "#1F1F1F" },
};

function buildUniverWorkbookData(
  docId: string,
  snapshot: OfficeSpreadsheetSnapshot,
  locale: LocaleType,
): Partial<IWorkbookData> {
  const sheetsInput: OfficeSheet[] =
    snapshot.sheets.length > 0
      ? snapshot.sheets
      : [{ name: "Planilha1", rows: [["", "", ""]] }];

  const sheetOrder: string[] = [];
  const sheets: Record<string, Record<string, unknown>> = {};

  sheetsInput.forEach((sheet, idx) => {
    const subUnitId = `sheet-${idx + 1}`;
    sheetOrder.push(subUnitId);

    const cellData: Record<
      number,
      Record<number, Record<string, unknown>>
    > = {};
    let maxCol = 12;

    sheet.rows.forEach((row, r) => {
      if (row.length > maxCol) maxCol = row.length;
      row.forEach((raw, c) => {
        if (raw === undefined || raw === "") return;
        const rowMap = cellData[r] ?? {};
        cellData[r] = rowMap;
        if (raw.startsWith("=")) {
          rowMap[c] = { f: raw };
        } else if (/^-?\d+(\.\d+)?$/.test(raw.trim())) {
          rowMap[c] = { v: Number(raw.trim()) };
        } else {
          rowMap[c] = { v: raw };
        }
      });
    });

    const hydratedLayout = hydrateUniverSheetStyleAndLayout(sheet, cellData);

    sheets[subUnitId] = {
      id: subUnitId,
      name: sheet.name,
      rowCount: Math.max(sheet.rows.length + 20, 60),
      columnCount: Math.max(maxCol + 6, 20),
      defaultRowHeight: 28,
      defaultColumnWidth: 120,
      rowHeader: { width: 36 },
      columnHeader: { height: 24 },
      defaultStyle: TURNO_CELL_STYLE,
      cellData,
      ...hydratedLayout,
    };
  });

  return {
    id: docId,
    name: docId,
    appVersion: "1.6.3",
    locale,
    styles: {},
    defaultStyle: TURNO_CELL_STYLE,
    sheetOrder,
    sheets: sheets as IWorkbookData["sheets"],
  };
}

/**
 * Collaborative spreadsheet editor built on Univer 1.6.3 open-source minimal plugins ONLY
 * (Apache-2.0 — zero `@univerjs/presets`, zero `@univerjs-pro/*`).
 *
 * - Loaded strictly via dynamic `import()` in its own Vite chunk.
 * - Univer CSS is imported ONLY inside this module.
 * - Bridges `ICommandService` (`CommandType.MUTATION` only) ↔ shared `Y.Doc` via `attachUniverYjsBridge`.
 * - Enforces per-tab locks (`office_sheet_locks`) and Turno light/dark tokens.
 */
export default function UniverSheetEditor({
  docId,
  snapshot,
  provider,
  readOnly,
  fullScreen = false,
  locks,
  currentUserId,
  showDiffs = false,
  changesBanner,
  diffs = [],
  diffMeta = null,
  onChange,
  onSelectSheet,
  onAskAgent,
  onTargetedEdit,
  onRequestTurn: _onRequestTurn,
}: UniverSheetEditorProps) {
  const { t, i18n } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const locksRef = useRef(locks);
  locksRef.current = locks;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSelectSheetRef = useRef(onSelectSheet);
  onSelectSheetRef.current = onSelectSheet;

  const [activeSheetName, setActiveSheetName] = useState(
    snapshot.sheets[0]?.name ?? "Planilha1",
  );
  const activeSheetNameRef = useRef(activeSheetName);
  /** Bumps each time a grid is built, so effects can reach the new one. */
  const [apiGeneration, setApiGeneration] = useState(0);
  const [hoveredDiff, setHoveredDiff] = useState<{
    location: string;
    before?: string;
    x: number;
    y: number;
  } | null>(null);

  const activeDiffsByCell = useMemo(() => {
    const map = new Map<string, OfficeDiffEntry>();
    if (!showDiffs) return map;
    for (const d of diffs) {
      if (
        (!d.sheetName || d.sheetName === activeSheetName) &&
        /^[A-Z]{1,3}[0-9]{1,7}$/.test(d.location)
      ) {
        map.set(d.location, d);
      }
    }
    return map;
  }, [showDiffs, diffs, activeSheetName]);

  // "See changes": tint the cells changed in the selected version on this tab.
  // A highlight is drawn over the grid, never written into the file.
  useEffect(() => {
    const workbook = apiRef.current?.getActiveWorkbook();
    if (!showDiffs || !workbook || apiGeneration === 0) {
      setHoveredDiff(null);
      return;
    }
    const sheet = workbook.getSheetByName(activeSheetName);
    if (!sheet) return;
    const marks = Array.from(activeDiffsByCell.values())
      .slice(0, 500)
      .map((d) =>
        sheet.getRange(d.location).highlight({
          fill: "rgba(16, 185, 129, 0.16)",
          stroke: "rgba(16, 185, 129, 0)",
          strokeWidth: 0,
          widgets: {},
        }),
      );

    // Hover tooltip on highlighted cells showing previous value + author + time
    const api = apiRef.current;
    const eventName = api?.Event?.CellPointerMove;
    const hoverSub =
      api && eventName
        ? api.addEvent(eventName, (params) => {
            const row = params?.row;
            const col = params?.column;
            if (typeof row !== "number" || typeof col !== "number") {
              setHoveredDiff(null);
              return;
            }
            const loc = `${columnIndexToLetter(col)}${row + 1}`;
            const hit = activeDiffsByCell.get(loc);
            if (!hit) {
              setHoveredDiff(null);
              return;
            }
            const rect = containerRef.current?.getBoundingClientRect();
            const rawEvt = params as unknown as {
              event?: { clientX?: number; clientY?: number };
            };
            const clientX = rawEvt.event?.clientX;
            const clientY = rawEvt.event?.clientY;
            const x =
              rect && typeof clientX === "number"
                ? Math.max(12, Math.min(clientX - rect.left, rect.width - 260))
                : 24;
            const y =
              rect && typeof clientY === "number"
                ? Math.max(12, clientY - rect.top - 40)
                : 24;
            setHoveredDiff({ location: loc, before: hit.before, x, y });
          })
        : null;

    return () => {
      hoverSub?.dispose();
      setHoveredDiff(null);
      for (const mark of marks) mark.dispose();
    };
  }, [showDiffs, activeDiffsByCell, activeSheetName, apiGeneration]);
  activeSheetNameRef.current = activeSheetName;
  const apiRef = useRef<FUniver | null>(null);
  const commandRef = useRef<UniverCommandServiceLike | null>(null);
  const [cellRef, setCellRef] = useState("A1");
  const [formulaDraft, setFormulaDraft] = useState("");
  /** The person changed the formula bar and has not committed it yet. */
  const formulaDirtyRef = useRef(false);
  const [selectionSum, setSelectionSum] = useState<number | null>(null);
  const [sheetTabs, setSheetTabs] = useState<string[]>(
    snapshot.sheets.length > 0
      ? snapshot.sheets.map((sheet) => sheet.name)
      : ["Planilha1"],
  );
  const [alignment, setAlignment] = useState<HorizontalAlign>(
    HorizontalAlign.LEFT,
  );

  const isDark =
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark");

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const locale = i18n.language?.toLowerCase().startsWith("pt")
      ? LocaleType.PT_BR
      : LocaleType.EN_US;

    const univer = new Univer({
      locale,
      darkMode: isDark,
      theme: TURNO_UNIVER_THEME,
      locales: {
        [LocaleType.PT_BR]: mergeLocales(
          DesignPtBR,
          UIPtBR,
          DocsUIPtBR,
          SheetsUIPtBR,
          SheetsFormulaUIPtBR,
          SheetsNumfmtUIPtBR,
          SheetsSortUIPtBR,
          SheetsFilterUIPtBR,
        ),
        [LocaleType.EN_US]: mergeLocales(
          DesignEnUS,
          UIEnUS,
          DocsUIEnUS,
          SheetsUIEnUS,
          SheetsFormulaUIEnUS,
          SheetsNumfmtUIEnUS,
          SheetsSortUIEnUS,
          SheetsFilterUIEnUS,
        ),
      },
    });

    // Minimal open-source plugin registration ONLY (no all-inclusive presets).
    univer.registerPlugin(UniverRenderEnginePlugin);
    univer.registerPlugin(UniverFormulaEnginePlugin);
    // Turno draws its own toolbar, formula bar and tab bar (Figma); Univer keeps only the grid.
    univer.registerPlugin(UniverUIPlugin, {
      container,
      header: false,
      toolbar: false,
      footer: false,
      contextMenu: !readOnly,
    });
    univer.registerPlugin(UniverDocsPlugin);
    univer.registerPlugin(UniverDocsUIPlugin);
    univer.registerPlugin(UniverSheetsPlugin);
    univer.registerPlugin(UniverSheetsUIPlugin, { formulaBar: false });
    univer.registerPlugin(UniverSheetsFormulaPlugin);
    univer.registerPlugin(UniverSheetsFormulaUIPlugin);
    univer.registerPlugin(UniverSheetsNumfmtPlugin);
    univer.registerPlugin(UniverSheetsNumfmtUIPlugin);
    univer.registerPlugin(UniverSheetsSortPlugin);
    univer.registerPlugin(UniverSheetsSortUIPlugin);
    univer.registerPlugin(UniverSheetsFilterPlugin);
    univer.registerPlugin(UniverSheetsFilterUIPlugin);

    const workbookData = buildUniverWorkbookData(
      docId,
      snapshotRef.current,
      locale,
    );
    univer.createUnit(UniverInstanceType.UNIVER_SHEET, workbookData);

    const subUnitToName = new Map<string, string>();
    const nameToSubUnit = new Map<string, string>();
    (snapshotRef.current.sheets.length > 0
      ? snapshotRef.current.sheets
      : [{ name: "Planilha1", rows: [] }]
    ).forEach((s, idx) => {
      const id = `sheet-${idx + 1}`;
      subUnitToName.set(id, s.name);
      nameToSubUnit.set(s.name, id);
    });

    const commandService = univer
      .__getInjector()
      .get(ICommandService) as unknown as UniverCommandServiceLike;
    commandRef.current = commandService;
    const api = FUniver.newAPI(univer);
    apiRef.current = api;
    setApiGeneration((n) => n + 1);

    // Formula bar, tab bar and sum follow the grid: re-read after any command, once per frame.
    let frame = 0;
    const refreshChrome = () => {
      frame = 0;
      const workbook = api.getActiveWorkbook();
      if (!workbook) return;
      setSheetTabs(workbook.getSheets().map((sheet) => sheet.getSheetName()));
      const range = workbook.getActiveSheet().getSelection()?.getActiveRange();
      if (!range) return;
      setCellRef(range.getA1Notation());
      // getFormula/getValue answer for the top-left cell of the range.
      const formula = range.getFormula();
      const value = range.getValue();
      // Someone else's edit must not wipe what the person is typing here.
      if (!formulaDirtyRef.current) {
        setFormulaDraft(
          formula ||
            (value === null || value === undefined ? "" : String(value)),
        );
      }
      let total = 0;
      let numbers = 0;
      for (const row of range.getValues()) {
        for (const cell of row) {
          if (typeof cell === "number") {
            total += cell;
            numbers += 1;
          }
        }
      }
      setSelectionSum(numbers > 1 ? total : null);
    };
    const chromeWatcher = commandService.onCommandExecuted(() => {
      if (!frame) frame = requestAnimationFrame(refreshChrome);
    });

    // Track active tab switches and persist local cell mutations into Turno version snapshots.
    const localWatcher = commandService.onCommandExecuted((cmd, opts) => {
      if (cmd.id === "sheet.operation.set-worksheet-active") {
        const subId = String(cmd.params?.subUnitId ?? "");
        const name = subUnitToName.get(subId);
        if (name) {
          setActiveSheetName(name);
          onSelectSheetRef.current?.(name);
        }
        return;
      }
      if (opts?.fromCollab || opts?.onlyLocal || readOnly) return;
      const subId = String(cmd.params?.subUnitId ?? "");
      const sheetName = subUnitToName.get(subId) ?? activeSheetNameRef.current;
      const lockedByOther = locksRef.current.some(
        (l) => l.sheetName === sheetName && l.holderUserId !== currentUserId,
      );
      if (lockedByOther) return;

      const result = applyUniverMutationToSheets(
        snapshotRef.current.sheets,
        sheetName,
        cmd,
        (styleId) => {
          const saved = api.getActiveWorkbook()?.save();
          const styles = saved?.styles as
            | Record<string, Record<string, unknown>>
            | undefined;
          return styles?.[styleId];
        },
      );
      if (result.changed) {
        onChangeRef.current(
          { ...snapshotRef.current, sheets: result.sheets },
          result.summary,
          result.diffs,
        );
      }
    });

    const bridge = provider
      ? attachUniverYjsBridge({
          ydoc: provider.doc,
          commandService,
          unitId: docId,
          actorId: currentUserId ?? "local",
          resolveSheetName: (subUnitId) =>
            subUnitToName.get(subUnitId) ?? activeSheetNameRef.current,
          resolveSubUnitId: (sheetName) =>
            nameToSubUnit.get(sheetName) ?? "sheet-1",
          isSheetLocked: (sheetName) =>
            readOnly ||
            locksRef.current.some(
              (l) =>
                l.sheetName === sheetName && l.holderUserId !== currentUserId,
            ),
        })
      : null;

    return () => {
      if (frame) cancelAnimationFrame(frame);
      chromeWatcher.dispose();
      apiRef.current = null;
      commandRef.current = null;
      bridge?.dispose();
      localWatcher.dispose();
      univer.dispose();
    };
  }, [docId, provider, readOnly, isDark, i18n.language, currentUserId]);

  const run = (id: string, params?: Record<string, unknown>) => {
    if (readOnly) return;
    void commandRef.current?.executeCommand(id, params);
  };
  const activeRange = () =>
    apiRef.current
      ?.getActiveWorkbook()
      ?.getActiveSheet()
      .getSelection()
      ?.getActiveRange() ?? null;
  const nextAlignment =
    alignment === HorizontalAlign.LEFT
      ? HorizontalAlign.CENTER
      : alignment === HorizontalAlign.CENTER
        ? HorizontalAlign.RIGHT
        : HorizontalAlign.LEFT;
  const AlignIcon =
    alignment === HorizontalAlign.CENTER
      ? IconAlignCenter
      : alignment === HorizontalAlign.RIGHT
        ? IconAlignRight
        : IconAlignLeft;
  const commitFormula = () => {
    if (!formulaDirtyRef.current) return;
    formulaDirtyRef.current = false;
    const range = activeRange();
    if (!range || readOnly) return;
    const text = formulaDraft.trim();
    if (text.startsWith("=")) range.setFormula(text);
    else range.setValue(text);
  };
  const addSheet = () => {
    const workbook = apiRef.current?.getActiveWorkbook();
    if (!workbook || readOnly) return;
    const sheet = workbook.insertSheet();
    sheet.activate();
    const name = sheet.getSheetName();
    onChangeRef.current(
      {
        ...snapshotRef.current,
        sheets: [...snapshotRef.current.sheets, { name, rows: [] }],
      },
      t("Tab {{name}} added", { name }),
      [],
    );
  };

  const activeSheetObj =
    snapshot.sheets.find((s) => s.name === activeSheetName) ??
    snapshot.sheets[0];

  const applyFreeze = (rows: number, cols: number) => {
    if (readOnly) return;
    const ws = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    if (ws) {
      ws.setFrozenRows(rows);
      ws.setFrozenColumns(cols);
    }
    const nextSheets = snapshotRef.current.sheets.map((s) =>
      s.name === activeSheetName
        ? { ...s, frozenRows: rows, frozenCols: cols }
        : s,
    );
    onChangeRef.current(
      { ...snapshotRef.current, sheets: nextSheets },
      rows > 0 || cols > 0 ? t("Freeze panes updated") : t("Panes unfrozen"),
      [],
    );
  };

  const handleMergeCells = () => {
    if (readOnly) return;
    const range = activeRange();
    if (!range) return;
    range.merge();
  };

  const handleUnmergeCells = () => {
    if (readOnly) return;
    const range = activeRange();
    if (!range) return;
    range.breakApart();
  };

  const resolveDefaultChartRange = (sheet: OfficeSheet | undefined): string => {
    if (cellRef.includes(":")) return cellRef;
    if (!sheet) return "A1:B5";
    let maxRow = 0;
    let maxCol = 0;
    sheet.rows.forEach((row, r) => {
      row.forEach((val, c) => {
        if (val !== "" && val !== undefined) {
          if (r > maxRow) maxRow = r;
          if (c > maxCol) maxCol = c;
        }
      });
    });
    if (maxRow === 0 && maxCol === 0) return "A1:B5";
    return `A1:${columnIndexToLetter(Math.max(1, maxCol))}${Math.max(2, maxRow + 1)}`;
  };

  const insertChart = (type: OfficeSheetChart["type"]) => {
    if (readOnly || !activeSheetObj) return;
    const dataRange = resolveDefaultChartRange(activeSheetObj);
    const label =
      type === "bar"
        ? t("Bar chart")
        : type === "line"
          ? t("Line chart")
          : t("Pie chart");
    const newChart: OfficeSheetChart = {
      id: `chart-${Date.now().toString(36)}`,
      type,
      title: `${label} (${dataRange})`,
      dataRange,
    };
    const nextSheets = snapshotRef.current.sheets.map((s) =>
      s.name === activeSheetName
        ? { ...s, charts: [...(s.charts ?? []), newChart] }
        : s,
    );
    onChangeRef.current(
      { ...snapshotRef.current, sheets: nextSheets },
      t("Chart added to {{sheet}}", { sheet: activeSheetName }),
      [],
    );
  };

  const removeChart = (chartId: string) => {
    if (readOnly) return;
    const nextSheets = snapshotRef.current.sheets.map((s) =>
      s.name === activeSheetName
        ? { ...s, charts: (s.charts ?? []).filter((c) => c.id !== chartId) }
        : s,
    );
    onChangeRef.current(
      { ...snapshotRef.current, sheets: nextSheets },
      t("Chart removed from {{sheet}}", { sheet: activeSheetName }),
      [],
    );
  };

  const handleOpenTargetedEdit = () => {
    if (!onTargetedEdit || readOnly) return;
    const range = activeRange();
    const values = range?.getValues() ?? [];
    const selectedText = values
      .map((row) =>
        row
          .map((v) => (v === null || v === undefined ? "" : String(v)))
          .join("\t"),
      )
      .join("\n")
      .trim();
    onTargetedEdit({
      sheetId: activeSheetObj?.id ?? "sheet-1",
      sheetName: activeSheetName,
      range: cellRef,
      selectedText: selectedText || formulaDraft,
    });
  };

  const numberFormat = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 2,
  });

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-card"
      data-slot="office-sheet-editor"
    >
      {/* Univer grid in Turno tokens (no third-party chrome is shown) */}
      <style>{`
        .turno-univer-host .univer-workbench-container,
        .turno-univer-host .univer-workbench-layout {
          background-color: var(--bg-canvas);
          color: var(--text-default);
          font-family: inherit;
        }
      `}</style>

      {/* Figma "Barra de ferramentas": h40, p 0/10, gap 2, 28px buttons */}
      <div
        className="flex h-10 shrink-0 items-center gap-0.5 overflow-x-auto border-border border-b px-2.5"
        data-slot="office-sheet-toolbar"
      >
        <SheetToolBtn
          disabled={readOnly}
          label={t("Undo")}
          onClick={() => run("univer.command.undo")}
        >
          <IconArrowBackUp aria-hidden="true" className="size-4" />
        </SheetToolBtn>
        <SheetToolBtn
          disabled={readOnly}
          label={t("Redo")}
          onClick={() => run("univer.command.redo")}
        >
          <IconArrowForwardUp aria-hidden="true" className="size-4" />
        </SheetToolBtn>
        <SheetToolSep />
        <SheetToolBtn
          disabled={readOnly}
          label={t("Bold")}
          onClick={() => run("sheet.command.set-range-bold")}
        >
          <IconBold aria-hidden="true" className="size-4" />
        </SheetToolBtn>
        <SheetToolBtn
          disabled={readOnly}
          label={t("Italic")}
          onClick={() => run("sheet.command.set-range-italic")}
        >
          <IconItalic aria-hidden="true" className="size-4" />
        </SheetToolBtn>
        <SheetToolBtn
          disabled={readOnly}
          label={t("Strikethrough")}
          onClick={() => run("sheet.command.set-range-stroke")}
        >
          <IconStrikethrough aria-hidden="true" className="size-4" />
        </SheetToolBtn>
        <SheetToolSep />
        <SheetToolBtn
          disabled={readOnly}
          label={t("Currency")}
          onClick={() => run("sheet.command.numfmt.set.currency")}
        >
          <span className="font-semibold text-xs">R$</span>
        </SheetToolBtn>
        <SheetToolBtn
          disabled={readOnly}
          label={t("Percentage")}
          onClick={() => run("sheet.command.numfmt.set.percent")}
        >
          <IconPercentage aria-hidden="true" className="size-4" />
        </SheetToolBtn>
        <SheetToolSep />
        <SheetToolBtn
          disabled={readOnly}
          label={t("Align")}
          onClick={() => {
            run("sheet.command.set-horizontal-text-align", {
              value: nextAlignment,
            });
            setAlignment(nextAlignment);
          }}
        >
          <AlignIcon aria-hidden="true" className="size-4" />
        </SheetToolBtn>
        <SheetToolBtn
          disabled={readOnly}
          label={t("Borders")}
          onClick={() =>
            activeRange()?.setBorder(
              BorderType.ALL,
              BorderStyleTypes.THIN,
              getComputedStyle(document.documentElement)
                .getPropertyValue("--border-strong")
                .trim() || "#c8c8c8",
            )
          }
        >
          <IconBorderAll aria-hidden="true" className="size-4" />
        </SheetToolBtn>
        <SheetToolBtn
          disabled={readOnly}
          label={t("Fill color")}
          onClick={() =>
            run("sheet.command.set-background-color", { value: "#fff3c4" })
          }
        >
          <IconPaint aria-hidden="true" className="size-4" />
        </SheetToolBtn>
        <SheetToolSep />
        <SheetToolBtn
          disabled={readOnly}
          label={t("Sort ascending")}
          onClick={() => run("sheet.command.sort-range-asc")}
        >
          <IconSortAscending aria-hidden="true" className="size-4" />
        </SheetToolBtn>
        <SheetToolBtn
          disabled={readOnly}
          label={t("Filter")}
          onClick={() => run("sheet.command.smart-toggle-filter")}
        >
          <IconFilter aria-hidden="true" className="size-4" />
        </SheetToolBtn>
        <SheetToolSep />
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={readOnly}
            render={
              <button
                aria-label={t("Freeze panes")}
                aria-pressed={
                  (activeSheetObj?.frozenRows ?? 0) > 0 ||
                  (activeSheetObj?.frozenCols ?? 0) > 0
                }
                className={cn(
                  "grid size-7 shrink-0 place-items-center rounded-md text-(--text-default) hover:bg-muted hover:text-foreground disabled:opacity-40",
                  ((activeSheetObj?.frozenRows ?? 0) > 0 ||
                    (activeSheetObj?.frozenCols ?? 0) > 0) &&
                    "bg-muted text-foreground",
                )}
                data-slot="office-sheet-freeze-btn"
                title={t("Freeze panes")}
                type="button"
              />
            }
          >
            <IconSnowflake aria-hidden="true" className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem
              onClick={() => applyFreeze(1, activeSheetObj?.frozenCols ?? 0)}
            >
              <span className="flex-1">{t("Freeze first row")}</span>
              {(activeSheetObj?.frozenRows ?? 0) > 0 ? (
                <IconCheck
                  aria-hidden="true"
                  className="ml-2 size-3.5 text-[#0284C7] dark:text-[#38BDF8]"
                />
              ) : null}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => applyFreeze(activeSheetObj?.frozenRows ?? 0, 1)}
            >
              <span className="flex-1">{t("Freeze first column")}</span>
              {(activeSheetObj?.frozenCols ?? 0) > 0 ? (
                <IconCheck
                  aria-hidden="true"
                  className="ml-2 size-3.5 text-[#0284C7] dark:text-[#38BDF8]"
                />
              ) : null}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => applyFreeze(0, 0)}>
              {t("Unfreeze")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={readOnly}
            render={
              <button
                aria-label={t("Merge cells")}
                className="grid size-7 shrink-0 place-items-center rounded-md text-(--text-default) hover:bg-muted hover:text-foreground disabled:opacity-40"
                data-slot="office-sheet-merge-btn"
                title={t("Merge cells")}
                type="button"
              />
            }
          >
            <IconLayoutGrid aria-hidden="true" className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onClick={handleMergeCells}>
              {t("Merge cells")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={handleUnmergeCells}>
              {t("Unmerge cells")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={readOnly}
            render={
              <button
                aria-label={t("Insert chart")}
                className="grid size-7 shrink-0 place-items-center rounded-md text-(--text-default) hover:bg-muted hover:text-foreground disabled:opacity-40"
                data-slot="office-sheet-chart-btn"
                title={t("Insert chart")}
                type="button"
              />
            }
          >
            <IconChartBar aria-hidden="true" className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onClick={() => insertChart("bar")}>
              <IconChartBar aria-hidden="true" className="size-4" />
              {t("Bar chart")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => insertChart("line")}>
              <IconChartLine aria-hidden="true" className="size-4" />
              {t("Line chart")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => insertChart("pie")}>
              <IconChartPie aria-hidden="true" className="size-4" />
              {t("Pie chart")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Figma "Barra de fórmula": h34, 64px active cell, fx + formula */}
      <div
        className="flex h-[34px] shrink-0 items-center border-border border-b"
        data-slot="office-sheet-formula-bar"
      >
        <span className="flex h-full w-16 shrink-0 items-center border-border border-r pl-3 font-medium text-(--text-default) text-[12.5px] tabular-nums">
          {cellRef}
        </span>
        <IconMathFunction
          aria-hidden="true"
          className="mr-2 ml-2.5 size-4 shrink-0 text-(--text-muted)"
        />
        <input
          aria-label={t("Formula")}
          className="h-full min-w-0 flex-1 bg-transparent pr-3 text-(--text-strong) text-[13px] outline-none"
          onBlur={commitFormula}
          onChange={(event) => {
            formulaDirtyRef.current = true;
            setFormulaDraft(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitFormula();
              (event.target as HTMLInputElement).blur();
            }
          }}
          readOnly={readOnly}
          value={formulaDraft}
        />
      </div>

      {changesBanner}

      {/* Univer canvas mount point + diff hover tooltip */}
      <div
        className="relative min-h-[320px] flex-1 overflow-hidden"
        onPointerLeave={() => setHoveredDiff(null)}
      >
        <div className="turno-univer-host h-full w-full" ref={containerRef} />
        {showDiffs && hoveredDiff ? (
          <div
            className="pointer-events-none absolute z-30 max-w-[300px] truncate rounded-lg bg-[#1c1c1e] px-2.5 py-1.5 text-[11.5px] text-white shadow-md dark:bg-[#2c2c2e]"
            data-slot="office-diff-tooltip"
            style={{ left: hoveredDiff.x, top: hoveredDiff.y }}
          >
            {t("Before: {{before}} · {{actor}}, {{when}}", {
              before:
                hoveredDiff.before && hoveredDiff.before.length > 0
                  ? hoveredDiff.before
                  : t("empty"),
              actor: diffMeta?.actorName ?? "Turno",
              when: diffMeta?.createdAt
                ? relativeTime(diffMeta.createdAt)
                : t("just now"),
            })}
          </div>
        ) : null}
        {(onTargetedEdit && !readOnly) || onAskAgent ? (
          <div
            className={cn(
              "absolute right-3 bottom-3 z-20 flex items-center gap-1 rounded-lg border border-border bg-(--bg-surface) p-1 shadow-[0_4px_12px_rgba(0,0,0,0.08)]",
              fullScreen && "sm:hidden",
            )}
            data-slot="office-sheet-selection-chip"
            role="toolbar"
          >
            {onTargetedEdit && !readOnly ? (
              <button
                className="flex items-center gap-1.5 rounded-md bg-muted/60 py-1 pr-2.5 pl-2 font-medium text-(--text-strong) text-[12px] hover:bg-muted"
                data-slot="office-sheet-edit-agent"
                onClick={handleOpenTargetedEdit}
                type="button"
              >
                <IconPencil
                  aria-hidden="true"
                  className="size-3.5 text-[#0284C7] dark:text-[#38BDF8]"
                />
                {t("Edit with agent")}
              </button>
            ) : null}
            {onTargetedEdit && !readOnly && onAskAgent ? (
              <span
                aria-hidden="true"
                className="h-4 w-px shrink-0 bg-border"
              />
            ) : null}
            {onAskAgent ? (
              <button
                className="flex items-center gap-1.5 rounded-md py-1 pr-2.5 pl-2 font-medium text-(--text-strong) text-[12px] hover:bg-muted"
                data-slot="office-sheet-ask-agent"
                onClick={() => onAskAgent(cellRef, activeSheetName)}
                type="button"
              >
                <IconMessageQuestion aria-hidden="true" className="size-3.5" />
                {t("Ask the agent")}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Charts attached to active sheet (Recharts) */}
      {activeSheetObj?.charts && activeSheetObj.charts.length > 0 ? (
        <div
          className="flex shrink-0 gap-3 overflow-x-auto border-border border-t bg-muted/20 px-3 py-2.5"
          data-slot="office-sheet-charts"
        >
          {activeSheetObj.charts.map((chart) => {
            const parsed = buildSheetChartData(activeSheetObj, chart.dataRange);
            return (
              <div
                className="flex w-[280px] shrink-0 flex-col rounded-lg border border-border bg-card p-2.5 sm:w-[320px]"
                data-chart-type={chart.type}
                key={chart.id}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-foreground text-xs">
                    {chart.title || `${chart.type} (${chart.dataRange})`}
                  </span>
                  {!readOnly ? (
                    <button
                      aria-label={t("Remove chart")}
                      className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                      onClick={() => removeChart(chart.id)}
                      type="button"
                    >
                      <IconTrash aria-hidden="true" className="size-3.5" />
                    </button>
                  ) : null}
                </div>
                <div className="h-[160px] w-full">
                  {parsed.data.length === 0 ? (
                    <div className="grid h-full place-items-center text-muted-foreground text-xs">
                      {t("No numeric data in {{range}}", {
                        range: chart.dataRange,
                      })}
                    </div>
                  ) : (
                    <ResponsiveContainer height="100%" width="100%">
                      {chart.type === "line" ? (
                        <LineChart data={parsed.data}>
                          <CartesianGrid strokeDasharray="3 3" />
                          <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                          <YAxis tick={{ fontSize: 10 }} />
                          <Tooltip />
                          <Legend wrapperStyle={{ fontSize: 10 }} />
                          {parsed.seriesKeys.map((key, idx) => (
                            <Line
                              dataKey={key}
                              key={key}
                              stroke={CHART_COLORS[idx % CHART_COLORS.length]}
                              strokeWidth={2}
                              type="monotone"
                            />
                          ))}
                        </LineChart>
                      ) : chart.type === "pie" ? (
                        <PieChart>
                          <Pie
                            data={parsed.data}
                            dataKey={parsed.seriesKeys[0] ?? "value"}
                            nameKey="name"
                            outerRadius={55}
                          >
                            {parsed.data.map((entry, idx) => (
                              <Cell
                                fill={CHART_COLORS[idx % CHART_COLORS.length]}
                                key={`${chart.id}-${String(entry.name)}`}
                              />
                            ))}
                          </Pie>
                          <Tooltip />
                          <Legend wrapperStyle={{ fontSize: 10 }} />
                        </PieChart>
                      ) : (
                        <BarChart data={parsed.data}>
                          <CartesianGrid strokeDasharray="3 3" />
                          <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                          <YAxis tick={{ fontSize: 10 }} />
                          <Tooltip />
                          <Legend wrapperStyle={{ fontSize: 10 }} />
                          {parsed.seriesKeys.map((key, idx) => (
                            <Bar
                              dataKey={key}
                              fill={CHART_COLORS[idx % CHART_COLORS.length]}
                              key={key}
                            />
                          ))}
                        </BarChart>
                      )}
                    </ResponsiveContainer>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {/* Figma "Abas da planilha": h38, sunken, tabs + sum */}
      <div
        className="flex h-[38px] shrink-0 items-center gap-0.5 border-border border-t bg-(--bg-sunken) pr-3 pl-2"
        data-slot="office-sheet-tabs"
      >
        <button
          aria-label={t("New tab")}
          className="grid size-7 shrink-0 place-items-center rounded-md text-(--text-default) hover:bg-muted disabled:opacity-40"
          disabled={readOnly}
          onClick={addSheet}
          title={t("New tab")}
          type="button"
        >
          <IconPlus aria-hidden="true" className="size-4" />
        </button>
        <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
          {sheetTabs.map((name) => {
            const active = name === activeSheetName;
            return (
              <button
                aria-pressed={active}
                className={cn(
                  "shrink-0 rounded-md border px-3 py-[5px] text-[12.5px]",
                  active
                    ? "border-border bg-(--bg-canvas) font-semibold text-(--text-strong)"
                    : "border-transparent font-medium text-(--text-muted) hover:text-(--text-strong)",
                )}
                key={name}
                onClick={() =>
                  apiRef.current
                    ?.getActiveWorkbook()
                    ?.getSheetByName(name)
                    ?.activate()
                }
                type="button"
              >
                {name}
              </button>
            );
          })}
        </div>
        <span className="flex-1" />
        {fullScreen && onTargetedEdit && !readOnly ? (
          <button
            className="mr-2 flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-(--bg-surface) py-1 pr-2.5 pl-2 font-medium text-(--text-strong) text-[12.5px] hover:bg-muted max-sm:hidden"
            data-slot="office-sheet-edit-agent"
            onClick={handleOpenTargetedEdit}
            type="button"
          >
            <IconPencil aria-hidden="true" className="size-4" />
            {t("Edit with agent")}
          </button>
        ) : null}
        {fullScreen && onAskAgent ? (
          <button
            className="mr-2 flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-(--bg-surface) py-1 pr-2.5 pl-2 font-medium text-(--text-strong) text-[12.5px] hover:bg-muted max-sm:hidden"
            data-slot="office-sheet-ask-agent"
            onClick={() => onAskAgent(cellRef, activeSheetName)}
            type="button"
          >
            <IconMessageQuestion aria-hidden="true" className="size-4" />
            {t("Ask the agent")}
          </button>
        ) : null}
        {selectionSum !== null ? (
          <span className="shrink-0 font-medium text-(--text-muted) text-xs tabular-nums">
            {t("Sum: {{value}}", { value: numberFormat.format(selectionSum) })}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function SheetToolSep() {
  return (
    <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-border" />
  );
}

function SheetToolBtn({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      aria-label={label}
      className="grid size-7 shrink-0 place-items-center rounded-md text-(--text-default) hover:bg-muted hover:text-foreground disabled:opacity-40"
      disabled={disabled}
      onClick={onClick}
      title={label}
      type="button"
    >
      {children}
    </button>
  );
}
