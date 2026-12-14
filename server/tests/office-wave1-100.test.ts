import { describe, expect, test } from "bun:test";
import ExcelJS from "exceljs";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { Hono } from "hono";
import {
  MAX_NUM_FMT_LENGTH,
  MAX_SHEET_MERGES,
  MAX_SHEET_STYLED_CELLS,
  type OfficeDocumentSnapshot,
  type OfficeWorkbookSnapshot,
  officeDocumentSnapshotSchema,
  officeWorkbookSnapshotSchema,
} from "../../shared/office";
import {
  exportDocumentToDocx,
  exportOfficeSnapshot,
  importOfficeBuffer,
} from "../src/office/convert";
import { createOfficeRoutes } from "../src/office/routes";
import {
  createOfficeStore,
  type OfficeActorContext,
} from "../src/office/store";

const alice: OfficeActorContext = { id: "alice", name: "Alice", kind: "user" };
const bob: OfficeActorContext = { id: "bob", name: "Bob", kind: "user" };

function unzipTextEntries(buffer: Buffer): Record<string, string> {
  const unzipped = unzipSync(new Uint8Array(buffer));
  const out: Record<string, string> = {};
  for (const [name, data] of Object.entries(unzipped)) {
    out[name] = strFromU8(data);
  }
  return out;
}

