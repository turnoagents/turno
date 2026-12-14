import { strToU8, zipSync } from "fflate";

export interface DocxAttachmentAsset {
  bytes: Uint8Array;
  mimeType: string;
}

type HtmlNode =
  | { kind: "text"; text: string }
  | {
      kind: "element";
      tag: string;
      attrs: Record<string, string>;
      children: HtmlNode[];
    };

interface InlineStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  href?: string;
}

interface RelEntry {
  id: string;
  type: string;
  target: string;
  external?: boolean;
}

const VOID_TAGS = new Set(["br", "hr", "img"]);
const BLOCK_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "hr",
]);

// XML 1.0 forbids C0 control chars except HT (0x09), LF (0x0A), CR (0x0D), plus 0xFFFE/0xFFFF.
const XML_10_ILLEGAL_CHARS =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentionally stripping XML 1.0 illegal control characters
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

const MAX_HTML_NESTING_DEPTH = 64;

function stripIllegalXmlChars(text: string): string {
  return text.replace(XML_10_ILLEGAL_CHARS, "");
}

function escapeXml(text: string): string {
  return stripIllegalXmlChars(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function safeCodePoint(code: number): string {
  if (
    !Number.isFinite(code) ||
    code <= 0 ||
    code > 0x10ffff ||
    (code >= 0xd800 && code <= 0xdfff)
  ) {
    return "\uFFFD";
  }
  return String.fromCodePoint(code);
}

function unescapeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&gt;/gi, ">")
    .replace(/&lt;/gi, "<")
    .replace(/&amp;/gi, "&")
    .replace(/&#(\d+);/g, (_m, dec: string) =>
      safeCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) =>
      safeCodePoint(Number.parseInt(hex, 16)),
    );
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex =
    /([a-zA-Z][a-zA-Z0-9-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of raw.matchAll(attrRegex)) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = unescapeHtmlEntities(val);
  }
  return attrs;
}

function parseHtmlNodes(html: string): HtmlNode[] {
  const root: {
    kind: "element";
    tag: string;
    attrs: Record<string, string>;
    children: HtmlNode[];
  } = {
    kind: "element",
    tag: "root",
    attrs: {},
    children: [],
  };
  const stack = [root];
  const tokenRegex = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>/g;
  let lastIndex = 0;

  for (const match of html.matchAll(tokenRegex)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      const text = unescapeHtmlEntities(html.slice(lastIndex, index));
      if (text) {
        stack[stack.length - 1].children.push({ kind: "text", text });
      }
    }
    lastIndex = index + match[0].length;

    const isClose = match[1] === "/";
    const tag = match[2].toLowerCase();
    const rawAttrs = match[3] ?? "";
    const isSelfClose = match[4] === "/" || VOID_TAGS.has(tag);

    if (isClose) {
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    if (!isSelfClose && stack.length >= MAX_HTML_NESTING_DEPTH) {
      // Cap AST depth so pathological nesting (e.g. 40k nested blockquotes) cannot overflow the stack.
      continue;
    }
    const node: HtmlNode = {
      kind: "element",
      tag,
      attrs: parseAttributes(rawAttrs),
      children: [],
    };
    stack[stack.length - 1].children.push(node);
    if (!isSelfClose) {
      stack.push(node);
    }
  }

  if (lastIndex < html.length) {
    const tail = unescapeHtmlEntities(html.slice(lastIndex));
    if (tail) {
      stack[stack.length - 1].children.push({ kind: "text", text: tail });
    }
  }

  return root.children;
}

function extractAlign(attrs: Record<string, string>): string | null {
  const style = attrs.style ?? "";
  const match = /\btext-align\s*:\s*(left|center|right|justify)\b/i.exec(style);
  if (!match) return null;
  const value = match[1].toLowerCase();
  return value === "justify" ? "both" : value;
}

function buildRunProperties(style: InlineStyle, isLink = false): string {
  const parts: string[] = [];
  if (style.bold) parts.push("<w:b/>");
  if (style.italic) parts.push("<w:i/>");
  if (style.underline || isLink) parts.push('<w:u w:val="single"/>');
  if (style.strike) parts.push("<w:strike/>");
  if (isLink) parts.push('<w:color w:val="2563EB"/>');
  if (style.code) {
    parts.push(
      '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>',
    );
  }
  return parts.length > 0 ? `<w:rPr>${parts.join("")}</w:rPr>` : "";
}

