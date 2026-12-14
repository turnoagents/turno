import { describe, expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { buildPreview } from "../src/files/preview";

/*
 * The two conversions F1 asks the server to do, run for real: a docx through mammoth and the
 * sanitizer, and the preview of a spreadsheet through ExcelJS.
 *
 * The docx here is a real Office package built the same way the knowledge tests build theirs, with a
 * paragraph that a careless renderer would treat as markup. The acceptance criterion is exact: what
 * comes out has no script in it.
 */

function docx(paragraphs: readonly string[]): Uint8Array {
  const body = paragraphs
    .map(
      (paragraph) =>
        // The text is XML-escaped the way a real Word file would carry it. A raw `<script>` in
        // `document.xml` is not a document Word could have produced, and mammoth refuses it — the
        // point of the test below is what happens to a real one, not to a malformed package.
        `<w:p><w:r><w:t xml:space="preserve">${escapeXml(paragraph)}</w:t></w:r></w:p>`,
    )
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

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

describe("a Word document the Bot delivered", () => {
  test("becomes HTML the panel can show", async () => {
    const bytes = docx(["Quarterly report", "Revenue was up."]);
    const result = await buildPreview({
      id: "d1",
      name: "report.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      bytes,
    });
    expect(result.kind).toBe("document");
    expect(result.html).toContain("Quarterly report");
    expect(result.html).toContain("Revenue was up.");
  });

  test("a script in the document does not survive the conversion", async () => {
    /*
     * THE ACCEPTANCE CRITERION, exactly: the document text says `<script>`, and what comes out has
     * no script element in it. Two things make that true, and this checks the outcome rather than
     * either mechanism: mammoth escapes text it does not understand, and `boundHtml` drops any
     * script element that did get through. The words either side still arrive, so the person loses
     * nothing they needed.
     */
    const bytes = docx([
      "Before",
      '<script>alert("delivered")</script>',
      "After",
    ]);
    const result = await buildPreview({
      id: "d2",
      name: "evil.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      bytes,
    });
    expect(result.kind).toBe("document");
    expect(result.html?.toLowerCase()).not.toContain("<script");
    expect(result.html).toContain("Before");
    expect(result.html).toContain("After");
  });
});

describe("a spreadsheet the Bot delivered", () => {
  test("csv rows become one sheet with a total", async () => {
    const result = await buildPreview({
      id: "s1",
      name: "orders.csv",
      mimeType: "text/csv",
      bytes: strToU8("product,qty\nalpha,2\nbeta,5\n"),
    });
    expect(result.kind).toBe("spreadsheet");
    expect(result.sheets?.[0]?.totalRows).toBe(3);
    expect(result.sheets?.[0]?.rows[1]).toEqual(["alpha", "2"]);
  });
});
