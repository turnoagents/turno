import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  MAX_PAGE_BLOCKS,
  MAX_PAGE_DOCUMENT_BYTES,
} from "@openbot/shared/pages";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { MessageActions } from "@/components/channels/message-actions";
import { TouchMessageMenu } from "@/components/channels/touch-message-menu";
import i18n from "@/i18n";
import {
  exportReplyAsMarkdown,
  exportReplyAsPdf,
} from "@/lib/channels/export-reply";
import {
  extractPageTitleFromMarkdown,
  markdownToPageDocument,
} from "@/lib/pages/from-markdown";
import { sanitizePageDocument } from "../../server/src/pages/sanitize";
import { settleReactWork } from "./settle-react-work";

/**
 * Tests for #838 (Save as Page, Export Markdown, Export PDF on any assistant text reply).
 *
 * Covers:
 * - Conversion of simple, rich, malicious (HTML/XSS), and oversized Markdown replies into a
 *   `PageDocument` validated by the real server sanitizer (`sanitizePageDocument`).
 * - Clean `.md` filename slugging and UTF-8 Blob download.
 * - Print-ready HTML generation with `@media print` and strict XSS neutralization via `exportReplyAsPdf`.
 * - `MessageActions` (`…` menu) and `TouchMessageMenu` visibility and callbacks (assistant vs user),
 *   preserving the clean `#474` floating bar.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("markdownToPageDocument converts simple and rich Markdown and passes the real server sanitizer", () => {
  const simple = markdownToPageDocument(
    "Tudo certo com o fechamento de caixa.",
    { channelId: "ch-1" },
  );
  const sanitizedSimple = sanitizePageDocument(simple);
  expect(sanitizedSimple.blocks.length).toBeGreaterThan(0);
  expect(sanitizedSimple.blocks[0]?.sources?.[0]?.kind).toBe("conversation");
  expect(sanitizedSimple.blocks[0]?.sources?.[0]?.ref).toBe("ch-1");

  const richMarkdown = [
    "# Resumo Financeiro Q4",
    "",
    "Fechamos o trimestre com **crescimento de 18%**.",
    "",
    "## Indicadores",
    "",
    "| Métrica | Valor |",
    "| --- | --- |",
    "| Receita | R$ 120.000 |",
    "| Margem | 42% |",
    "",
    "> Atenção ao fluxo de caixa em janeiro.",
    "",
    "```ts",
    "export const margin = 0.42;",
    "```",
    "",
    "---",
    "",
    "- Revisar fornecedores",
    "- Confirmar impostos",
  ].join("\n");

  expect(extractPageTitleFromMarkdown(richMarkdown)).toBe(
    "Resumo Financeiro Q4",
  );
  const richDoc = markdownToPageDocument(richMarkdown, { channelId: "ch-2" });
  const sanitizedRich = sanitizePageDocument(richDoc);
  const types = new Set(sanitizedRich.blocks.map((block) => block.component));
  expect(types.has("Title")).toBe(true);
  expect(types.has("Table")).toBe(true);
  expect(types.has("Blockquote")).toBe(true);
  expect(types.has("Code")).toBe(true);
  expect(types.has("Divider")).toBe(true);
  expect(types.has("Markdown")).toBe(true);
});

test("markdownToPageDocument neutralizes malicious HTML/XSS and respects server size/block caps", () => {
  const xssReply = [
    "# Relatório <script>alert(1)</script>",
    "",
    'Veja <img src=x onerror="alert(2)"> e [clique aqui](javascript:alert(3)).',
    "",
    '<iframe src="https://evil.example"></iframe>',
  ].join("\n");

  const xssDoc = markdownToPageDocument(xssReply);
  const sanitizedXss = sanitizePageDocument(xssDoc);
  const serialized = JSON.stringify(sanitizedXss);
  expect(serialized).not.toContain("<script");
  expect(serialized).not.toContain("onerror=");
  expect(serialized).not.toContain("javascript:");
  expect(serialized).not.toContain("<iframe");

  // Giant reply exceeding both MAX_PAGE_BLOCKS and MAX_PAGE_DOCUMENT_BYTES
  const giantSections = Array.from(
    { length: 260 },
    (_, i) =>
      `## Seção ${i + 1}\n\n${"Texto detalhado de análise operacional. ".repeat(35)}`,
  ).join("\n\n");
  expect(new TextEncoder().encode(giantSections).byteLength).toBeGreaterThan(
    MAX_PAGE_DOCUMENT_BYTES,
  );

  const giantDoc = markdownToPageDocument(giantSections);
  expect(giantDoc.blocks.length).toBeLessThanOrEqual(MAX_PAGE_BLOCKS);
  const sanitizedGiant = sanitizePageDocument(giantDoc);
  expect(sanitizedGiant.blocks.length).toBeLessThanOrEqual(MAX_PAGE_BLOCKS);
  expect(
    new TextEncoder().encode(JSON.stringify(sanitizedGiant)).byteLength,
  ).toBeLessThanOrEqual(MAX_PAGE_DOCUMENT_BYTES);
});

test("exportReplyAsMarkdown builds clean slug filenames and downloads UTF-8 Markdown", () => {
  let createdBlob: Blob | null = null;
  let clickedDownload = "";
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  const origClick = HTMLAnchorElement.prototype.click;

  URL.createObjectURL = ((blob: Blob) => {
    createdBlob = blob;
    return "blob:test-md";
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = () => undefined;
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
    clickedDownload = this.download;
  };

  try {
    const outName = exportReplyAsMarkdown(
      "# Resumo Financeiro: Ação & Meta!\n\n- Item A\n- Item B",
      { now: new Date(2026, 11, 13) },
    );
    expect(outName).toBe("resumo-financeiro-acao-meta-2026-12-13.md");
    expect(clickedDownload).toBe("resumo-financeiro-acao-meta-2026-12-13.md");
    expect(createdBlob).not.toBeNull();
    expect((createdBlob as unknown as Blob).type).toContain("text/markdown");
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    HTMLAnchorElement.prototype.click = origClick;
  }
});

test("exportReplyAsPdf writes print-ready HTML and strictly neutralizes XSS vectors", () => {
  const md = [
    "# Relatório Técnico",
    "",
    "Texto com **negrito**, `codigo()` e [link seguro](https://example.com/doc).",
    "",
    "Ataque 1: <script>alert('xss')</script>",
    'Ataque 2: <img src=x onerror="alert(1)">',
    "Ataque 3: [armadilha](javascript:alert(2))",
    "",
    "| Col A | Col B |",
    "| --- | --- |",
    "| 1 | 2 |",
    "",
    "```js",
    "const x = '<script>boom()</script>';",
    "```",
  ].join("\n");

  let writtenHtml = "";
  const origCreateElement = document.createElement.bind(document);
  const origAppendChild = document.body.appendChild.bind(document.body);
  document.createElement = ((
    tagName: string,
    options?: ElementCreationOptions,
  ) => {
    const el = origCreateElement(tagName, options);
    if (tagName.toLowerCase() === "iframe") {
      Object.defineProperty(el, "contentDocument", {
        configurable: true,
        value: {
          open: () => undefined,
          write: (html: string) => {
            writtenHtml += html;
          },
          close: () => undefined,
        },
      });
    }
    return el;
  }) as typeof document.createElement;
  document.body.appendChild = (<T extends Node>(node: T): T => {
    if (node instanceof HTMLIFrameElement) return node;
    return origAppendChild(node);
  }) as typeof document.body.appendChild;

  try {
    const ok = exportReplyAsPdf(md, {
      agentName: "Analista <script>x</script>",
      dateLabel: "13/12/2026",
    });
    expect(ok).toBe(true);
  } finally {
    document.createElement = origCreateElement;
    document.body.appendChild = origAppendChild;
  }

  expect(writtenHtml).toContain("@media print");
  expect(writtenHtml).toContain("<h1>Relatório Técnico</h1>");
  expect(writtenHtml).toContain("<table>");
  expect(writtenHtml).toContain("<pre><code>");
  expect(writtenHtml).toContain('href="https://example.com/doc"');

  // Strict XSS neutralization: zero unescaped script/event/javascript payloads
  expect(writtenHtml).not.toContain("<script>");
  expect(writtenHtml).not.toContain("<img ");
  expect(writtenHtml).not.toContain('href="javascript:');
  expect(writtenHtml).toContain(
    "&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;",
  );
  expect(writtenHtml).toContain(
    "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;",
  );
});

test("MessageActions puts Save/Export inside the … menu only for assistant replies and keeps the floating bar clean", async () => {
  await i18n.changeLanguage("pt-BR");
  let saved = 0;
  let exportedMd = 0;
  let exportedPdf = 0;

  const assistant = render(
    <MessageActions
      align="start"
      chips={[]}
      copied={false}
      marked={false}
      mine={false}
      onCopy={() => undefined}
      onExportMarkdown={() => {
        exportedMd += 1;
      }}
      onExportPdf={() => {
        exportedPdf += 1;
      }}
      onMarkUnread={() => undefined}
      onReact={() => undefined}
      onReply={() => undefined}
      onSaveAsPage={() => {
        saved += 1;
      }}
      pending={false}
    />,
  );

  // Floating bar (#474) stays clean: only React, Reply, and More message options.
  const barButtons = assistant.getAllByRole("button");
  expect(barButtons.map((b) => b.getAttribute("aria-label"))).toEqual([
    "Reagir",
    "Responder",
    "Mais opções da mensagem",
  ]);

  await act(async () => {
    fireEvent.click(
      assistant.getByRole("button", { name: "Mais opções da mensagem" }),
    );
  });
  await waitFor(() =>
    expect(assistant.queryByText("Salvar como Página")).not.toBeNull(),
  );
  expect(assistant.queryByText("Exportar Markdown (.md)")).not.toBeNull();
  expect(assistant.queryByText("Exportar PDF")).not.toBeNull();

  await act(async () => {
    fireEvent.click(assistant.getByText("Salvar como Página"));
  });
  expect(saved).toBe(1);

  await act(async () => {
    fireEvent.click(
      assistant.getByRole("button", { name: "Mais opções da mensagem" }),
    );
  });
  await waitFor(() =>
    expect(assistant.queryByText("Exportar Markdown (.md)")).not.toBeNull(),
  );
  await act(async () => {
    fireEvent.click(assistant.getByText("Exportar Markdown (.md)"));
  });
  expect(exportedMd).toBe(1);

  await act(async () => {
    fireEvent.click(
      assistant.getByRole("button", { name: "Mais opções da mensagem" }),
    );
  });
  await waitFor(() =>
    expect(assistant.queryByText("Exportar PDF")).not.toBeNull(),
  );
  await act(async () => {
    fireEvent.click(assistant.getByText("Exportar PDF"));
  });
  expect(exportedPdf).toBe(1);
  assistant.unmount();

  // User's own message (mine=true) must never show Save/Export items even if callbacks were passed.
  const own = render(
    <MessageActions
      align="end"
      chips={[]}
      copied={false}
      marked={false}
      mine
      onCopy={() => undefined}
      onExportMarkdown={() => undefined}
      onExportPdf={() => undefined}
      onMarkUnread={() => undefined}
      onReact={() => undefined}
      onSaveAsPage={() => undefined}
      pending={false}
    />,
  );
  await act(async () => {
    fireEvent.click(
      own.getByRole("button", { name: "Mais opções da mensagem" }),
    );
  });
  await waitFor(() =>
    expect(own.queryByText("Copiar mensagem")).not.toBeNull(),
  );
  expect(own.queryByText("Salvar como Página")).toBeNull();
  expect(own.queryByText("Exportar Markdown (.md)")).toBeNull();
  expect(own.queryByText("Exportar PDF")).toBeNull();
});

test("TouchMessageMenu shows Save/Export actions when provided and hides them when omitted", async () => {
  await i18n.changeLanguage("pt-BR");
  let saved = 0;
  let exportedMd = 0;
  let exportedPdf = 0;
  const anchor = {
    messageId: "m-1",
    said: "# Resumo\n\nTexto da resposta.",
    align: "start" as const,
    mine: false,
    rect: new DOMRect(0, 0, 100, 40),
  };

  const assistantSheet = render(
    <TouchMessageMenu
      anchor={anchor}
      canMarkUnread
      canReply
      chips={[]}
      copied={false}
      marked={false}
      onClose={() => undefined}
      onCopy={() => undefined}
      onExportMarkdown={() => {
        exportedMd += 1;
      }}
      onExportPdf={() => {
        exportedPdf += 1;
      }}
      onMarkUnread={() => undefined}
      onReact={() => undefined}
      onReply={() => undefined}
      onSaveAsPage={() => {
        saved += 1;
      }}
      onSelectText={() => undefined}
      pending={false}
    />,
  );

  await waitFor(() =>
    expect(assistantSheet.queryByText("Salvar como Página")).not.toBeNull(),
  );
  expect(assistantSheet.queryByText("Exportar Markdown (.md)")).not.toBeNull();
  expect(assistantSheet.queryByText("Exportar PDF")).not.toBeNull();

  fireEvent.click(assistantSheet.getByText("Salvar como Página"));
  fireEvent.click(assistantSheet.getByText("Exportar Markdown (.md)"));
  fireEvent.click(assistantSheet.getByText("Exportar PDF"));
  expect(saved).toBe(1);
  expect(exportedMd).toBe(1);
  expect(exportedPdf).toBe(1);
  assistantSheet.unmount();

  const ownSheet = render(
    <TouchMessageMenu
      anchor={{ ...anchor, align: "end", mine: true }}
      canMarkUnread
      canReply={false}
      chips={[]}
      copied={false}
      marked={false}
      onClose={() => undefined}
      onCopy={() => undefined}
      onMarkUnread={() => undefined}
      onReact={() => undefined}
      onReply={() => undefined}
      onSelectText={() => undefined}
      pending={false}
    />,
  );
  await waitFor(() =>
    expect(ownSheet.queryByText("Copiar mensagem")).not.toBeNull(),
  );
  expect(ownSheet.queryByText("Salvar como Página")).toBeNull();
  expect(ownSheet.queryByText("Exportar Markdown (.md)")).toBeNull();
  expect(ownSheet.queryByText("Exportar PDF")).toBeNull();
});
