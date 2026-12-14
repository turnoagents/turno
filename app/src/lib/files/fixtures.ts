import type { FilePreview } from "@openbot/shared/delivered-file";

/**
 * Stand-ins for the preview and the bytes of the nine kinds, for looking at the panel and for the
 * e2e that photographs each one before the server's delivery lands.
 *
 * THE SHAPES ARE THE CONTRACT'S (`shared/delivered-file.ts`), not invented ones: a fixture that
 * drifted from the server would prove the panel works against nothing. Nothing here is installed in
 * a normal build — the panel only calls these when a test installs them, and the real screen always
 * asks `/api/channels/:channelId/files/:fileId/preview`.
 *
 * THE FILES THEMSELVES ARE TINY AND REAL: a valid one-page PDF, a two-by-two PNG and a short
 * waveform are bytes this repository can generate, because a fixture that returns an empty Blob
 * would show the panel's error state and prove nothing about the viewer.
 */

/** One entry per kind, keyed by the file id the card carries. */
const PDF_BYTES = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj
trailer<</Root 1 0 R>>
%%EOF`;

/**
 * A 480×240 PNG with four coloured bars, base64.
 *
 * A REAL PICTURE RATHER THAN A PIXEL. The viewer is a plain `<img>`, so a 2×2 fixture passes a
 * `naturalWidth` assertion while showing the reviewer a blank rectangle; these bars make the
 * screenshot say what it is supposed to say.
 */
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAeAAAADwCAIAAABXFyDtAAAFt0lEQVR42u3UMQ2AUBBEwd/TIJCOBB/UeMAHsijgU2KD5SZ5CvZy03p/JEkfrJlAkgAtSQK0JAFakgRoSQK0JAnQkiRASxKgJUmAliRAS5IALUkCtCQBWpIEaEkCtCQJ0JIEaEkSoCVJgJYkQEuSAC1JgJYkAVqSBGhJArQkCdCSBGhJEqAlCdCKbZvuuFxNAjSgAS0BWoAGtARoAVoCtAANaAnQArQkQAMa0BKgBWhAS4AGNKAlQAvQgJYALUBLgLYCoAEtAVqABrQEaEADWgK0AA1oCdACtARoARrQEqAFaEmABjSgJUAL0ICWAC1AS4AWoAEtAVqAlgRoQANaArQADWgJ0IAGtARoARrQEqAFaAnQAjSgJUAL0JIADWhA1+zah7hcDdCABjSgAQ1oARrQgAY0oAENaAEa0AI0oAENaEAL0AI0oAVoQAMa0IAWoAENaEADGtCABjSgAS1AAxrQgAa0AC1AA1qABjSgAQ1oAVqABjSgAQ1oQAMa0AI0oAENaEADGtACNKAFaEADGtCAFqAFaECbANCABjSgAS1AAxrQgP470PNyxgVoQAMa0IAGNKAFaEADGtCABjSgAQ1oQAvQgAY0oAENaEADGtCAFqABDWhAAxrQgAY0oAENaEADGtCABrQADWhAAxrQgAY0oAENaAHa4QANaEADGtCABjSgAQ1oQAMa0IAWoAENaEADGtCABjSgAS1AAxrQgAY0oAENaEAD2u8BGtCABjSgAQ1oQAMa0IAGNKABDWhAC9CABjSgAQ1oQAMa0IAWoAENaEADGtCABjSgAQ1oQAMa0IAGtAANaEADGtCABjSgAQ1oARrQgAY0oAENaEADGtCABjSgAQ3omkCPxxoXoAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADWoAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSXAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAEtQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADmsuABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgBagAQ1oQAMa0IAGNKABDegKQEsSoCVJgJYkAVqSAC1JArQkAVqSBGhJArQkCdCSJEBLEqAlSYCWJEBLkgAtSQK0JAFakgRoSQK0JAnQkiRASxKgJUmAliRAS5IALUmAliQBWpIEaEkCtCQJ0JIEaEkSoCVJgJYkQEuSAC1JgJYkAVqSAC1JArQkCdCSFNoLJKNeZytLU2oAAAAASUVORK5CYII=";

const SHEET_ROWS = Array.from({ length: 12 }, (_, row) => [
  row === 0 ? "Cliente" : `Cliente ${row}`,
  row === 0 ? "Valor" : String(1200 + row * 37),
  row === 0 ? "Status" : row % 3 === 0 ? "Pago" : "Em aberto",
]);

const CODE_TEXT = `export function total(rows: number[]): number {
  return rows.reduce((sum, value) => sum + value, 0);
}

