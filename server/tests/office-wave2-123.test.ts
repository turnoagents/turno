import { describe, expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { Hono } from "hono";
import type {
  OfficeDocumentSnapshot,
  OfficeWorkbookSnapshot,
} from "../../shared/office.js";
import type { AppVariables } from "../src/auth/guards.js";
import {
  exportDocumentToDocx,
  exportOfficeSnapshot,
  importOfficeBuffer,
} from "../src/office/convert.js";
import { createOfficeRoutes } from "../src/office/routes.js";
import { createOfficeStore } from "../src/office/store.js";

function createTestApp(complete?: (prompt: string) => Promise<string>) {
  const store = createOfficeStore(null);
  const app = new Hono<{ Variables: AppVariables }>();
  const office = createOfficeRoutes({
    store,
    complete,
    requireUser: async (c, next) => {
      c.set("actor", {
        id: "user-1",
        name: "Ana",
        email: "ana@empresa.com",
        role: "admin",
      } as AppVariables["actor"]);
      await next();
    },
  });
  app.route("/api/office", office);
  return { app, store };
}

describe("Office Wave 2 (#123): Excel freeze, merge & charts round-trip", () => {
  test("persists frozenRows, frozenCols, merges, and bar/line/pie charts across .xlsx export and re-import", async () => {
    const workbook: OfficeWorkbookSnapshot = {
      kind: "xlsx",
      activeSheetId: "sheet-1",
      sheets: [
        {
          id: "sheet-1",
          name: "Receita",
          rowCount: 10,
          colCount: 6,
          frozenRows: 1,
          frozenCols: 2,
          merges: ["A1:C1"],
          cells: {
            A1: { value: "Resumo Trimestral" },
            A2: { value: "Mês" },
            B2: { value: "Receita" },
            C2: { value: "Custo" },
            A3: { value: "Jan" },
            B3: { value: 1200 },
            C3: { value: 700 },
            A4: { value: "Fev" },
            B4: { value: 1500 },
            C4: { value: 850 },
            A5: { value: "Mar" },
            B5: { value: 1900 },
            C5: { value: 900 },
          },
          charts: [
            {
              id: "c-bar",
              type: "bar",
              title: "Receita por mês",
              dataRange: "A2:C5",
            },
            {
              id: "c-line",
              type: "line",
              title: "Tendência",
              dataRange: "A2:B5",
            },
            {
              id: "c-pie",
              type: "pie",
              title: "Participação",
              dataRange: "A2:B5",
            },
          ],
        },
      ],
    };

    const exported = await exportOfficeSnapshot(workbook, "xlsx");
    expect(exported.extension).toBe("xlsx");

    // Verify OOXML zip actually contains drawing & chart XML parts
    const entries = unzipSync(exported.buffer);
    expect(entries["xl/drawings/drawing1.xml"]).toBeDefined();
    expect(entries["xl/charts/chart1.xml"]).toBeDefined();
    expect(entries["xl/charts/chart2.xml"]).toBeDefined();
    expect(entries["xl/charts/chart3.xml"]).toBeDefined();
    const chart1Xml = strFromU8(entries["xl/charts/chart1.xml"]);
    expect(chart1Xml).toContain("<c:barChart>");
    expect(chart1Xml).toContain("Receita por mês");
    expect(strFromU8(entries["xl/charts/chart2.xml"])).toContain(
      "<c:lineChart>",
    );
    expect(strFromU8(entries["xl/charts/chart3.xml"])).toContain(
      "<c:pieChart>",
    );

    const reimported = await importOfficeBuffer(
      "xlsx",
      exported.buffer,
      "receita.xlsx",
    );
    expect(reimported.kind).toBe("xlsx");
    if (reimported.kind !== "xlsx") return;

    const sheet = reimported.sheets[0];
    expect(sheet.frozenRows).toBe(1);
    expect(sheet.frozenCols).toBe(2);
    expect(sheet.merges).toContain("A1:C1");
    expect(sheet.charts).toHaveLength(3);
    expect(sheet.charts?.[0]).toMatchObject({
      type: "bar",
      title: "Receita por mês",
      dataRange: "A2:C5",
    });
    expect(sheet.charts?.[1]).toMatchObject({
      type: "line",
      title: "Tendência",
      dataRange: "A2:B5",
    });
    expect(sheet.charts?.[2]).toMatchObject({
      type: "pie",
      title: "Participação",
      dataRange: "A2:B5",
    });
  });
});

describe("Office Wave 2 (#123): Word page break, header & footer round-trip", () => {
  test("exports and re-imports page breaks, header text, footer text, and page number field in .docx", async () => {
    const doc: OfficeDocumentSnapshot = {
      kind: "docx",
      title: "Relatorio",
      html: '<h1>Capa</h1><p>Primeira pagina.</p><hr data-page-break="true"><h2>Secao 2</h2><p>Segunda pagina.</p>',
      blocks: [
        { id: "b1", type: "heading", level: 1, text: "Capa" },
        { id: "b2", type: "paragraph", text: "Primeira pagina." },
        { id: "b3", type: "heading", level: 2, text: "Secao 2" },
        { id: "b4", type: "paragraph", text: "Segunda pagina." },
      ],
      wordCount: 7,
      headerText: "Turno — Relatório Confidencial",
      footerText: "Equipe Financeira",
      showPageNumber: true,
    };

    const docxBytes = exportDocumentToDocx(doc);
    const entries = unzipSync(docxBytes);
    expect(entries["word/document.xml"]).toBeDefined();
    expect(entries["word/header1.xml"]).toBeDefined();
    expect(entries["word/footer1.xml"]).toBeDefined();

    const docXml = strFromU8(entries["word/document.xml"]);
    expect(docXml).toContain('<w:br w:type="page"/>');
    expect(docXml).toContain("w:headerReference");
    expect(docXml).toContain("w:footerReference");

    const headerXml = strFromU8(entries["word/header1.xml"]);
    expect(headerXml).toContain("Turno — Relatório Confidencial");

    const footerXml = strFromU8(entries["word/footer1.xml"]);
    expect(footerXml).toContain("Equipe Financeira");
    expect(footerXml).toContain("<w:instrText");
    expect(footerXml).toContain("PAGE");

    const reimported = await importOfficeBuffer("docx", docxBytes, "Relatorio");
    expect(reimported.kind).toBe("docx");
    if (reimported.kind !== "docx") return;

    expect(reimported.html).toContain('<hr data-page-break="true">');
    expect(reimported.headerText).toBe("Turno — Relatório Confidencial");
    expect(reimported.footerText).toBe("Equipe Financeira");
    expect(reimported.showPageNumber).toBe(true);
  });
});

describe("Office Wave 2 (#123): Targeted edit on Word and Excel", () => {
  test("proposes before/after without modifying doc, accepts creating a new version, and discards leaving doc untouched", async () => {
    const prompts: string[] = [];
    const { app } = createTestApp(async (prompt) => {
      prompts.push(prompt);
      if (prompt.includes("Texto confuso original")) {
        return "Texto revisado com clareza.";
      }
      return "2500";
    });

    // 1. Open a Word document
    const openDocRes = await app.request("/api/office/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fileId: "f-doc-123",
        fileName: "proposta.docx",
        snapshot: {
          kind: "docx",
          title: "Proposta",
          html: "<p>Texto confuso original.</p>",
          blocks: [
            { id: "b1", type: "paragraph", text: "Texto confuso original." },
          ],
          wordCount: 3,
        },
      }),
    });
    expect(openDocRes.status).toBe(201);
    const openedDoc = (await openDocRes.json()) as {
      document: { id: string; currentVersion: number };
    };
    const docId = openedDoc.document.id;
    expect(openedDoc.document.currentVersion).toBe(1);

    // 2. Propose targeted edit -> preview before/after, doc version stays 1
    const proposeRes = await app.request(`/api/office/${docId}/edits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        selection: {
          kind: "doc_text",
          selectedText: "Texto confuso original.",
        },
        preset: "improve",
      }),
    });
    expect(proposeRes.status).toBe(201);
    const proposal = (await proposeRes.json()) as {
      editId: string;
      beforeText: string;
      proposedText: string;
      status: string;
    };
    expect(proposal.status).toBe("pending");
    expect(proposal.beforeText).toBe("Texto confuso original.");
    expect(proposal.proposedText).toBe("Texto revisado com clareza.");
    expect(prompts[0]).toContain("<quoted_data>");

    // Verify document is still at version 1 before accept
    const beforeAcceptDoc = (await (
      await app.request(`/api/office/${docId}`)
    ).json()) as {
      document: { currentVersion: number; snapshot: OfficeDocumentSnapshot };
    };
    expect(beforeAcceptDoc.document.currentVersion).toBe(1);
    expect(beforeAcceptDoc.document.snapshot.html).toContain(
      "Texto confuso original.",
    );

    // 3. Discard proposal -> nothing changes
    const discardRes = await app.request(
      `/api/office/${docId}/edits/${proposal.editId}/discard`,
      { method: "POST" },
    );
    expect(discardRes.status).toBe(200);
    const afterDiscardDoc = (await (
      await app.request(`/api/office/${docId}`)
    ).json()) as {
      document: { currentVersion: number; snapshot: OfficeDocumentSnapshot };
    };
    expect(afterDiscardDoc.document.currentVersion).toBe(1);
    expect(afterDiscardDoc.document.snapshot.html).toContain(
      "Texto confuso original.",
    );

    // 4. Propose again and Accept -> creates version 2 with updated text
    const propose2 = (await (
      await app.request(`/api/office/${docId}/edits`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          selection: {
            kind: "doc_text",
            selectedText: "Texto confuso original.",
          },
          instruction: "Deixe mais direto",
        }),
      })
    ).json()) as { editId: string };

    const acceptRes = await app.request(
      `/api/office/${docId}/edits/${propose2.editId}/accept`,
      { method: "POST" },
    );
    expect(acceptRes.status).toBe(200);
    const accepted = (await acceptRes.json()) as {
      status: string;
      document: { currentVersion: number; snapshot: OfficeDocumentSnapshot };
      version: { versionNumber: number };
    };
    expect(accepted.status).toBe("accepted");
    expect(accepted.document.currentVersion).toBe(2);
    expect(accepted.version.versionNumber).toBe(2);
    expect(accepted.document.snapshot.html).toContain(
      "Texto revisado com clareza.",
    );

    // 5. Targeted edit on an Excel cell
    const openSheetRes = await app.request("/api/office/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fileId: "f-xlsx-123",
        fileName: "orcamento.xlsx",
        snapshot: {
          kind: "xlsx",
          activeSheetId: "sheet-1",
          sheets: [
            {
              id: "sheet-1",
              name: "Orcamento",
              rowCount: 5,
              colCount: 3,
              cells: {
                A1: { value: "Meta" },
                B1: { value: 2000 },
              },
            },
          ],
        },
      }),
    });
    const openedSheet = (await openSheetRes.json()) as {
      document: { id: string };
    };
    const sheetDocId = openedSheet.document.id;

    const sheetProp = (await (
      await app.request(`/api/office/${sheetDocId}/edits`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          selection: {
            kind: "sheet_range",
            sheetId: "sheet-1",
            range: "B1",
          },
          instruction: "Aumente em 25%",
        }),
      })
    ).json()) as { editId: string; beforeText: string; proposedText: string };
    expect(sheetProp.beforeText).toBe("2000");
    expect(sheetProp.proposedText).toBe("2500");

    const sheetAccept = (await (
      await app.request(
        `/api/office/${sheetDocId}/edits/${sheetProp.editId}/accept`,
        { method: "POST" },
      )
    ).json()) as {
      document: { currentVersion: number; snapshot: OfficeWorkbookSnapshot };
    };
    expect(sheetAccept.document.currentVersion).toBe(2);
    expect(sheetAccept.document.snapshot.sheets[0].cells.B1?.value).toBe(2500);
  });
});
