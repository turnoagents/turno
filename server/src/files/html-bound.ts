import { parseFragment } from "parse5";

/**
 * Untrusted HTML, reduced to the small set of tags a document preview actually needs.
 *
 * WHAT THIS IS FOR. A `.docx` a Bot delivered is converted to HTML by mammoth, and the person who
 * opens it is looking at a file somebody else produced. mammoth is careful, but "careful" is not a
 * guarantee and the conversion is not the only producer that will ever exist. So the HTML is parsed
 * and rebuilt here, keeping only tags and attributes from the allowlists below, and everything else
 * — scripts, event handlers, styles, frames, forms, embedded objects — is dropped rather than
 * escaped. Dropping is the only failure mode this needs to be right about.
 *
 * WHY A PARSER AND NOT A REGEX. HTML is not regular: `<scr<script>ipt>` is a script tag to a browser
 * and to `parse5`, and a string of text to any regex that was written by hand. The parser is the
 * same one that decides what a browser would do, so this walker sees the same tree the renderer
 * would.
 *
 * THIS IS DEFENCE IN DEPTH, NOT THE BOUNDARY. The panel puts the result in a frame with
 * `sandbox=""`, which already refuses scripts, forms, navigation and same-origin access. The
 * sanitizer exists so that a mistake in the frame, or a future reader who trusts this string and
 * puts it somewhere else, is not the thing that decides whether a delivered file can run code.
 */

const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "div",
  "span",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "strike",
  "del",
  "ins",
  "sub",
  "sup",
  "small",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "blockquote",
  "pre",
  "code",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "colgroup",
  "col",
  "hr",
  "img",
  "a",
]);

/** Elements whose whole subtree goes, whatever the allowlist says about their children. */
const DROPPED_WITH_CONTENT = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "form",
  "input",
  "button",
  "select",
  "textarea",
  "option",
  "link",
  "meta",
  "base",
  "svg",
  "math",
  "video",
  "audio",
  "source",
  "track",
  "canvas",
  "noscript",
  "template",
]);

const ALLOWED_ATTRIBUTES: Readonly<Record<string, ReadonlySet<string>>> = {
  a: new Set(["href", "title"]),
  img: new Set(["src", "alt", "title", "width", "height"]),
  td: new Set(["colspan", "rowspan"]),
  th: new Set(["colspan", "rowspan", "scope"]),
  col: new Set(["span"]),
  colgroup: new Set(["span"]),
  ol: new Set(["start", "type"]),
};

/** Every tag, too, for `class` and `style` on none of them: mammoth emits neither. */

const SAFE_URL = /^(https?:\/\/|mailto:|#|\/)/i;

function escapeText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

type Node = {
  nodeName: string;
  tagName?: string;
  value?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: Node[];
  content?: { childNodes?: Node[] };
};

/** The sanitized HTML. Unknown tags are unwrapped — their text survives, their markup does not. */
export function boundHtml(html: string): string {
  const fragment = parseFragment(html, {
    // `parseFragment` returns a document fragment whose children are the input's.
  }) as unknown as Node;
  return renderChildren(fragment.childNodes ?? []);
}

function renderChildren(children: readonly Node[]): string {
  let out = "";
  for (const child of children) out += render(child);
  return out;
}

function render(node: Node): string {
  // A text node: `nodeName` is `#text`, and `value` is the raw text.
  if (node.nodeName === "#text") return escapeText(node.value ?? "");
  if (node.nodeName === "#comment") return "";
  if (node.nodeName === "#documentType") return "";

  const tag = (node.tagName ?? "").toLowerCase();
  if (DROPPED_WITH_CONTENT.has(tag)) return "";
  const children = node.childNodes ?? node.content?.childNodes ?? [];
  if (!ALLOWED_TAGS.has(tag)) return renderChildren(children);

  const allowed = ALLOWED_ATTRIBUTES[tag];
  let attributes = "";
  for (const attribute of node.attrs ?? []) {
    const name = attribute.name.toLowerCase();
    if (!allowed?.has(name)) continue;
    if (name === "href" || name === "src") {
      // A URL is kept only when it cannot be a `javascript:` or `data:` payload.
      if (!SAFE_URL.test(attribute.value.trim())) continue;
    }
    attributes += ` ${name}="${escapeAttribute(attribute.value)}"`;
  }

  const selfClosing =
    tag === "br" || tag === "hr" || tag === "img" || tag === "col";
  if (selfClosing) return `<${tag}${attributes}>`;
  return `<${tag}${attributes}>${renderChildren(children)}</${tag}>`;
}