export function average(rows: number[]): number {
  return rows.length === 0 ? 0 : total(rows) / rows.length;
}
`;

const MARKDOWN_TEXT = `# Relatório de outubro

As vendas cresceram **12%** em relação a setembro.

| Mês | Vendas |
| --- | --- |
| Setembro | 412 |
| Outubro | 461 |

- [ ] Revisar a tabela
- [x] Conferir os totais

Veja também [a planilha](https://example.com/planilha.xlsx).
`;

const HTML_TEXT = `<!doctype html>
<html lang="pt-BR">
  <head><meta charset="utf-8" /><title>Página entregue</title></head>
  <body style="font-family: system-ui; padding: 24px">
    <h1>Página entregue</h1>
    <p>Este HTML é desenhado num iframe sem scripts e sem mesma origem.</p>
    <script>document.body.dataset.ran = "yes";</script>
  </body>
</html>`;

export const FILE_FIXTURES: Record<string, FilePreview> = {
  "file-pdf": {
    id: "file-pdf",
    name: "relatorio-outubro.pdf",
    size: 2_481_200,
    mimeType: "application/pdf",
    kind: "pdf",
  },
  "file-image": {
    id: "file-image",
    name: "grafico-vendas.png",
    size: 184_512,
    mimeType: "image/png",
    kind: "image",
  },
  "file-sheet": {
    id: "file-sheet",
    name: "cobrancas-outubro.xlsx",
    size: 92_400,
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    kind: "spreadsheet",
    sheets: [
      { name: "Outubro", rows: SHEET_ROWS, totalRows: 342 },
      {
        name: "Setembro",
        rows: SHEET_ROWS.slice(0, 5),
        totalRows: 289,
      },
    ],
  },
  "file-csv": {
    id: "file-csv",
    name: "clientes.csv",
    size: 12_800,
    mimeType: "text/csv",
    kind: "spreadsheet",
    sheets: [{ name: "clientes", rows: SHEET_ROWS, totalRows: 12 }],
  },
  "file-doc": {
    id: "file-doc",
    name: "proposta-comercial.docx",
    size: 348_000,
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    kind: "document",
    html: `<h1>Proposta comercial</h1><p>Escopo, prazo e investimento para outubro.</p><table border="1" cellpadding="6"><tr><th>Item</th><th>Valor</th></tr><tr><td>Implantação</td><td>R$ 12.000</td></tr></table>`,
  },
  "file-md": {
    id: "file-md",
    name: "resumo.md",
    size: 4_200,
    mimeType: "text/markdown",
    kind: "markdown",
    text: MARKDOWN_TEXT,
  },
  "file-code": {
    id: "file-code",
    name: "totais.ts",
    size: 8_900,
    mimeType: "text/typescript",
    kind: "code",
    language: "typescript",
    text: CODE_TEXT,
  },
  "file-html": {
    id: "file-html",
    name: "pagina.html",
    size: 2_100,
    mimeType: "text/html",
    kind: "html",
    text: HTML_TEXT,
  },
  "file-audio": {
    id: "file-audio",
    name: "resumo.mp3",
    size: 1_240_000,
    mimeType: "audio/mpeg",
    kind: "audio",
  },
  "file-video": {
    id: "file-video",
    name: "demonstracao.mp4",
    size: 8_400_000,
    mimeType: "video/mp4",
    kind: "video",
  },
  "file-zip": {
    id: "file-zip",
    name: "pacote.zip",
    size: 24_000_000,
    mimeType: "application/zip",
    kind: "none",
  },
};

/** The bytes for the kinds whose viewers need a real document. */
export function fixtureBytes(fileId: string): Blob | null {
  if (fileId === "file-pdf")
    return new Blob([PDF_BYTES], { type: "application/pdf" });
  if (fileId === "file-image") {
    const binary = atob(PNG_BASE64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1)
      bytes[index] = binary.charCodeAt(index);
    return new Blob([bytes], { type: "image/png" });
  }
  return null;
}
