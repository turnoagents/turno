import { describe, expect, test } from "bun:test";
import type { OfficeWorkbookSnapshot } from "@openbot/shared/office";
import {
  createOfficeSaveController,
  flushOfflineSnapshot,
  loadOfflineSnapshot,
  type OfflineQueueStorage,
  saveOfflineSnapshot,
} from "@/lib/office/offline-queue";
import {
  applyUniverMutationToSheets,
  hydrateUniverSheetStyleAndLayout,
} from "@/lib/office/univer-sheet-sync";
import {
  type OfficeContentSnapshot,
  type OfficeSheet,
  toServerSnapshot,
  toViewSnapshot,
} from "@/lib/office/view";

function createMemoryStorage(): OfflineQueueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe("Task 100 — App view conversion preserves Excel styles and layout", () => {
  test("toViewSnapshot and toServerSnapshot round-trip cellFormats, widths, heights, merges, and freeze panes", () => {
    const serverWb: OfficeWorkbookSnapshot = {
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Custos",
          rowCount: 4,
          colCount: 3,
          frozenRows: 1,
          frozenCols: 1,
          merges: ["A1:B1"],
          columnWidths: { A: 140, B: 100 },
          rowHeights: { "1": 32 },
          cells: {
            A1: {
              value: "Cabeçalho",
              format: {
                bold: true,
                underline: true,
                strike: true,
                fillColor: "#DDEBF7",
                textColor: "#1F4E78",
                align: "center",
                vAlign: "middle",
                wrap: true,
                borders: { bottom: { style: "thin", color: "#000000" } },
              },
            },
            B2: {
              value: 1500,
              format: { numFmt: '"R$" #,##0.00' },
            },
            C3: {
              value: null,
              format: { fillColor: "#FFF2CC" },
            },
          },
        },
      ],
    };

    const view = toViewSnapshot(serverWb);
    expect(view.kind).toBe("xlsx");
    if (view.kind !== "xlsx") return;
    expect(view.sheets[0]?.frozenRows).toBe(1);
    expect(view.sheets[0]?.frozenCols).toBe(1);
    expect(view.sheets[0]?.merges).toEqual(["A1:B1"]);
    expect(view.sheets[0]?.columnWidths).toEqual({ A: 140, B: 100 });
    expect(view.sheets[0]?.rowHeights).toEqual({ "1": 32 });
    expect(view.sheets[0]?.cellFormats?.A1?.bold).toBe(true);
    expect(view.sheets[0]?.cellFormats?.B2?.numFmt).toBe('"R$" #,##0.00');
    expect(view.sheets[0]?.cellFormats?.C3?.fillColor).toBe("#FFF2CC");

    const back = toServerSnapshot(view, "Custos");
    expect(back.kind).toBe("xlsx");
    if (back.kind !== "xlsx") return;
    const sheet = back.sheets[0]!;
    expect(sheet.frozenRows).toBe(1);
    expect(sheet.frozenCols).toBe(1);
    expect(sheet.merges).toEqual(["A1:B1"]);
    expect(sheet.columnWidths).toEqual({ A: 140, B: 100 });
    expect(sheet.rowHeights).toEqual({ "1": 32 });
    expect(sheet.cells.A1?.format).toMatchObject({
      bold: true,
      underline: true,
      strike: true,
      fillColor: "#DDEBF7",
      textColor: "#1F4E78",
      align: "center",
      vAlign: "middle",
      wrap: true,
    });
    expect(sheet.cells.B2?.format?.numFmt).toBe('"R$" #,##0.00');
    // Formatted empty cell is preserved
    expect(sheet.cells.C3?.format?.fillColor).toBe("#FFF2CC");
  });
});

