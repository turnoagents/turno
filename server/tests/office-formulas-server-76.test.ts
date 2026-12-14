import { describe, expect, test } from "bun:test";
import type { OfficeWorkbookSnapshot } from "../../shared/office.js";
import { evaluateWorkbookFormulas } from "../src/office/formula-engine.js";

describe("server-side Univer formula engine (#76)", () => {
  test("evaluates SUM, AVERAGE, and arithmetic formulas server-side", async () => {
    const snapshot: OfficeWorkbookSnapshot = {
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Custos",
          rowCount: 10,
          colCount: 5,
          cells: {
            A1: { value: "Item" },
            B1: { value: "Valor" },
            A2: { value: "Infra" },
            B2: { value: 120 },
            A3: { value: "Banco" },
            B3: { value: 250 },
            A4: { value: "Produto" },
            B4: { value: 230 },
            A5: { value: "Total" },
            B5: { value: null, formula: "=SUM(B2:B4)" },
            A6: { value: "Media" },
            B6: { value: null, formula: "=AVERAGE(B2:B4)" },
          },
        },
      ],
    };

    const evaluated = await evaluateWorkbookFormulas(snapshot);
    const sheet = evaluated.sheets[0]!;
    expect(sheet.cells.B5?.value).toBe(600);
    expect(sheet.cells.B6?.value).toBe(200);
    expect(sheet.cells.B5?.formatted).toBe("600");
  });

  test("evaluates cross-sheet references including quoted sheet names", async () => {
    const snapshot: OfficeWorkbookSnapshot = {
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Resumo",
          rowCount: 10,
          colCount: 5,
          cells: {
            B2: { value: 150 },
            B3: { value: null, formula: "='Aba 2'!A1 * 2" },
          },
        },
        {
          id: "s2",
          name: "Aba 2",
          rowCount: 10,
          colCount: 5,
          cells: {
            A1: { value: 40 },
            A2: { value: null, formula: "=Resumo!B2 + 10" },
          },
        },
      ],
    };

    const evaluated = await evaluateWorkbookFormulas(snapshot);
    expect(evaluated.sheets[0]?.cells.B3?.value).toBe(80);
    expect(evaluated.sheets[1]?.cells.A2?.value).toBe(160);
  });

  test("returns #DIV/0! cleanly without throwing", async () => {
    const snapshot: OfficeWorkbookSnapshot = {
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Planilha1",
          rowCount: 5,
          colCount: 5,
          cells: {
            A1: { value: 10 },
            B1: { value: 0 },
            C1: { value: null, formula: "=A1/B1" },
          },
        },
      ],
    };

    const evaluated = await evaluateWorkbookFormulas(snapshot);
    expect(evaluated.sheets[0]?.cells.C1?.value).toBe("#DIV/0!");
  });

  test("handles circular references without hanging", async () => {
    const snapshot: OfficeWorkbookSnapshot = {
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Ciclo",
          rowCount: 5,
          colCount: 5,
          cells: {
            A1: { value: null, formula: "=B1+1" },
            B1: { value: null, formula: "=A1+1" },
          },
        },
      ],
    };

    const started = Date.now();
    const evaluated = await evaluateWorkbookFormulas(snapshot, {
      timeoutMs: 2_000,
    });
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(evaluated.sheets[0]?.cells.A1).toBeDefined();
    expect(evaluated.sheets[0]?.cells.B1).toBeDefined();
  });

  test("respects maxCells cap without crashing or hanging", async () => {
    const cells: Record<string, { value: number | null; formula?: string }> = {
      A1: { value: 10 },
      A2: { value: 20 },
      A3: { value: null, formula: "=SUM(A1:A2)" },
    };
    const snapshot: OfficeWorkbookSnapshot = {
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Cap",
          rowCount: 10,
          colCount: 5,
          cells,
        },
      ],
    };

    const evaluated = await evaluateWorkbookFormulas(snapshot, { maxCells: 2 });
    expect(evaluated.sheets[0]?.cells.A3?.value).toBe(30);
  });
});