describe("Task 100 — Word (.docx) rich export and round-trip", () => {
  test("exports bold, italic, underline, strike, inline code, links, alignment, nested lists, and table header", async () => {
    const html = [
      '<h1 style="text-align: center">Contrato de Serviço</h1>',
      '<p style="text-align: right">Texto <strong>negrito</strong>, <em>itálico</em>, <u>sublinhado</u>, <s>riscado</s>, <code>bun test</code> e <a href="https://turno.example/docs">Documentação</a>.</p>',
      "<ul><li>Item A<ul><li>Subitem A1</li></ul></li><li>Item B</li></ul>",
      "<ol><li>Passo 1</li><li>Passo 2</li></ol>",
      "<table><thead><tr><th>Coluna 1</th><th>Coluna 2</th></tr></thead><tbody><tr><td>Valor 1</td><td>Valor 2</td></tr></tbody></table>",
    ].join("");

    const snapshot: OfficeDocumentSnapshot = {
      kind: "docx",
      title: "Contrato de Serviço",
      html,
      blocks: [],
      wordCount: 25,
    };

    const exported = await exportOfficeSnapshot(snapshot, "docx");
    const files = unzipTextEntries(exported.buffer);
    const docXml = files["word/document.xml"] ?? "";
    const relsXml = files["word/_rels/document.xml.rels"] ?? "";
    const numXml = files["word/numbering.xml"] ?? "";

    expect(docXml).toContain("<w:b/>");
    expect(docXml).toContain("<w:i/>");
    expect(docXml).toContain('<w:u w:val="single"/>');
    expect(docXml).toContain("<w:strike/>");
    expect(docXml).toContain("Courier New");
    expect(docXml).toContain("<w:hyperlink");
    expect(relsXml).toContain('Target="https://turno.example/docs"');
    expect(relsXml).toContain('TargetMode="External"');
    expect(docXml).toContain('<w:jc w:val="center"/>');
    expect(docXml).toContain('<w:jc w:val="right"/>');
    expect(docXml).toContain("<w:numPr>");
    expect(docXml).toContain('<w:ilvl w:val="1"/>');
    expect(numXml).toContain("<w:numbering");
    expect(numXml).toContain("decimal");
    expect(numXml).toContain("bullet");
    expect(docXml).toContain("<w:tblHeader/>");
  });

  test("round-trips formatted .docx preserving bold, links, lists, and table header", async () => {
    const html = [
      "<h1>Plano</h1>",
      '<p>Verifique <strong>importante</strong> em <a href="https://example.org/guia">Guia Oficial</a>.</p>',
      "<ul><li>Primeiro item</li><li>Segundo item</li></ul>",
      "<table><thead><tr><th>Item</th><th>Status</th></tr></thead><tbody><tr><td>Entrega</td><td>Pronto</td></tr></tbody></table>",
    ].join("");

    const initial: OfficeDocumentSnapshot = {
      kind: "docx",
      title: "Plano",
      html,
      blocks: [],
      wordCount: 15,
    };

    const exported1 = await exportOfficeSnapshot(initial, "docx");
    const imported1 = await importOfficeBuffer(
      "docx",
      exported1.buffer,
      "plano",
    );
    expect(imported1.kind).toBe("docx");
    if (imported1.kind !== "docx") return;

    expect(imported1.html).toContain("<strong>importante</strong>");
    expect(imported1.html).toContain('href="https://example.org/guia"');
    expect(imported1.html).toContain("<li>Primeiro item</li>");
    expect(imported1.html).toContain("<table>");

    const exported2 = await exportOfficeSnapshot(imported1, "docx");
    const files2 = unzipTextEntries(exported2.buffer);
    const docXml2 = files2["word/document.xml"] ?? "";
    const relsXml2 = files2["word/_rels/document.xml.rels"] ?? "";
    expect(docXml2).toContain("<w:b/>");
    expect(docXml2).toContain("<w:hyperlink");
    expect(relsXml2).toContain("https://example.org/guia");
    expect(docXml2).toContain("<w:numPr>");
    expect(docXml2).toContain("<w:tblHeader/>");
  });

  test("falls back to blocks for legacy document snapshots without html", async () => {
    const legacy: OfficeDocumentSnapshot = {
      kind: "docx",
      title: "Legado",
      html: "",
      blocks: [
        { id: "b1", type: "heading", level: 2, text: "Seção Antiga" },
        { id: "b2", type: "paragraph", text: "Parágrafo legado" },
        { id: "b3", type: "list_item", text: "Item legado" },
      ],
      wordCount: 6,
    };

    const exported = await exportOfficeSnapshot(legacy, "docx");
    const files = unzipTextEntries(exported.buffer);
    const docXml = files["word/document.xml"] ?? "";
    expect(docXml).toContain("Seção Antiga");
    expect(docXml).toContain("Parágrafo legado");
    expect(docXml).toContain("Item legado");
  });

  test("HTTP open + export route preserves an embedded .docx image in word/media/image1.png", async () => {
    const png = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
    ]);
    const sourceDocx = exportDocumentToDocx(
      {
        kind: "docx",
        title: "Com Imagem",
        html: '<p>Antes</p><img src="attachment:img-http" alt="foto">',
        blocks: [],
        wordCount: 1,
      },
      { attachments: { "img-http": { bytes: png, mimeType: "image/png" } } },
    );

    const store = createOfficeStore(null);
    const app = new Hono();
    app.route(
      "/api/office",
      createOfficeRoutes({
        store,
        requireUser: async (c, next) => {
          c.set("actor", {
            id: alice.id,
            name: alice.name,
            email: "alice@example.test",
          } as never);
          await next();
        },
      }),
    );

    const openRes = await app.request("/api/office/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileId: "docx-img-http-100",
        fileName: "com-imagem.docx",
        contentBase64: Buffer.from(sourceDocx).toString("base64"),
      }),
    });
    expect(openRes.status).toBe(201);
    const opened = (await openRes.json()) as { document: { id: string } };

    const exportRes = await app.request(
      `/api/office/${opened.document.id}/export?format=docx`,
    );
    expect(exportRes.status).toBe(200);
    const exportedBytes = new Uint8Array(await exportRes.arrayBuffer());
    const media = Object.keys(unzipSync(exportedBytes)).filter((key) =>
      key.startsWith("word/media/"),
    );
    expect(media).toContain("word/media/image1.png");
  });
});

