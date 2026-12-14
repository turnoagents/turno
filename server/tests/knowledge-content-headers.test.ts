import { expect, test } from "bun:test";
import { documentContentHeaders } from "../src/knowledge/routes";

test("a PDF, an image or plain text opens inline, sandboxed and unsniffed", () => {
  for (const type of [
    "application/pdf",
    "image/png",
    "text/csv",
    "text/plain; charset=utf-8",
  ]) {
    const headers = documentContentHeaders("Relatório.pdf", type);
    expect(headers["content-disposition"]).toStartWith("inline;");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["content-security-policy"]).toContain("sandbox");
  }
});

test("HTML, SVG or anything unknown goes down as bytes, never rendered on the app's origin", () => {
  for (const type of [
    "text/html",
    "image/svg+xml",
    "application/xhtml+xml",
    "",
    undefined,
  ]) {
    const headers = documentContentHeaders("pagina.html", type);
    expect(headers["content-type"]).toBe("application/octet-stream");
    expect(headers["content-disposition"]).toStartWith("attachment;");
  }
});

test("a name with accents, quotes or line breaks cannot break the header", () => {
  const headers = documentContentHeaders(
    'Relatório "final"\r\nX-Evil: 1.pdf',
    "application/pdf",
  );
  const disposition = headers["content-disposition"] ?? "";
  expect(disposition).not.toMatch(/[\r\n]/);
  expect(disposition).toContain("filename*=UTF-8''Relat%C3%B3rio");
  expect(() => new Headers(headers)).not.toThrow();
});