describe("Task 100 — Univer style and layout sync", () => {
  test("hydrates styles, merges, widths, heights, and freeze panes into Univer worksheet data", () => {
    const sheet: OfficeSheet = {
      name: "Plano",
      rows: [
        ["Título", ""],
        ["Valor", "100"],
      ],
      frozenRows: 1,
      frozenCols: 1,
      merges: ["A1:B1"],
      columnWidths: { A: 140 },
      rowHeights: { "1": 36 },
      cellFormats: {
        A1: {
          bold: true,
          italic: true,
          underline: true,
          strike: true,
          textColor: "#FFFFFF",
          fillColor: "#112233",
          align: "center",
          vAlign: "middle",
          wrap: true,
          borders: { top: { style: "medium", color: "#000000" } },
        },
        B2: { numFmt: "0.00%" },
      },
    };

    const cellData: Record<number, Record<number, Record<string, unknown>>> = {
      0: { 0: { v: "Título" } },
      1: { 0: { v: "Valor" }, 1: { v: 100 } },
    };

    const layout = hydrateUniverSheetStyleAndLayout(sheet, cellData);
    expect(layout.mergeData).toEqual([
      { startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 },
    ]);
    expect(layout.columnData).toEqual({ 0: { w: 140 } });
    expect(layout.rowData).toEqual({ 0: { h: 36 } });
    expect(layout.freeze).toEqual({
      xSplit: 1,
      ySplit: 1,
      startRow: 1,
      startColumn: 1,
    });
    expect(cellData[0]?.[0]?.s).toMatchObject({
      bl: 1,
      it: 1,
      ul: { s: 1 },
      st: { s: 1 },
      cl: { rgb: "#FFFFFF" },
      bg: { rgb: "#112233" },
      ht: 2,
      vt: 2,
      tb: 3,
    });
    expect(cellData[1]?.[1]?.s).toMatchObject({
      n: { pattern: "0.00%" },
    });
  });

  test("captures Univer style, numfmt, column width, row height, merge/unmerge, and freeze mutations", () => {
    let sheets: OfficeSheet[] = [{ name: "Aba 1", rows: [["A", "B"]] }];

    // Style mutation (bold + fillColor + textColor)
    let res = applyUniverMutationToSheets(sheets, "Aba 1", {
      id: "sheet.mutation.set-range-values",
      params: {
        cellValue: {
          "0": {
            "0": {
              s: {
                bl: 1,
                bg: { rgb: "#FFE699" },
                cl: { rgb: "#000000" },
              },
            },
          },
        },
      },
    });
    expect(res.changed).toBe(true);
    sheets = res.sheets;
    expect(sheets[0]?.cellFormats?.A1).toMatchObject({
      bold: true,
      fillColor: "#FFE699",
      textColor: "#000000",
    });

    // Number format mutation
    res = applyUniverMutationToSheets(sheets, "Aba 1", {
      id: "sheet.mutation.set-numfmt-mutation",
      params: {
        refMap: { "1": { pattern: '"R$" #,##0.00' } },
        values: {
          "1": {
            ranges: [{ startRow: 0, endRow: 0, startColumn: 1, endColumn: 1 }],
          },
        },
      },
    });
    expect(res.changed).toBe(true);
    sheets = res.sheets;
    expect(sheets[0]?.cellFormats?.B1?.numFmt).toBe('"R$" #,##0.00');

    // Column width & row height
    res = applyUniverMutationToSheets(sheets, "Aba 1", {
      id: "sheet.mutation.set-worksheet-col-width",
      params: {
        ranges: [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }],
        colWidth: 180,
      },
    });
    expect(res.changed).toBe(true);
    sheets = res.sheets;
    expect(sheets[0]?.columnWidths?.A).toBe(180);

    res = applyUniverMutationToSheets(sheets, "Aba 1", {
      id: "sheet.mutation.set-worksheet-row-height",
      params: {
        ranges: [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }],
        rowHeight: 44,
      },
    });
    expect(res.changed).toBe(true);
    sheets = res.sheets;
    expect(sheets[0]?.rowHeights?.["1"]).toBe(44);

    // Merge & remove merge
    res = applyUniverMutationToSheets(sheets, "Aba 1", {
      id: "sheet.mutation.add-worksheet-merge",
      params: {
        ranges: [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 }],
      },
    });
    expect(res.changed).toBe(true);
    sheets = res.sheets;
    expect(sheets[0]?.merges).toEqual(["A1:B1"]);

    res = applyUniverMutationToSheets(sheets, "Aba 1", {
      id: "sheet.mutation.remove-worksheet-merge",
      params: {
        ranges: [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 }],
      },
    });
    expect(res.changed).toBe(true);
    sheets = res.sheets;
    expect(sheets[0]?.merges).toEqual([]);

    // Freeze panes
    res = applyUniverMutationToSheets(sheets, "Aba 1", {
      id: "sheet.mutation.set-frozen",
      params: { ySplit: 2, xSplit: 1 },
    });
    expect(res.changed).toBe(true);
    sheets = res.sheets;
    expect(sheets[0]?.frozenRows).toBe(2);
    expect(sheets[0]?.frozenCols).toBe(1);
  });
});