describe("Task 100 — Excel (.xlsx) styles, layout and validation", () => {
  test("exports and re-imports full cell styles, custom numFmt, merges, widths, heights, and freeze panes", async () => {
    const wb: OfficeWorkbookSnapshot = {
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Resumo",
          rowCount: 6,
          colCount: 4,
          frozenRows: 1,
          frozenCols: 2,
          merges: ["A1:B1"],
          columnWidths: { A: 140, B: 100 },
          rowHeights: { "1": 30, "2": 22 },
          cells: {
            A1: {
              value: "Relatório Mensal",
              format: {
                bold: true,
                italic: true,
                underline: true,
                strike: true,
                textColor: "#FFFFFF",
                fillColor: "#1F4E78",
                align: "center",
                vAlign: "middle",
                wrap: true,
                borders: {
                  top: { style: "thin", color: "#000000" },
                  bottom: { style: "medium", color: "#112233" },
                },
              },
            },
            B2: {
              value: 1234.5,
              format: {
                numFmt: '"R$" #,##0.00',
                align: "right",
              },
            },
            C2: {
              formula: "=B2*2",
              value: 2469,
              format: {
                bold: true,
                numFmt: "#,##0.00",
              },
            },
          },
        },
      ],
    };

    expect(officeWorkbookSnapshotSchema.safeParse(wb).success).toBe(true);

    const exported = await exportOfficeSnapshot(wb, "xlsx");
    const parsed = new ExcelJS.Workbook();
    await parsed.xlsx.load(exported.buffer as unknown as ArrayBuffer);
    const ws = parsed.getWorksheet("Resumo");
    expect(ws).toBeDefined();
    const a1 = ws!.getCell("A1");
    expect(a1.font?.bold).toBe(true);
    expect(a1.font?.italic).toBe(true);
    expect(a1.font?.underline).toBe(true);
    expect(a1.font?.strike).toBe(true);
    expect(a1.alignment?.horizontal).toBe("center");
    expect(a1.alignment?.vertical).toBe("middle");
    expect(a1.alignment?.wrapText).toBe(true);
    expect(a1.border?.top?.style).toBe("thin");
    expect(a1.border?.bottom?.style).toBe("medium");
    expect(ws!.getCell("B2").numFmt).toBe('"R$" #,##0.00');
    expect(ws!.views?.[0]).toMatchObject({
      state: "frozen",
      ySplit: 1,
      xSplit: 2,
    });

    const reimported = await importOfficeBuffer(
      "xlsx",
      exported.buffer,
      "resumo",
    );
    expect(reimported.kind).toBe("xlsx");
    if (reimported.kind !== "xlsx") return;
    const sheet = reimported.sheets[0]!;
    expect(sheet.frozenRows).toBe(1);
    expect(sheet.frozenCols).toBe(2);
    expect(sheet.merges).toContain("A1:B1");
    expect(sheet.columnWidths?.["1"]).toBeGreaterThanOrEqual(120);
    expect(sheet.rowHeights?.["1"]).toBe(30);
    expect(sheet.cells.A1?.format).toMatchObject({
      bold: true,
      italic: true,
      underline: true,
      strike: true,
      textColor: "#FFFFFF",
      fillColor: "#1F4E78",
      align: "center",
      vAlign: "middle",
      wrap: true,
    });
    expect(sheet.cells.A1?.format?.borders?.bottom?.style).toBe("medium");
    expect(sheet.cells.B2?.format?.numFmt).toBe('"R$" #,##0.00');
  });

  test("accepts legacy workbook snapshots without new style/layout fields", async () => {
    const legacy = {
      kind: "xlsx" as const,
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Dados",
          rowCount: 2,
          colCount: 2,
          cells: { A1: { value: "Nome" }, B1: { value: 42 } },
        },
      ],
    };
    expect(officeWorkbookSnapshotSchema.safeParse(legacy).success).toBe(true);
    const exported = await exportOfficeSnapshot(legacy, "xlsx");
    expect(exported.buffer.byteLength).toBeGreaterThan(100);
  });

  test("rejects invalid colors, oversized numFmt, too many merges, and too many styled cells", () => {
    const badColor = officeWorkbookSnapshotSchema.safeParse({
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "A",
          rowCount: 1,
          colCount: 1,
          cells: { A1: { value: 1, format: { fillColor: "not-a-hex" } } },
        },
      ],
    });
    expect(badColor.success).toBe(false);

    const giantNumFmt = officeWorkbookSnapshotSchema.safeParse({
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "A",
          rowCount: 1,
          colCount: 1,
          cells: {
            A1: {
              value: 1,
              format: { numFmt: "0".repeat(MAX_NUM_FMT_LENGTH + 1) },
            },
          },
        },
      ],
    });
    expect(giantNumFmt.success).toBe(false);

    const tooManyMerges = officeWorkbookSnapshotSchema.safeParse({
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "A",
          rowCount: 600,
          colCount: 2,
          merges: Array.from(
            { length: MAX_SHEET_MERGES + 1 },
            (_, i) => `A${i + 1}:B${i + 1}`,
          ),
          cells: {},
        },
      ],
    });
    expect(tooManyMerges.success).toBe(false);

    const tooManyStyledCells: Record<
      string,
      { value: number; format: { bold: boolean } }
    > = {};
    for (let i = 0; i < MAX_SHEET_STYLED_CELLS + 1; i += 1) {
      tooManyStyledCells[`A${i + 1}`] = { value: i, format: { bold: true } };
    }
    const styledOverflow = officeWorkbookSnapshotSchema.safeParse({
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "A",
          rowCount: MAX_SHEET_STYLED_CELLS + 2,
          colCount: 1,
          cells: tooManyStyledCells,
        },
      ],
    });
    expect(styledOverflow.success).toBe(false);
  });

  test("neutralizes unsafe external formulas on .xlsx export and rejects oversized zip payloads", async () => {
    const wb: OfficeWorkbookSnapshot = {
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Seguranca",
          rowCount: 3,
          colCount: 1,
          cells: {
            A1: { formula: "=prog|'arg'!A0", value: "text" },
            A2: { formula: '=WEBSERVICE("https://example.test")', value: "" },
            A3: { value: "normal" },
          },
        },
      ],
    };

    const exported = await exportOfficeSnapshot(wb, "xlsx");
    const parsed = new ExcelJS.Workbook();
    await parsed.xlsx.load(exported.buffer as unknown as ArrayBuffer);
    const ws = parsed.getWorksheet("Seguranca")!;
    expect(ws.getCell("A1").formula).toBeUndefined();
    expect(String(ws.getCell("A1").value)).toContain("prog|");
    expect(ws.getCell("A2").formula).toBeUndefined();

    const oversizedZip = zipSync({
      "xl/workbook.xml": new Uint8Array(60 * 1024 * 1024),
    });
    await expect(
      importOfficeBuffer("xlsx", Buffer.from(oversizedZip), "oversized"),
    ).rejects.toMatchObject({ code: "TOO_LARGE" });
  });
});