function isSafeExternalUrl(href: string): boolean {
  return /^(https?:|mailto:)/i.test(href.trim());
}

/**
 * Generates a standards-compliant OOXML `.docx` package directly from sanitized HTML.
 *
 * Preserves:
 * - Inline runs: bold (`w:b`), italic (`w:i`), underline (`w:u`), strike (`w:strike`),
 *   inline code, and hyperlinks (`w:hyperlink` with real `document.xml.rels` entries).
 * - Paragraph & heading alignment (`w:jc`).
 * - Real bullet and numbered lists (`word/numbering.xml`), including nested lists.
 * - Tables with header rows (`w:tblHeader`).
 * - SSRF-safe images: internal attachments can be embedded; external `https:` images become
 *   hyperlinks without any outbound server fetch.
 */
export function buildDocxFromSanitizedHtml(
  safeHtml: string,
  options?: {
    attachments?: Record<string, DocxAttachmentAsset>;
    headerText?: string;
    footerText?: string;
    showPageNumber?: boolean;
  },
): Uint8Array {
  const nodes = parseHtmlNodes(safeHtml);
  const rels: RelEntry[] = [
    {
      id: "rId1",
      type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles",
      target: "styles.xml",
    },
    {
      id: "rId2",
      type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering",
      target: "numbering.xml",
    },
  ];
  const hyperlinkRelByUrl = new Map<string, string>();
  const mediaFiles: Record<string, Uint8Array> = {};
  const mediaExtensions = new Set<string>();
  let nextRelNum = 3;
  let nextMediaNum = 1;
  let nextDocPrId = 1;

  function registerHyperlink(url: string): string {
    const existing = hyperlinkRelByUrl.get(url);
    if (existing) return existing;
    const id = `rId${nextRelNum++}`;
    hyperlinkRelByUrl.set(url, id);
    rels.push({
      id,
      type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
      target: url,
      external: true,
    });
    return id;
  }

  function registerAttachmentImage(
    attachmentId: string,
    alt: string,
  ): string | null {
    const asset = options?.attachments?.[attachmentId];
    if (!asset || asset.bytes.byteLength === 0) return null;
    const mime = asset.mimeType.toLowerCase();
    const ext =
      mime === "image/png"
        ? "png"
        : mime === "image/jpeg" || mime === "image/jpg"
          ? "jpg"
          : mime === "image/gif"
            ? "gif"
            : null;
    if (!ext) return null;

    const mediaName = `image${nextMediaNum++}.${ext}`;
    const rId = `rId${nextRelNum++}`;
    const docPrId = nextDocPrId++;
    mediaFiles[`word/media/${mediaName}`] = asset.bytes;
    mediaExtensions.add(ext);
    rels.push({
      id: rId,
      type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
      target: `media/${mediaName}`,
    });

    const cx = 3_600_000; // ~3.9 inches
    const cy = 2_400_000;
    const safeAlt = escapeXml(alt || mediaName);
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${docPrId}" name="${safeAlt}" descr="${safeAlt}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${safeAlt}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  }

  function renderInlineNodes(
    inlineNodes: HtmlNode[],
    style: InlineStyle,
  ): string {
    const out: string[] = [];

    for (const node of inlineNodes) {
      if (node.kind === "text") {
        if (!node.text) continue;
        const rPr = buildRunProperties(style, Boolean(style.href));
        out.push(
          `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(node.text)}</w:t></w:r>`,
        );
        continue;
      }

      const tag = node.tag;
      if (tag === "br") {
        out.push("<w:r><w:br/></w:r>");
        continue;
      }
      if (tag === "img") {
        const src = (node.attrs.src ?? "").trim();
        const alt = (node.attrs.alt ?? "").trim();
        if (src.startsWith("attachment:")) {
          const id = src.slice("attachment:".length);
          const embedded = registerAttachmentImage(id, alt);
          if (embedded) {
            out.push(embedded);
            continue;
          }
          const label = alt ? `[${alt}]` : "[Image]";
          out.push(
            `<w:r><w:t xml:space="preserve">${escapeXml(label)}</w:t></w:r>`,
          );
          continue;
        }
        if (/^https:\/\//i.test(src)) {
          // Never fetch external URLs (SSRF prevention): turn external images into links.
          const rId = registerHyperlink(src);
          const label = alt || src;
          const rPr = buildRunProperties(style, true);
          out.push(
            `<w:hyperlink r:id="${rId}"><w:r>${rPr}<w:t xml:space="preserve">${escapeXml(label)}</w:t></w:r></w:hyperlink>`,
          );
        }
        continue;
      }
      if (tag === "a") {
        const href = (node.attrs.href ?? "").trim();
        if (isSafeExternalUrl(href)) {
          const rId = registerHyperlink(href);
          const inner = renderInlineNodes(node.children, { ...style, href });
          if (inner) {
            out.push(`<w:hyperlink r:id="${rId}">${inner}</w:hyperlink>`);
          }
        } else {
          out.push(renderInlineNodes(node.children, style));
        }
        continue;
      }

      const nextStyle: InlineStyle = { ...style };
      if (tag === "strong" || tag === "b") nextStyle.bold = true;
      else if (tag === "em" || tag === "i") nextStyle.italic = true;
      else if (tag === "u") nextStyle.underline = true;
      else if (tag === "s" || tag === "del") nextStyle.strike = true;
      else if (tag === "code") nextStyle.code = true;

      out.push(renderInlineNodes(node.children, nextStyle));
    }

    return out.join("");
  }

  function renderParagraph(
    children: HtmlNode[],
    optionsPara?: {
      pStyle?: string;
      align?: string | null;
      list?: { numId: number; level: number };
      blockquote?: boolean;
      baseStyle?: InlineStyle;
    },
  ): string {
    const pPrParts: string[] = [];
    if (optionsPara?.pStyle) {
      pPrParts.push(`<w:pStyle w:val="${optionsPara.pStyle}"/>`);
    }
    if (optionsPara?.list) {
      const clampedLevel = Math.max(0, Math.min(optionsPara.list.level, 5));
      pPrParts.push(
        `<w:numPr><w:ilvl w:val="${clampedLevel}"/><w:numId w:val="${optionsPara.list.numId}"/></w:numPr>`,
      );
    }
    if (optionsPara?.blockquote) {
      pPrParts.push(
        '<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="CBD5E1"/></w:pBdr><w:ind w:left="480"/>',
      );
    }
    if (optionsPara?.align) {
      pPrParts.push(`<w:jc w:val="${optionsPara.align}"/>`);
    }
    const pPr =
      pPrParts.length > 0 ? `<w:pPr>${pPrParts.join("")}</w:pPr>` : "";
    const runs = renderInlineNodes(children, optionsPara?.baseStyle ?? {});
    return `<w:p>${pPr}${runs}</w:p>`;
  }

  function renderList(
    listNode: Extract<HtmlNode, { kind: "element" }>,
    level: number,
  ): string[] {
    const numId = listNode.tag === "ol" ? 2 : 1;
    const out: string[] = [];

    for (const child of listNode.children) {
      if (child.kind !== "element" || child.tag !== "li") continue;

      // Split each <li> into its own inline/paragraph content and any nested <ul>/<ol>.
      const inlineBuffer: HtmlNode[] = [];
      let emittedFirst = false;

      const flushInline = () => {
        const hasContent = inlineBuffer.some(
          (n) => n.kind === "element" || n.text.trim().length > 0,
        );
        if (hasContent) {
          out.push(
            renderParagraph(inlineBuffer, {
              list: { numId, level },
            }),
          );
          emittedFirst = true;
        }
        inlineBuffer.length = 0;
      };

      for (const liChild of child.children) {
        if (
          liChild.kind === "element" &&
          (liChild.tag === "ul" || liChild.tag === "ol")
        ) {
          flushInline();
          out.push(...renderList(liChild, level + 1));
        } else if (liChild.kind === "element" && liChild.tag === "p") {
          flushInline();
          out.push(
            renderParagraph(liChild.children, {
              align: extractAlign(liChild.attrs),
              list: { numId, level },
            }),
          );
          emittedFirst = true;
        } else {
          inlineBuffer.push(liChild);
        }
      }
      flushInline();
      if (!emittedFirst) {
        out.push(renderParagraph([], { list: { numId, level } }));
      }
    }

    return out;
  }

  function renderTable(
    tableNode: Extract<HtmlNode, { kind: "element" }>,
  ): string {
    const rowsXml: string[] = [];

    const collectRows = (
      parent: Extract<HtmlNode, { kind: "element" }>,
      inThead: boolean,
    ) => {
      for (const child of parent.children) {
        if (child.kind !== "element") continue;
        if (child.tag === "thead") {
          collectRows(child, true);
        } else if (child.tag === "tbody" || child.tag === "tfoot") {
          collectRows(child, false);
        } else if (child.tag === "tr") {
          const cells = child.children.filter(
            (c): c is Extract<HtmlNode, { kind: "element" }> =>
              c.kind === "element" && (c.tag === "td" || c.tag === "th"),
          );
          if (cells.length === 0) continue;
          const isHeaderRow = inThead || cells.every((c) => c.tag === "th");
          const trPr = isHeaderRow ? "<w:trPr><w:tblHeader/></w:trPr>" : "";
          const cellsXml = cells
            .map((cell) => {
              const isHeaderCell = isHeaderRow || cell.tag === "th";
              const tcPr = isHeaderCell
                ? '<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/></w:tcPr>'
                : "";
              const innerBlocks = renderBlockNodes(cell.children, {
                baseStyle: isHeaderCell ? { bold: true } : undefined,
              });
              const content =
                innerBlocks.length > 0 ? innerBlocks.join("") : "<w:p/>";
              return `<w:tc>${tcPr}${content}</w:tc>`;
            })
            .join("");
          rowsXml.push(`<w:tr>${trPr}${cellsXml}</w:tr>`);
        }
      }
    };

    collectRows(tableNode, false);
    if (rowsXml.length === 0) return "";
    const tblPr =
      '<w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/></w:tblBorders></w:tblPr>';
    return `<w:tbl>${tblPr}${rowsXml.join("")}</w:tbl>`;
  }

  function renderBlockNodes(
    blockNodes: HtmlNode[],
    ctx?: { blockquote?: boolean; baseStyle?: InlineStyle },
  ): string[] {
    const out: string[] = [];
    const orphanInline: HtmlNode[] = [];

    const flushOrphans = () => {
      const hasContent = orphanInline.some(
        (n) => n.kind === "element" || n.text.trim().length > 0,
      );
      if (hasContent) {
        out.push(
          renderParagraph(orphanInline, {
            blockquote: ctx?.blockquote,
            baseStyle: ctx?.baseStyle,
          }),
        );
      }
      orphanInline.length = 0;
    };

    for (const node of blockNodes) {
      if (node.kind === "text") {
        orphanInline.push(node);
        continue;
      }

      const tag = node.tag;
      if (!BLOCK_TAGS.has(tag)) {
        orphanInline.push(node);
        continue;
      }

      flushOrphans();

      if (/^h[1-6]$/.test(tag)) {
        const lvl = Number.parseInt(tag.slice(1), 10);
        out.push(
          renderParagraph(node.children, {
            pStyle: `Heading${lvl}`,
            align: extractAlign(node.attrs),
            baseStyle: { ...ctx?.baseStyle, bold: true },
          }),
        );
      } else if (tag === "p") {
        out.push(
          renderParagraph(node.children, {
            align: extractAlign(node.attrs),
            blockquote: ctx?.blockquote,
            baseStyle: ctx?.baseStyle,
          }),
        );
      } else if (tag === "ul" || tag === "ol") {
        out.push(...renderList(node, 0));
      } else if (tag === "blockquote") {
        out.push(
          ...renderBlockNodes(node.children, {
            ...ctx,
            blockquote: true,
          }),
        );
      } else if (tag === "pre") {
        out.push(
          renderParagraph(node.children, {
            baseStyle: { ...ctx?.baseStyle, code: true },
          }),
        );
      } else if (tag === "table") {
        const tbl = renderTable(node);
        if (tbl) out.push(tbl);
      } else if (tag === "hr") {
        if (node.attrs["data-page-break"] === "true") {
          out.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
        } else {
          out.push(
            '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CBD5E1"/></w:pBdr></w:pPr></w:p>',
          );
        }
      }
    }

    flushOrphans();
    return out;
  }

  const bodyXmlParts = renderBlockNodes(nodes);
  if (bodyXmlParts.length === 0) {
    bodyXmlParts.push("<w:p/>");
  }

  const extraXmlFiles: Record<string, Uint8Array> = {};
  const extraOverrides: string[] = [];
  const sectPrRefs: string[] = [];

  const trimmedHeader = options?.headerText?.trim() ?? "";
  if (trimmedHeader) {
    const headerRelId = `rId${nextRelNum++}`;
    rels.push({
      id: headerRelId,
      type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header",
      target: "header1.xml",
    });
    sectPrRefs.push(
      `<w:headerReference w:type="default" r:id="${headerRelId}"/>`,
    );
    extraOverrides.push(
      '  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
    );
    extraXmlFiles["word/header1.xml"] = strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:t xml:space="preserve">${escapeXml(trimmedHeader)}</w:t></w:r></w:p>
</w:hdr>`,
    );
  }

  const trimmedFooter = options?.footerText?.trim() ?? "";
  const showPageNumber = options?.showPageNumber === true;
  if (trimmedFooter || showPageNumber) {
    const footerRelId = `rId${nextRelNum++}`;
    rels.push({
      id: footerRelId,
      type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer",
      target: "footer1.xml",
    });
    sectPrRefs.push(
      `<w:footerReference w:type="default" r:id="${footerRelId}"/>`,
    );
    extraOverrides.push(
      '  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>',
    );
    const footerRuns: string[] = [];
    if (trimmedFooter) {
      footerRuns.push(
        `<w:r><w:t xml:space="preserve">${escapeXml(trimmedFooter)}</w:t></w:r>`,
      );
    }
    if (trimmedFooter && showPageNumber) {
      footerRuns.push('<w:r><w:t xml:space="preserve"> · </w:t></w:r>');
    }
    if (showPageNumber) {
      footerRuns.push(
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>',
      );
    }
    extraXmlFiles["word/footer1.xml"] = strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>${footerRuns.join("")}</w:p>
</w:ftr>`,
    );
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    ${bodyXmlParts.join("\n    ")}
    <w:sectPr>${sectPrRefs.join("")}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`;

  const mediaDefaults = Array.from(mediaExtensions)
    .map((ext) => {
      const mime =
        ext === "png"
          ? "image/png"
          : ext === "jpg"
            ? "image/jpeg"
            : "image/gif";
      return `  <Default Extension="${ext}" ContentType="${mime}"/>`;
    })
    .join("\n");

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
${mediaDefaults ? `${mediaDefaults}\n` : ""}  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
${extraOverrides.length > 0 ? `${extraOverrides.join("\n")}\n` : ""}</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${rels
  .map(
    (rel) =>
      `  <Relationship Id="${rel.id}" Type="${rel.type}" Target="${escapeXml(rel.target)}"${rel.external ? ' TargetMode="External"' : ""}/>`,
  )
  .join("\n")}
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading4"><w:name w:val="heading 4"/><w:rPr><w:b/><w:sz w:val="22"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading5"><w:name w:val="heading 5"/><w:rPr><w:b/><w:sz w:val="20"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading6"><w:name w:val="heading 6"/><w:rPr><w:b/><w:sz w:val="18"/></w:rPr></w:style>
</w:styles>`;

  const bulletGlyphs = ["•", "◦", "▪", "•", "◦", "▪"];
  const bulletLevels = bulletGlyphs
    .map(
      (glyph, lvl) =>
        `    <w:lvl w:ilvl="${lvl}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${glyph}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (lvl + 1)}" w:hanging="360"/></w:pPr></w:lvl>`,
    )
    .join("\n");
  const decimalLevels = [0, 1, 2, 3, 4, 5]
    .map(
      (lvl) =>
        `    <w:lvl w:ilvl="${lvl}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%${lvl + 1}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (lvl + 1)}" w:hanging="360"/></w:pPr></w:lvl>`,
    )
    .join("\n");

  const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
${bulletLevels}
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="1">
${decimalLevels}
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

  return zipSync({
    "[Content_Types].xml": strToU8(contentTypesXml),
    "_rels/.rels": strToU8(rootRelsXml),
    "word/document.xml": strToU8(documentXml),
    "word/_rels/document.xml.rels": strToU8(docRelsXml),
    "word/styles.xml": strToU8(stylesXml),
    "word/numbering.xml": strToU8(numberingXml),
    ...extraXmlFiles,
    ...mediaFiles,
  });
}
