import { expect, test } from "bun:test";
import {
  IconFile,
  IconFileCode,
  IconFileTypeCsv,
  IconFileTypeTxt,
  IconFileTypeXls,
  IconFileZip,
  IconJson,
  IconMarkdown,
  IconPhoto,
} from "@tabler/icons-react";
import {
  deliveredFileUrl,
  deliveredPreviewUrl,
  fileKindIcon,
  fileKindLabel,
  fileKindOfAttachment,
  fileKindTone,
  formatFileSize,
  isFileKind,
  readPreview,
} from "@/lib/files/delivered";

/**
 * The small conversions the delivered file's screen shares, and the narrowing it does on anything
 * the server sends.
 */

test("sizes are decimal, in the language's punctuation", () => {
  expect(formatFileSize(0, "pt-BR")).toBe("0 B");
  expect(formatFileSize(820, "pt-BR")).toBe("820 B");
  expect(formatFileSize(12_400, "pt-BR")).toBe("12,4 KB");
  expect(formatFileSize(2_481_200, "pt-BR")).toBe("2,5 MB");
  expect(formatFileSize(12_400, "en")).toBe("12.4 KB");
  // A negative or a NaN is not a size; it answers the same "nothing" a zero does.
  expect(formatFileSize(-5, "pt-BR")).toBe("0 B");
  expect(formatFileSize(Number.NaN, "pt-BR")).toBe("0 B");
});

test("the kind is named in the word a person uses, not the mime type", () => {
  expect(fileKindLabel("spreadsheet", "contas.xlsx")).toBe("Excel");
  expect(fileKindLabel("spreadsheet", "contas.csv")).toBe("CSV");
  expect(fileKindLabel("document", "proposta.docx")).toBe("Word");
  expect(fileKindLabel("pdf", "relatorio.pdf")).toBe("PDF");
  expect(fileKindLabel("code", "totais.ts")).toBe("Text");
  expect(fileKindLabel("none", "pacote.zip")).toBe("ZIP");
  expect(fileKindLabel("none", "arquivo")).toBe("File");
});

test("the URLs are the pair the server scopes by channel and file", () => {
  expect(deliveredFileUrl("canal 1", "file-2")).toBe(
    "/api/channels/canal%201/files/file-2",
  );
  expect(deliveredPreviewUrl("canal 1", "file-2")).toBe(
    "/api/channels/canal%201/files/file-2/preview",
  );
});

test("a kind off the wire is checked, not cast", () => {
  expect(isFileKind("pdf")).toBe(true);
  expect(isFileKind("executable")).toBe(false);
  expect(isFileKind(undefined)).toBe(false);
});

test("a preview is accepted only when it has the fields the panel draws", () => {
  const valid = {
    id: "file-1",
    name: "a.pdf",
    size: 10,
    mimeType: "application/pdf",
    kind: "pdf" as const,
  };
  expect(readPreview(valid)).toEqual(valid);
  expect(readPreview({ ...valid, id: "" })).toBeNull();
  expect(readPreview({ ...valid, name: undefined })).toBeNull();
  expect(readPreview({ ...valid, size: "10" })).toBeNull();
  expect(readPreview({ ...valid, kind: "executable" })).toBeNull();
  expect(readPreview(null)).toBeNull();
});

test("a text file named as one is text even without a media type (#687)", () => {
  // The CEO's TXT tile: sent with no media type, it fell to "none" and the plain grey file.
  expect(fileKindOfAttachment("AAA-QA-Anexo-682.txt")).toBe("code");
  expect(fileKindOfAttachment("dados.json")).toBe("code");
  expect(fileKindOfAttachment("script.py", "")).toBe("code");
  // A key every object has is not an extension.
  expect(fileKindOfAttachment("estranho.constructor")).toBe("none");
  expect(fileKindOfAttachment("pacote.zip")).toBe("none");
});

test("each format has its own mark, decided by the name inside the kind (#687)", () => {
  expect(fileKindIcon("code", "notas.txt")).toBe(IconFileTypeTxt);
  expect(fileKindIcon("code", "servidor.log")).toBe(IconFileTypeTxt);
  expect(fileKindIcon("code", "dados.json")).toBe(IconJson);
  expect(fileKindIcon("code", "totais.ts")).toBe(IconFileCode);
  expect(fileKindIcon("spreadsheet", "contas.csv")).toBe(IconFileTypeCsv);
  expect(fileKindIcon("spreadsheet", "contas.xlsx")).toBe(IconFileTypeXls);
  expect(fileKindIcon("image", "foto.png")).toBe(IconPhoto);
  expect(fileKindIcon("markdown", "STATUS.md")).toBe(IconMarkdown);
  expect(fileKindIcon("none", "pacote.zip")).toBe(IconFileZip);
  expect(fileKindIcon("none", "arquivo")).toBe(IconFile);
  // Without a name the kind alone still draws, as every caller did before.
  expect(fileKindIcon("code")).toBe(IconFileCode);
  expect(fileKindTone("none", "pacote.zip")).not.toBe(
    fileKindTone("none", "x"),
  );
});
