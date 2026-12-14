import type { ReactNode } from "react";

/**
 * @NAME IN A SPACE, IN THE BRAND COLOUR (Figma Espaços 1: "@Iris" semibold in `--text-brand`).
 *
 * Only the names of the Bots in this Space are marked, so an e-mail address or a stray "@" stays
 * plain text. Longest names first, so "@Ana Paula" is not cut at "@Ana".
 */
const MENTION_CLASS = "font-semibold text-(--text-brand)";

function mentionPattern(names: readonly string[]): RegExp | null {
  const clean = [...new Set(names.map((name) => name.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (clean.length === 0) return null;
  // Not after a letter, digit or dot (an e-mail), and not followed by another letter.
  return new RegExp(
    `(?<![\\p{L}\\p{N}._-])@(?:${clean.join("|")})(?![\\p{L}\\p{N}])`,
    "giu",
  );
}

/** The classes a reply's column gives the `ins` the Markdown mentions become. */
export const SPACE_MENTION_INS =
  "[&_ins]:font-semibold [&_ins]:text-(--text-brand) [&_ins]:no-underline";

/** A person's plain line, with the Space's @names marked. */
export function withSpaceMentions(
  text: string,
  names: readonly string[],
): ReactNode {
  const pattern = mentionPattern(names);
  if (!pattern) return text;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) parts.push(text.slice(last, at));
    parts.push(
      <span className={MENTION_CLASS} data-mention="" key={`${at}`}>
        {match[0]}
      </span>,
    );
    last = at + match[0].length;
  }
  if (parts.length === 0) return text;
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

type MdNode = {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
};

/**
 * The same marking inside a Bot's Markdown: text nodes outside code and links are split, and each
 * @name becomes a span the renderer draws as it draws any other element.
 */
export function remarkSpaceMentions(options: { names: readonly string[] }) {
  const pattern = mentionPattern(options.names);
  return (tree: MdNode) => {
    if (!pattern) return;
    const walk = (node: MdNode) => {
      if (!node.children) return;
      if (
        node.type === "link" ||
        node.type === "inlineCode" ||
        node.type === "code"
      )
        return;
      const next: MdNode[] = [];
      for (const child of node.children) {
        if (child.type !== "text" || typeof child.value !== "string") {
          walk(child);
          next.push(child);
          continue;
        }
        const value = child.value;
        let last = 0;
        let split = false;
        for (const match of value.matchAll(pattern)) {
          const at = match.index ?? 0;
          if (at > last)
            next.push({ type: "text", value: value.slice(last, at) });
          next.push({
            type: "spaceMention",
            /*
             * `ins`, not a span with a class: the Markdown renderer sanitizes classes away, and
             * `ins` is kept. The reply's column styles it (`SPACE_MENTION_INS`).
             */
            data: { hName: "ins" },
            children: [{ type: "text", value: match[0] }],
          });
          last = at + match[0].length;
          split = true;
        }
        if (!split) next.push(child);
        else if (last < value.length)
          next.push({ type: "text", value: value.slice(last) });
      }
      node.children = next;
    };
    walk(tree);
  };
}
