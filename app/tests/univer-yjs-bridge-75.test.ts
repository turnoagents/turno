import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import {
  attachUniverYjsBridge,
  type UniverCommandInfo,
  type UniverCommandServiceLike,
  type UniverExecutionOptions,
  type YjsSheetCellRecord,
} from "../src/lib/office/univer-yjs-bridge";

class MockUniverCommandService implements UniverCommandServiceLike {
  private listeners = new Set<
    (command: UniverCommandInfo, options?: UniverExecutionOptions) => void
  >();
  readonly executed: Array<{
    id: string;
    params?: Record<string, unknown>;
    options?: UniverExecutionOptions;
  }> = [];

  onCommandExecuted(
    listener: (
      command: UniverCommandInfo,
      options?: UniverExecutionOptions,
    ) => void,
  ): { dispose(): void } {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  executeCommand(
    id: string,
    params?: Record<string, unknown>,
    options?: UniverExecutionOptions,
  ): boolean {
    this.executed.push({ id, params, options });
    // Real Univer fires onCommandExecuted for every command, including onlyLocal/fromCollab ones.
    for (const listener of this.listeners) {
      listener({ id, type: 2, params }, options);
    }
    return true;
  }

  emitUserCommand(
    command: UniverCommandInfo,
    options?: UniverExecutionOptions,
  ): void {
    for (const listener of this.listeners) {
      listener(command, options);
    }
  }
}

function linkDocs(docA: Y.Doc, docB: Y.Doc): () => void {
  const onA = (update: Uint8Array, origin: unknown) => {
    if (origin === "sync-from-b") return;
    Y.applyUpdate(docB, update, "sync-from-a");
  };
  const onB = (update: Uint8Array, origin: unknown) => {
    if (origin === "sync-from-a") return;
    Y.applyUpdate(docA, update, "sync-from-b");
  };
  docA.on("update", onA);
  docB.on("update", onB);
  return () => {
    docA.off("update", onA);
    docB.off("update", onB);
  };
}

describe("Univer <-> Yjs bridge (#75)", () => {
  test("a grid opened after live edits lays the room's cells over the saved file", () => {
    const ydoc = new Y.Doc();
    ydoc.getMap<YjsSheetCellRecord>("sheet_cells").set("Custos!R0C0", {
      sheetName: "Custos",
      row: 0,
      col: 0,
      value: "Editado antes",
      actorId: "bob",
      ts: 1,
    });
    const commands = new MockUniverCommandService();
    const bridge = attachUniverYjsBridge({
      ydoc,
      commandService: commands,
      unitId: "doc-1",
      actorId: "alice",
      resolveSheetName: () => "Custos",
      resolveSubUnitId: () => "sheet-1",
    });
    expect(commands.executed).toHaveLength(1);
    expect(commands.executed[0]!.params).toEqual({
      unitId: "doc-1",
      subUnitId: "sheet-1",
      cellValue: { 0: { 0: { v: "Editado antes", f: null } } },
    });
    expect(commands.executed[0]!.options).toEqual({
      onlyLocal: true,
      fromCollab: true,
    });
    // Replaying is not a new edit: nothing is written back to the room.
    expect(ydoc.getMap("sheet_cells").size).toBe(1);
    bridge.dispose();
  });

  test("forwards local MUTATION to Yjs and applies on remote peer with fromCollab/onlyLocal and zero echo", () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const unlink = linkDocs(docA, docB);

    const svcA = new MockUniverCommandService();
    const svcB = new MockUniverCommandService();

    let yjsUpdatesOnA = 0;
    let yjsUpdatesOnB = 0;
    docA.on("update", () => {
      yjsUpdatesOnA += 1;
    });
    docB.on("update", () => {
      yjsUpdatesOnB += 1;
    });

    const bridgeA = attachUniverYjsBridge({
      ydoc: docA,
      commandService: svcA,
      unitId: "wb-1",
      actorId: "alice",
      resolveSheetName: () => "Custos",
      resolveSubUnitId: () => "sheet-1",
    });
    const bridgeB = attachUniverYjsBridge({
      ydoc: docB,
      commandService: svcB,
      unitId: "wb-1",
      actorId: "bob",
      resolveSheetName: () => "Custos",
      resolveSubUnitId: () => "sheet-1",
    });

    // Alice edits B2 = 4200
    svcA.emitUserCommand({
      id: "sheet.mutation.set-range-values",
      type: 2,
      params: {
        unitId: "wb-1",
        subUnitId: "sheet-1",
        cellValue: { 1: { 1: { v: 4200 } } },
      },
    });

    // Bob's Univer command service received the remote mutation with onlyLocal + fromCollab.
    expect(svcB.executed).toHaveLength(1);
    expect(svcB.executed[0]?.id).toBe("sheet.mutation.set-range-values");
    expect(svcB.executed[0]?.options?.fromCollab).toBe(true);
    expect(svcB.executed[0]?.options?.onlyLocal).toBe(true);
    expect(svcB.executed[0]?.params?.cellValue).toEqual({
      1: { 1: { v: 4200, f: null } },
    });

    // Zero echo back to Alice or second Yjs update on Bob.
    expect(svcA.executed).toHaveLength(0);
    expect(yjsUpdatesOnA).toBe(1);
    expect(yjsUpdatesOnB).toBe(1);

    bridgeA.dispose();
    bridgeB.dispose();
    unlink();
  });

  test("ignores local non-mutation operations (selection, scroll, UI toggles)", () => {
    const docA = new Y.Doc();
    const svcA = new MockUniverCommandService();
    let updates = 0;
    docA.on("update", () => {
      updates += 1;
    });

    const bridgeA = attachUniverYjsBridge({
      ydoc: docA,
      commandService: svcA,
      unitId: "wb-1",
      actorId: "alice",
      resolveSheetName: () => "Custos",
      resolveSubUnitId: () => "sheet-1",
    });

    // CommandType.OPERATION (1) — selection change
    svcA.emitUserCommand({
      id: "sheet.operation.set-selections",
      type: 1,
      params: { unitId: "wb-1", subUnitId: "sheet-1" },
    });
    // CommandType.COMMAND (0) — UI command
    svcA.emitUserCommand({
      id: "sheet.command.set-range-values",
      type: 0,
      params: { unitId: "wb-1", subUnitId: "sheet-1" },
    });

    expect(updates).toBe(0);
    expect(docA.getMap("sheet_cells").size).toBe(0);

    bridgeA.dispose();
  });

  test("concurrent edits on different cells converge without interference", () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const svcA = new MockUniverCommandService();
    const svcB = new MockUniverCommandService();

    const bridgeA = attachUniverYjsBridge({
      ydoc: docA,
      commandService: svcA,
      unitId: "wb-1",
      actorId: "alice",
      resolveSheetName: () => "Resumo",
      resolveSubUnitId: () => "sheet-1",
    });
    const bridgeB = attachUniverYjsBridge({
      ydoc: docB,
      commandService: svcB,
      unitId: "wb-1",
      actorId: "bob",
      resolveSheetName: () => "Resumo",
      resolveSubUnitId: () => "sheet-1",
    });

    // Offline / concurrent edits on A1 (Alice) and C3 (Bob)
    svcA.emitUserCommand({
      id: "sheet.mutation.set-range-values",
      type: 2,
      params: {
        unitId: "wb-1",
        subUnitId: "sheet-1",
        cellValue: { 0: { 0: { v: "Receita" } } },
      },
    });
    svcB.emitUserCommand({
      id: "sheet.mutation.set-range-values",
      type: 2,
      params: {
        unitId: "wb-1",
        subUnitId: "sheet-1",
        cellValue: { 2: { 2: { v: 9900, f: "=SUM(C1:C2)" } } },
      },
    });

    // Exchange state vectors
    const updateA = Y.encodeStateAsUpdate(docA);
    const updateB = Y.encodeStateAsUpdate(docB);
    Y.applyUpdate(docB, updateA, "sync");
    Y.applyUpdate(docA, updateB, "sync");

    const mapA = docA.getMap<YjsSheetCellRecord>("sheet_cells");
    const mapB = docB.getMap<YjsSheetCellRecord>("sheet_cells");

    expect(mapA.get("Resumo!R0C0")?.value).toBe("Receita");
    expect(mapA.get("Resumo!R2C2")?.formula).toBe("=SUM(C1:C2)");
    expect(mapB.get("Resumo!R0C0")?.value).toBe("Receita");
    expect(mapB.get("Resumo!R2C2")?.value).toBe(9900);

    bridgeA.dispose();
    bridgeB.dispose();
  });