describe("Task 100 — Offline queue and version conflict protection", () => {
  test("saves pending edits offline, preserves earliest baseVersion, and flushes cleanly on reconnect", async () => {
    const storage = createMemoryStorage();
    const snap1: OfficeContentSnapshot = {
      kind: "docx",
      html: "<p>rascunho 1</p>",
    };
    const snap2: OfficeContentSnapshot = {
      kind: "docx",
      html: "<p>rascunho 2</p>",
    };

    const first = saveOfflineSnapshot(
      {
        docId: "doc-1",
        snapshot: snap1,
        baseVersion: 3,
        title: "Relatório",
        summary: "edit 1",
      },
      storage,
    );
    expect(first.saved).toBe(true);

    const second = saveOfflineSnapshot(
      {
        docId: "doc-1",
        snapshot: snap2,
        baseVersion: 4, // must keep earliest unsent baseVersion (3)
        title: "Relatório",
        summary: "edit 2",
      },
      storage,
    );
    expect(second.saved).toBe(true);
    expect(second.entry?.baseVersion).toBe(3);
    expect(second.entry?.pendingCount).toBe(2);

    const savedPayloads: OfficeContentSnapshot[] = [];
    const flushed = await flushOfflineSnapshot({
      docId: "doc-1",
      serverVersion: 3,
      storage,
      save: async (entry) => {
        savedPayloads.push(entry.snapshot);
      },
    });
    expect(flushed.status).toBe("flushed");
    expect(savedPayloads).toEqual([snap2]);
    expect(loadOfflineSnapshot("doc-1", storage)).toBeNull();
  });

  test("does NOT overwrite server when server version advanced while offline (keeps local copy)", async () => {
    const storage = createMemoryStorage();
    const localSnap: OfficeContentSnapshot = {
      kind: "docx",
      html: "<p>edição local</p>",
    };
    saveOfflineSnapshot(
      {
        docId: "doc-conflict",
        snapshot: localSnap,
        baseVersion: 2,
        title: "Proposta",
        summary: "offline edit",
      },
      storage,
    );

    let saveCalled = false;
    const result = await flushOfflineSnapshot({
      docId: "doc-conflict",
      serverVersion: 4,
      storage,
      save: async () => {
        saveCalled = true;
      },
    });
    expect(result.status).toBe("conflict");
    expect(saveCalled).toBe(false);
    // Local copy remains safely stored
    expect(loadOfflineSnapshot("doc-conflict", storage)?.snapshot).toEqual(
      localSnap,
    );

    // Also handles 409 VERSION_CONFLICT returned by server during flush
    const result409 = await flushOfflineSnapshot({
      docId: "doc-conflict",
      serverVersion: 2,
      storage,
      save: async () => {
        throw Object.assign(new Error("conflict"), {
          status: 409,
          code: "VERSION_CONFLICT",
        });
      },
    });
    expect(result409.status).toBe("conflict");
    expect(loadOfflineSnapshot("doc-conflict", storage)?.snapshot).toEqual(
      localSnap,
    );
  });

  test("enforces 2 MB per-document storage cap", () => {
    const storage = createMemoryStorage();
    const huge = "x".repeat(2 * 1024 * 1024 + 1024);
    const res = saveOfflineSnapshot(
      {
        docId: "doc-huge",
        snapshot: { kind: "docx", html: `<p>${huge}</p>` },
        baseVersion: 1,
        title: "Grande",
        summary: "huge",
      },
      storage,
    );
    expect(res.saved).toBe(false);
    expect(res.reason).toBe("too_large");
    expect(loadOfflineSnapshot("doc-huge", storage)).toBeNull();
  });

  test("3 consecutive edits with a slow first save serialize cleanly without false 409, while another user's newer version still triggers conflict and keeps local copy", async () => {
    const storage = createMemoryStorage();
    let serverVersion = 1;
    const sent: { baseVersion: number; html: string }[] = [];
    const conflicts: unknown[] = [];
    let releaseFirstSave!: () => void;
    let notifyFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      notifyFirstStarted = resolve;
    });
    let isFirstCall = true;

    const controller = createOfficeSaveController({
      docId: "doc-typing",
      initialVersion: 1,
      debounceMs: 5,
      storage,
      save: async (payload) => {
        const html =
          payload.snapshot.kind === "docx" ? payload.snapshot.html : "";
        sent.push({ baseVersion: payload.baseVersion, html });
        if (payload.baseVersion !== serverVersion) {
          throw Object.assign(new Error("version conflict"), {
            status: 409,
            code: "VERSION_CONFLICT",
          });
        }
        if (isFirstCall) {
          isFirstCall = false;
          notifyFirstStarted();
          await new Promise<void>((resolve) => {
            releaseFirstSave = resolve;
          });
        }
        serverVersion += 1;
        return { currentVersion: serverVersion };
      },
      onConflict: (err) => conflicts.push(err),
    });

    // Edit 1 starts a slow save with baseVersion 1
    controller.schedule({
      snapshot: { kind: "docx", html: "<p>edit 1</p>" },
      summary: "edit 1",
      title: "Relatório",
    });
    await firstStarted;

    // Edit 2 and Edit 3 arrive while Edit 1 is still in flight
    controller.schedule({
      snapshot: { kind: "docx", html: "<p>edit 2</p>" },
      summary: "edit 2",
      title: "Relatório",
    });
    controller.schedule({
      snapshot: { kind: "docx", html: "<p>edit 3</p>" },
      summary: "edit 3",
      title: "Relatório",
    });

    // Only Edit 1 should be in flight so far
    expect(sent).toEqual([{ baseVersion: 1, html: "<p>edit 1</p>" }]);

    // Let Edit 1 complete -> Edit 3 drains automatically with updated baseVersion 2
    releaseFirstSave();
    await controller.flushNow();

    expect(conflicts).toEqual([]);
    expect(sent).toEqual([
      { baseVersion: 1, html: "<p>edit 1</p>" },
      { baseVersion: 2, html: "<p>edit 3</p>" },
    ]);
    expect(controller.getConfirmedVersion()).toBe(3);
    expect(loadOfflineSnapshot("doc-typing", storage)).toBeNull();

    // Now another user advances the server to version 5
    serverVersion = 5;
    controller.schedule({
      snapshot: { kind: "docx", html: "<p>edit 4 local</p>" },
      summary: "edit 4",
      title: "Relatório",
    });
    await controller.flushNow();

    expect(conflicts).toHaveLength(1);
    const kept = loadOfflineSnapshot("doc-typing", storage);
    expect(kept?.baseVersion).toBe(3);
    expect(kept?.snapshot).toEqual({
      kind: "docx",
      html: "<p>edit 4 local</p>",
    });
    controller.dispose();
  });
});
