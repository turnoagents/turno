import { extractPageTitleFromMarkdown } from "@/lib/pages/from-markdown";

/**
 * Clean client-side export helpers for assistant replies (#838):
 * - Markdown (`.md`) download via `Blob`
 * - Printable PDF via strictly XSS-escaped standalone HTML + `@media print` (zero new libraries)
 */

function formatIsoDate(now: Date): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Build a filesystem-safe slug filename such as `resumo-financeiro-2026-12-13.md`. */
function buildExportFilename(
  markdown: string,
  extension: "md" | "pdf",
  options?: { title?: string; fallbackTitle?: string; now?: Date },
): string {
  const rawTitle =
    options?.title?.trim() ||
    extractPageTitleFromMarkdown(markdown, options?.fallbackTitle ?? "reply");
  const slug = rawTitle
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[/\\:*?"<>|]+/g, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const base = slug || "reply";
  const stamp = formatIsoDate(options?.now ?? new Date());
  return `${base}-${stamp}.${extension}`;
}

/** Download an assistant reply as a UTF-8 Markdown file (`.md`). */
export function exportReplyAsMarkdown(
  markdown: string,
  options?: { title?: string; fallbackTitle?: string; now?: Date },
): string {
  const filename = buildExportFilename(markdown, "md", options);
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
  return filename;
}

/** Escape HTML special characters on every untrusted string. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const compact = trimmed.replace(/[\p{Cc}\s]+/gu, "");
  if (!/^(?:https?:|mailto:)/i.test(compact)) return null;
  return escapeHtml(trimmed);
}

/**
 * Render inline Markdown (bold, italic, inline code, safe links) strictly AFTER HTML escaping
 * so `<script>`, `<img onerror=...>`, and `javascript:` links can never execute.
 */
function renderInlineMarkdown(raw: string): string {
  const codeSpans: string[] = [];
  let text = escapeHtml(raw).replace(/`([^`]+)`/g, (_, code: string) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Links: [label](url) — allow only http/https/mailto; neutralize everything else to plain text.
  text = text.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_, label: string, url: string) => {
      const href = safeHref(url.replace(/&amp;/g, "&"));
      if (!href) return label;
      return `<a href="${href}" rel="noopener noreferrer">${label}</a>`;
    },
  );

  text = text
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>");

  for (let idx = 0; idx < codeSpans.length; idx++) {
    text = text.replace(`\u0000CODE${idx}\u0000`, codeSpans[idx] ?? "");
  }
  return text;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.includes("-") && /^\|?[\s:|-]+\|?$/.test(trimmed);
}

function markdownToSafeHtmlBody(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = trimmed.match(/^```([a-zA-Z0-9_+-]*)\s*$/);
    if (fence) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // Headings
    const heading = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (heading?.[1] && heading[2]) {
      const level = heading[1].length;
      out.push(`<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push("<hr />");
      i += 1;
      continue;
    }

    // GFM table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1] ?? "")
    ) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const bodyRows: string[][] = [];
      while (
        i < lines.length &&
        (lines[i] ?? "").trim().includes("|") &&
        (lines[i] ?? "").trim() !== ""
      ) {
        bodyRows.push(splitTableRow(lines[i] ?? ""));
        i += 1;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInlineMarkdown(h)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map(
          (row) =>
            `<tr>${headers.map((_, idx) => `<td>${renderInlineMarkdown(row[idx] ?? "")}</td>`).join("")}</tr>`,
        )
        .join("")}</tbody>`;
      out.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      out.push(
        `<blockquote><p>${quoteLines.map((l) => renderInlineMarkdown(l)).join("<br />")}</p></blockquote>`,
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^[-*+]\s+/, ""));
        i += 1;
      }
      out.push(
        `<ul>${items.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join("")}</ul>`,
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""));
        i += 1;
      }
      out.push(
        `<ol>${items.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join("")}</ol>`,
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      const current = (lines[i] ?? "").trim();
      if (
        !current ||
        /^```/.test(current) ||
        /^#{1,6}\s+/.test(current) ||
        /^(?:-{3,}|\*{3,}|_{3,})$/.test(current) ||
        current.startsWith(">") ||
        /^[-*+]\s+/.test(current) ||
        /^\d+\.\s+/.test(current) ||
        (current.includes("|") &&
          i + 1 < lines.length &&
          isTableSeparator(lines[i + 1] ?? ""))
      ) {
        break;
      }
      paraLines.push(current);
      i += 1;
    }
    if (paraLines.length > 0) {
      out.push(
        `<p>${paraLines.map((l) => renderInlineMarkdown(l)).join(" ")}</p>`,
      );
    }
  }

  return out.join("\n");
}

/**
 * Build a standalone, print-ready, strictly XSS-escaped HTML document for PDF export via native
 * browser print (`@media print`).
 */
function buildPrintableReplyHtml(
  markdown: string,
  options?: {
    title?: string;
    agentName?: string;
    dateLabel?: string;
  },
): string {
  const title =
    options?.title?.trim() || extractPageTitleFromMarkdown(markdown, "Reply");
  const meta = [options?.agentName?.trim(), options?.dateLabel?.trim()]
    .filter(Boolean)
    .join(" · ");
  const body = markdownToSafeHtmlBody(markdown);

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  @page { margin: 18mm 16mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #111827;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    font-size: 11pt;
    line-height: 1.6;
  }
  header {
    border-bottom: 1px solid #e5e7eb;
    margin-bottom: 18px;
    padding-bottom: 10px;
  }
  header h1 {
    margin: 0 0 4px;
    font-size: 16pt;
    line-height: 1.25;
  }
  header .meta {
    margin: 0;
    font-size: 9pt;
    color: #6b7280;
  }
  h1, h2, h3, h4, h5, h6 {
    color: #111827;
    margin: 1.2em 0 0.45em;
    line-height: 1.3;
    page-break-after: avoid;
    break-after: avoid;
  }
  h1 { font-size: 15pt; }
  h2 { font-size: 13pt; }
  h3 { font-size: 11.5pt; }
  p { margin: 0 0 0.8em; }
  ul, ol { margin: 0 0 0.9em; padding-left: 1.4em; }
  li { margin-bottom: 0.25em; }
  blockquote {
    margin: 0 0 0.9em;
    padding: 6px 12px;
    border-left: 3px solid #d1d5db;
    color: #374151;
    break-inside: avoid;
  }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 9.5pt;
    background: #f3f4f6;
    padding: 1px 4px;
    border-radius: 3px;
  }
  pre {
    margin: 0 0 1em;
    padding: 10px 12px;
    background: #f9fafb;
    border: 1px solid #e5e7eb;
    border-radius: 6px;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-word;
    break-inside: avoid;
  }
  pre code { background: transparent; padding: 0; }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 0 0 1em;
    font-size: 9.5pt;
    break-inside: avoid;
  }
  th, td {
    border: 1px solid #d1d5db;
    padding: 6px 8px;
    text-align: left;
    vertical-align: top;
  }
  th { background: #f3f4f6; font-weight: 600; }
  hr { border: 0; border-top: 1px solid #e5e7eb; margin: 1.2em 0; }
  a { color: #1d4ed8; text-decoration: underline; }
  @media print {
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body>
  <header>
    <h1>${escapeHtml(title)}</h1>
    ${meta ? `<p class="meta">${escapeHtml(meta)}</p>` : ""}
  </header>
  <main>
    ${body}
  </main>
</body>
</html>`;
}

/**
 * Trigger native print / Save as PDF using a hidden iframe with the sanitized standalone HTML.
 * Returns `true` if print was invoked cleanly, `false` otherwise.
 */
export function exportReplyAsPdf(
  markdown: string,
  options?: {
    title?: string;
    agentName?: string;
    dateLabel?: string;
  },
): boolean {
  if (typeof document === "undefined") return false;
  const html = buildPrintableReplyHtml(markdown, options);
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.visibility = "hidden";

  let cleaned = false;
  let docWritten = false;
  let printed = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    iframe.remove();
  };

  const triggerPrint = () => {
    if (printed || cleaned) return;
    printed = true;
    try {
      const win = iframe.contentWindow;
      if (!win) {
        cleanup();
        return;
      }
      win.addEventListener("afterprint", cleanup, { once: true });
      win.focus();
      win.print();
      window.setTimeout(cleanup, 60_000);
    } catch {
      cleanup();
    }
  };

  iframe.onload = () => {
    if (!docWritten) return;
    triggerPrint();
  };

  document.body.appendChild(iframe);
  const doc = iframe.contentDocument;
  if (!doc) {
    cleanup();
    return false;
  }
  doc.open();
  doc.write(html);
  docWritten = true;
  doc.close();
  // Fallback for engines (e.g. WKWebView/Safari) that do not fire a second onload after doc.close().
  window.setTimeout(triggerPrint, 50);
  return true;
}