  test("same-cell conflict converges deterministically (last write wins)", () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const unlink = linkDocs(docA, docB);
    const svcA = new MockUniverCommandService();
    const svcB = new MockUniverCommandService();

    const bridgeA = attachUniverYjsBridge({
      ydoc: docA,
      commandService: svcA,
      unitId: "wb-1",
      actorId: "alice",
      resolveSheetName: () => "Custos",
      resolveSubUnitId: () => "sheet-1",
    });
    const bridgeB = attachUniverYjsBridge({
      ydoc: docB,
      commandService: svcB,
      unitId: "wb-1",
      actorId: "bob",
      resolveSheetName: () => "Custos",
      resolveSubUnitId: () => "sheet-1",
    });

    // Alice writes first, Bob writes second on the same cell (A1)
    svcA.emitUserCommand({
      id: "sheet.mutation.set-range-values",
      type: 2,
      params: {
        unitId: "wb-1",
        subUnitId: "sheet-1",
        cellValue: { 0: { 0: { v: 100 } } },
      },
    });
    svcB.emitUserCommand({
      id: "sheet.mutation.set-range-values",
      type: 2,
      params: {
        unitId: "wb-1",
        subUnitId: "sheet-1",
        cellValue: { 0: { 0: { v: 250 } } },
      },
    });

    const valA = docA
      .getMap<YjsSheetCellRecord>("sheet_cells")
      .get("Custos!R0C0");
    const valB = docB
      .getMap<YjsSheetCellRecord>("sheet_cells")
      .get("Custos!R0C0");
    expect(valA?.value).toBe(250);
    expect(valB?.value).toBe(250);

    bridgeA.dispose();
    bridgeB.dispose();
    unlink();
  });

  test("respects per-tab lock and blocks outbound local mutations when locked", () => {
    const docA = new Y.Doc();
    const svcA = new MockUniverCommandService();

    const bridgeA = attachUniverYjsBridge({
      ydoc: docA,
      commandService: svcA,
      unitId: "wb-1",
      actorId: "alice",
      resolveSheetName: () => "Custos",
      resolveSubUnitId: () => "sheet-1",
      isSheetLocked: (sheetName) => sheetName === "Custos",
    });

    svcA.emitUserCommand({
      id: "sheet.mutation.set-range-values",
      type: 2,
      params: {
        unitId: "wb-1",
        subUnitId: "sheet-1",
        cellValue: { 0: { 0: { v: 999 } } },
      },
    });

    expect(docA.getMap("sheet_cells").size).toBe(0);
    bridgeA.dispose();
  });
});
