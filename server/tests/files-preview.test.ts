import { describe, expect, test } from "bun:test";
import { buildPreview, parseCsv } from "../src/files/preview";

/*
 * Every type in the F1 table, decided from bytes.
 *
 * The fixtures are minimal but real enough to carry the signature: a PDF header, a one-pixel PNG, a
 * RIFF/WEBP header. The point of each test is the `kind`, because that is what the panel switches on
 * and what the card is drawn from.
 */

const text = (value: string) => new TextEncoder().encode(value);

const PDF = text("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n%%EOF\n");
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48,
  0x44, 0x52,
]);
const WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
  0x38, 0x20,
]);

const preview = (name: string, mimeType: string, bytes: Uint8Array) =>
  buildPreview({ id: "f1", name, mimeType, bytes });

describe("what the panel is told to draw", () => {
  test("a PDF is a pdf", async () => {
    const result = await preview("q3.pdf", "application/pdf", PDF);
    expect(result.kind).toBe("pdf");
    expect(result.size).toBe(PDF.byteLength);
  });

  test("a PNG is an image, and its real type is reported", async () => {
    const result = await preview("shot.png", "application/octet-stream", PNG);
    expect(result.kind).toBe("image");
    expect(result.mimeType).toBe("image/png");
  });

  test("a WEBP is an image", async () => {
    expect((await preview("a.webp", "", WEBP)).kind).toBe("image");
  });

  test("a CSV is a spreadsheet with one sheet", async () => {
    const bytes = text('name,qty\n"Acme, Inc",3\nBeta,4\n');
    const result = await preview("orders.csv", "text/csv", bytes);
    expect(result.kind).toBe("spreadsheet");
    expect(result.sheets?.[0]?.name).toBe("orders");
    expect(result.sheets?.[0]?.rows).toEqual([
      ["name", "qty"],
      ["Acme, Inc", "3"],
      ["Beta", "4"],
    ]);
    expect(result.sheets?.[0]?.totalRows).toBe(3);
  });

  test("markdown is markdown, with its text", async () => {
    const result = await preview(
      "notes.md",
      "text/markdown",
      text("# Hi\n\nthere"),
    );
    expect(result.kind).toBe("markdown");
    expect(result.text).toBe("# Hi\n\nthere");
  });

  test("code is code, with the highlighter's language", async () => {
    const result = await preview("app.ts", "text/plain", text("const a = 1;"));
    expect(result.kind).toBe("code");
    expect(result.language).toBe("typescript");
    expect(result.text).toBe("const a = 1;");
  });

  test("html is html and its text is carried, never rendered by the preview", async () => {
    const html = "<!doctype html><script>alert(1)</script>";
    const result = await preview("page.html", "text/html", text(html));
    expect(result.kind).toBe("html");
    // The field a frame would load is absent: the panel shows this in a sandboxed frame itself.
    expect(result.html).toBeUndefined();
    expect(result.text).toContain("alert(1)");
  });

  test("a long text file is cut and says so", async () => {
    const long = "x".repeat(512 * 1024 + 10);
    const result = await preview("big.log", "text/plain", text(long));
    expect(result.kind).toBe("code");
    expect(result.truncated).toBe(true);
    expect(result.text?.length).toBe(512 * 1024);
  });

  test("a text file that fits is not marked truncated", async () => {
    const result = await preview("small.txt", "text/plain", text("hi"));
    expect(result.truncated).toBeUndefined();
  });

  test("a zip that is not an Office file is a card", async () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
    const result = await preview("bundle.zip", "application/zip", zip);
    expect(result.kind).toBe("none");
  });

  test("binary bytes with a text name are not shown as text", async () => {
    const binary = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0xff, 0xfe]);
    const result = await preview("nope.txt", "text/plain", binary);
    expect(result.kind).toBe("none");
  });

  test("a .pdf that is really text is not shown as a PDF", async () => {
    const result = await preview(
      "fake.pdf",
      "application/pdf",
      text("just words"),
    );
    // No %PDF- signature, so it falls through to text.
    expect(result.kind).not.toBe("pdf");
  });
});

describe("reading a CSV", () => {
  test("quotes, doubled quotes and CRLF", () => {
    expect(parseCsv('a,"b ""quoted""",c\r\n1,2,3')).toEqual([
      ["a", 'b "quoted"', "c"],
      ["1", "2", "3"],
    ]);
  });

  test("a final row with no newline still arrives", () => {
    expect(parseCsv("a,b\n1,2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  test("an empty field is an empty string, not a missing cell", () => {
    expect(parseCsv("a,,c")).toEqual([["a", "", "c"]]);
  });
});