describe("Task 100 — Optimistic concurrency (409 VERSION_CONFLICT)", () => {
  test("returns 409 VERSION_CONFLICT when a human saves against an outdated version", async () => {
    const store = createOfficeStore(null);
    const initial: OfficeDocumentSnapshot = {
      kind: "docx",
      title: "Nota",
      html: "<p>v1</p>",
      blocks: [{ id: "b1", type: "paragraph", text: "v1" }],
      wordCount: 1,
    };
    expect(officeDocumentSnapshotSchema.safeParse(initial).success).toBe(true);

    const doc = await store.openOrCreateFromFile({
      fileId: "conflict-doc-100",
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Nota",
      fileName: "nota.docx",
      kind: "docx",
      sizeBytes: 100,
      snapshot: initial,
    });
    await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "person",
      scopeId: bob.id,
      scopeLabel: "Bob",
      role: "edit",
    });

    await store.saveSnapshot({
      documentId: doc.id,
      actor: alice,
      expectedVersion: 1,
      snapshot: { ...initial, html: "<p>v2 por Alice</p>" },
    });

    await expect(
      store.saveSnapshot({
        documentId: doc.id,
        actor: bob,
        expectedVersion: 1,
        snapshot: { ...initial, html: "<p>edição offline do Bob</p>" },
      }),
    ).rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" });

    const current = await store.getDocument(doc.id, alice);
    expect(current.document.currentVersion).toBe(2);
    expect(
      current.document.snapshot.kind === "docx" &&
        current.document.snapshot.html,
    ).toBe("<p>v2 por Alice</p>");
  });
});
