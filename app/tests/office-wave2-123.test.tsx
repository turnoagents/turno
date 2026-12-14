import { describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Window } from "happy-dom";
import {
  findDocMatches,
  replaceAllDocMatches,
  replaceDocMatch,
} from "../src/lib/office/doc-find-replace";
import { buildSheetChartData } from "../src/lib/office/sheet-chart";
import {
  type OfficeDocumentSnapshot,
  type OfficeSpreadsheetSnapshot,
  toServerSnapshot,
  toViewSnapshot,
} from "../src/lib/office/view";

// Ensure a DOM is available for ProseMirror/TipTap headless editor tests
if (typeof globalThis.window === "undefined") {
  const win = new Window();
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    DOMParser: win.DOMParser,
    getComputedStyle: win.getComputedStyle.bind(win),
  });
}

describe("Office Wave 2 (#123): Word Find & Replace with Undo", () => {
  test("counts matches, replaces one, replaces all, and reverts cleanly with Undo", () => {
    const editor = new Editor({
      extensions: [StarterKit],
      content:
        "<p>O Turno ajuda a equipe. No Turno, cada agente trabalha melhor. Turno funciona bem.</p>",
    });

    const initialMatches = findDocMatches(editor as never, "Turno");
    expect(initialMatches).toHaveLength(3);

    // Replace first occurrence
    replaceDocMatch(editor as never, initialMatches[0], "Sistema");
    expect(editor.getText()).toContain("O Sistema ajuda a equipe.");
    expect(findDocMatches(editor as never, "Turno")).toHaveLength(2);

    // Replace all remaining occurrences in a single undoable transaction
    const replacedCount = replaceAllDocMatches(
      editor as never,
      "Turno",
      "Plataforma",
    );
    expect(replacedCount).toBe(2);
    expect(findDocMatches(editor as never, "Turno")).toHaveLength(0);
    expect(editor.getText()).toContain("No Plataforma");
    expect(editor.getText()).toContain("Plataforma funciona bem.");

    // Undo reverts the Replace All in one step
    editor.commands.undo();
    expect(findDocMatches(editor as never, "Turno")).toHaveLength(2);

    // Second Undo reverts the single replacement back to 3 matches
    editor.commands.undo();
    expect(findDocMatches(editor as never, "Turno")).toHaveLength(3);

    editor.destroy();
  });
});

describe("Office Wave 2 (#123): Sheet chart data & view/server snapshot mapping", () => {
  test("extracts categories and multi-series numeric data for Recharts", () => {
    const data = buildSheetChartData(
      {
        id: "sheet-1",
        name: "Vendas",
        rows: [
          ["Mês", "Receita", "Meta"],
          ["Jan", "1200", "1000"],
          ["Fev", "1500", "1400"],
          ["Mar", "=1000+900", "1800"],
        ],
      },
      "A1:C4",
    );

    expect(data.seriesKeys).toEqual(["Receita", "Meta"]);
    expect(data.data).toEqual([
      { name: "Jan", Receita: 1200, Meta: 1000 },
      { name: "Fev", Receita: 1500, Meta: 1400 },
      { name: "Mar", Receita: 1900, Meta: 1800 },
    ]);
  });

  test("preserves charts, headerText, footerText, and showPageNumber through view <-> server snapshot conversion", () => {
    const viewSheet: OfficeSpreadsheetSnapshot = {
      kind: "xlsx",
      activeSheetId: "sheet-1",
      sheets: [
        {
          id: "sheet-1",
          name: "Aba 1",
          rows: [
            ["Item", "Valor"],
            ["A", "10"],
          ],
          frozenRows: 1,
          merges: ["A1:B1"],
          charts: [
            {
              id: "ch-1",
              type: "pie",
              title: "Distribuição",
              dataRange: "A1:B2",
            },
          ],
        },
      ],
    };

    const serverSheet = toServerSnapshot(viewSheet, "Planilha");
    const roundTrippedSheet = toViewSnapshot(
      serverSheet,
    ) as OfficeSpreadsheetSnapshot;
    expect(roundTrippedSheet.sheets[0].charts).toEqual([
      {
        id: "ch-1",
        type: "pie",
        title: "Distribuição",
        dataRange: "A1:B2",
      },
    ]);

    const viewDoc: OfficeDocumentSnapshot = {
      kind: "docx",
      title: "Contrato",
      html: '<p>Pagina 1</p><hr data-page-break="true"><p>Pagina 2</p>',
      headerText: "Cabeçalho Oficial",
      footerText: "Rodapé Oficial",
      showPageNumber: true,
    };

    const serverDoc = toServerSnapshot(viewDoc, "Contrato");
    const roundTrippedDoc = toViewSnapshot(serverDoc) as OfficeDocumentSnapshot;
    expect(roundTrippedDoc.headerText).toBe("Cabeçalho Oficial");
    expect(roundTrippedDoc.footerText).toBe("Rodapé Oficial");
    expect(roundTrippedDoc.showPageNumber).toBe(true);
  });
});
