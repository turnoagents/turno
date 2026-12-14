import { describe, expect, test } from "bun:test";
import { MAX_OFFICE_PREVIEW_ROWS } from "@openbot/shared/office";
import {
  blocksFromPlainText,
  toServerSnapshot,
  toViewLocks,
  toViewPresence,
  toViewSnapshot,
  toViewVersions,
  type OfficeDocumentDetail,
  type OfficeSpreadsheetSnapshot,
} from "../src/lib/office/view";

describe("Office view model (#359)", () => {
  test("caps a 50,000-row sheet at the preview limit without freezing", () => {
    const view = toViewSnapshot({
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Grande",
          rowCount: 50_000,
          colCount: 8,
          cells: {
            A1: { value: "Item" },
            B2: { value: 42 },
            B3: { formula: "=SUM(B2:B2)", value: 42 },
          },
        },
      ],
    });
    expect(view.kind).toBe("xlsx");
    if (view.kind === "xlsx") {
      expect(view.sheets[0]!.rows.length).toBe(MAX_OFFICE_PREVIEW_ROWS);
      expect(view.sheets[0]!.totalRows).toBe(50_000);
      expect(view.sheets[0]!.rows[0]![0]).toBe("Item");
      expect(view.sheets[0]!.rows[1]![1]).toBe("42");
      expect(view.sheets[0]!.rows[2]![1]).toBe("=SUM(B2:B2)");
    }
  });

  test("round-trips a view snapshot back to the server contract", () => {
    const view: OfficeSpreadsheetSnapshot = {
      kind: "xlsx",
      activeSheetId: "sheet-1",
      sheets: [
        {
          id: "sheet-1",
          name: "Custos",
          rows: [
            ["Item", "Valor"],
            ["Cloud", "120"],
            ["Total", "=SUM(B2:B2)"],
          ],
        },
      ],
    };
    const server = toServerSnapshot(view, "Orçamento");
    expect(server.kind).toBe("xlsx");
    if (server.kind === "xlsx") {
      expect(server.activeSheetId).toBe("sheet-1");
      expect(server.sheets[0]!.name).toBe("Custos");
      expect(server.sheets[0]!.rowCount).toBe(3);
      expect(server.sheets[0]!.colCount).toBe(2);
      expect(server.sheets[0]!.cells.B2?.value).toBe("120");
      expect(server.sheets[0]!.cells.B3?.formula).toBe("=SUM(B2:B2)");
    }
  });

  test("turns plain text into blocks and derives the word count", () => {
    const blocks = blocksFromPlainText("# Contrato\n\nCláusula 1: 30 dias.");
    expect(blocks.map((block) => block.type)).toEqual(["heading", "paragraph"]);
    expect(blocks[0]!.level).toBe(1);
    const server = toServerSnapshot(
      {
        kind: "docx",
        title: "Contrato",
        html: "<h1>Contrato</h1><p>Cláusula 1: 30 dias.</p>",
        plainText: "# Contrato\n\nCláusula 1: 30 dias.",
        blocks,
        wordCount: 5,
      },
      "Contrato",
    );
    expect(server.kind).toBe("docx");
    if (server.kind === "docx") {
      expect(server.blocks.length).toBe(2);
      expect(server.wordCount).toBeGreaterThan(0);
    }
  });

  test("maps locks, presence and version diffs to the view shapes", () => {
    const document = {
      id: "doc-1",
      fileId: "file-1",
      ownerId: "alice",
      title: "Orçamento",
      fileName: "orcamento.xlsx",
      kind: "xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sizeBytes: 10,
      readOnly: false,
      currentVersion: 2,
      snapshot: {
        kind: "xlsx",
        activeSheetId: "s1",
        sheets: [{ id: "s1", name: "Custos", rows: [[""]], totalRows: 1 }],
      },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    } satisfies OfficeDocumentDetail;
    const locks = toViewLocks(
      [
        {
          documentId: "doc-1",
          sheetId: "s1",
          holderId: "bob",
          holderName: "Bob",
          holderKind: "user",
          acquiredAt: "2026-01-01T00:00:00.000Z",
          expiresAt: "2026-01-01T00:01:30.000Z",
          requestedBy: [],
        },
      ],
      document,
    );
    expect(locks[0]).toMatchObject({
      sheetName: "Custos",
      holderUserId: "bob",
      holderName: "Bob",
    });
    const presence = toViewPresence([
      {
        actorId: "alice",
        actorName: "Alice",
        actorKind: "user",
        color: "#059669",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    expect(presence[0]).toMatchObject({ name: "Alice", color: "#059669" });
    const versions = toViewVersions([
      {
        id: "v2",
        documentId: "doc-1",
        versionNumber: 2,
        actorId: "alice",
        actorName: "Alice",
        actorKind: "user",
        summary: "1 célula mudou",
        diff: {
          summary: "1 célula mudou",
          cellChanges: [
            {
              sheetId: "s1",
              sheetName: "Custos",
              cell: "B2",
              before: "120",
              after: "140",
            },
          ],
          docChanges: [],
        },
        snapshot: document.snapshot as never,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    expect(versions[0]!.diffs[0]).toMatchObject({
      sheetName: "Custos",
      location: "B2",
      before: "120",
      after: "140",
    });
  });
});
