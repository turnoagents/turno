import { describe, expect, test } from "bun:test";
import ExcelJS from "exceljs";
import { strToU8, zipSync } from "fflate";
import {
  chunkParts,
  countTokens,
  MAX_CHUNK_TOKENS,
} from "../src/knowledge/chunk";
import { extractDocument } from "../src/knowledge/extract";
import { sniffDocument } from "../src/knowledge/sniff";
import { KnowledgeError } from "../src/knowledge/types";

function pdfWithText(text: string): Uint8Array {
  const stream = `BT /F1 24 Tf 100 700 Td (${text}) Tj ET`;
  const body = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>
endobj
4 0 obj
<< /Length ${stream.length} >>
stream
${stream}
endstream
endobj
5 0 obj
<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>
endobj
trailer << /Size 6 /Root 1 0 R >>
%%EOF`;
  return new TextEncoder().encode(body);
}

function docxWithParagraphs(paragraphs: readonly string[]): Uint8Array {
  const body = paragraphs
    .map((paragraph) => `<w:p><w:r><w:t>${paragraph}</w:t></w:r></w:p>`)
    .join("");
  return zipSync({
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    "word/document.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    ),
  });
}

describe("document sniffing", () => {
  test("the bytes decide the type, not the extension", () => {
    const text = new TextEncoder().encode("Ação de cobrança");
    expect(sniffDocument(text, "nota.pdf").kind).toBe("text");
    expect(sniffDocument(pdfWithText("Olá"), "nota.txt").kind).toBe("pdf");
  });

  test("a DOCX is recognised by its package, not its name", () => {
    const bytes = docxWithParagraphs(["Olá"]);
    const sniffed = sniffDocument(bytes, "arquivo.bin");
    expect(sniffed.kind).toBe("docx");
    expect(sniffed.entries).toContain("word/document.xml");
  });

  test("a plain text file named .csv is parsed as CSV", () => {
    const bytes = new TextEncoder().encode("nome,valor\ncafé,10");
    expect(sniffDocument(bytes, "dados.csv").kind).toBe("csv");
  });

  test("an Office archive that expands past the entry budget is refused", () => {
    const huge = new Uint8Array(51 * 1024 * 1024);
    const bytes = zipSync({ "word/document.xml": huge });
    try {
      sniffDocument(bytes, "bomba.docx");
      throw new Error("should have refused");
    } catch (error) {
      expect(error).toBeInstanceOf(KnowledgeError);
      expect((error as KnowledgeError).code).toBe(
        "document_zip_entry_too_large",
      );
    }
  });

  test("an unsupported binary is refused with a stable code", () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00]);
    try {
      sniffDocument(bytes, "imagem.png");
      throw new Error("should have refused");
    } catch (error) {
      expect((error as KnowledgeError).code).toBe("document_unsupported");
    }
  });
});

describe("document extraction", () => {
  test("a PDF keeps the page as its citation locator", async () => {
    const bytes = pdfWithText("Hello knowledge");
    const extracted = await extractDocument({ bytes, kind: "pdf", text: null });
    expect(extracted.pageCount).toBe(1);
    expect(extracted.parts[0]?.locator).toEqual({ page: 1 });
    expect(extracted.parts[0]?.text).toContain("Hello knowledge");
  });

  test("a DOCX keeps paragraph ranges", async () => {
    const bytes = docxWithParagraphs([
      "Primeiro parágrafo.",
      "Segundo parágrafo.",
    ]);
    const extracted = await extractDocument({
      bytes,
      kind: "docx",
      text: null,
    });
    expect(extracted.parts[0]?.locator).toEqual({ paragraphs: [1, 2] });
    expect(extracted.parts[0]?.text).toContain("Primeiro");
    expect(extracted.parts[0]?.text).toContain("Segundo");
  });

  test("an XLSX keeps the sheet and row range", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Preços");
    sheet.addRow(["Produto", "Preço"]);
    sheet.addRow(["Café", "10"]);
    const buffer = await workbook.xlsx.writeBuffer();
    const bytes = new Uint8Array(buffer as ArrayBuffer);
    const extracted = await extractDocument({
      bytes,
      kind: "xlsx",
      text: null,
    });
    expect(extracted.parts[0]?.locator).toEqual({
      sheet: "Preços",
      rows: [1, 2],
    });
    expect(extracted.parts[0]?.text).toContain("Café");
  });

  test("a CSV keeps row ranges and reads accents", async () => {
    const bytes = new TextEncoder().encode("nome;valor\ncafé;10\nchá;8");
    const extracted = await extractDocument({ bytes, kind: "csv", text: null });
    expect(extracted.parts[0]?.locator).toEqual({ rows: [1, 3] });
    expect(extracted.parts[0]?.text).toContain("café");
  });

  test("a scanned PDF with no text is a named failure, not an empty document", async () => {
    const bytes = pdfWithText("");
    try {
      await extractDocument({ bytes, kind: "pdf", text: null });
      throw new Error("should have refused");
    } catch (error) {
      expect(error).toBeInstanceOf(KnowledgeError);
      expect((error as KnowledgeError).code).toBe("document_no_text");
    }
  });
});

describe("chunking", () => {
  test("a long passage is split with overlap and bounded tokens", () => {
    const paragraph =
      "A política de devolução vale para toda compra feita na loja. ".repeat(
        200,
      );
    const chunks = chunkParts([{ text: paragraph, locator: { page: 1 } }]);
    expect(chunks.length).toBeGreaterThan(1);
    expect(
      chunks.every((chunk) => chunk.tokenCount <= MAX_CHUNK_TOKENS + 80),
    ).toBe(true);
    expect(chunks.every((chunk) => chunk.locator.page === 1)).toBe(true);
    expect(new Set(chunks.map((chunk) => chunk.content)).size).toBe(
      chunks.length,
    );
  });

  test("short paragraphs become one passage", () => {
    const chunks = chunkParts([
      {
        text: "Primeiro parágrafo.\n\nSegundo parágrafo.",
        locator: { page: 2 },
      },
    ]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.tokenCount).toBe(
      countTokens("Primeiro parágrafo.\n\nSegundo parágrafo."),
    );
  });
});
