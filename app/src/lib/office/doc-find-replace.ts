import type { Editor } from "@tiptap/react";

export interface DocSearchMatch {
  from: number;
  to: number;
}

/**
 * Finds all occurrences of `query` across text nodes in a TipTap/ProseMirror document,
 * returning ProseMirror document positions (`from`, `to`) so replacements go through
 * normal editor transactions and support full Undo (`Ctrl/Cmd+Z`).
 */
export function findDocMatches(
  editor: Editor,
  query: string,
  options?: { caseSensitive?: boolean },
): DocSearchMatch[] {
  const needle = query;
  if (!needle) return [];
  const caseSensitive = options?.caseSensitive ?? false;
  const normalizedNeedle = caseSensitive ? needle : needle.toLowerCase();
  const matches: DocSearchMatch[] = [];

  editor.state.doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    const haystack = caseSensitive ? node.text : node.text.toLowerCase();
    let offset = 0;
    while (offset <= haystack.length - normalizedNeedle.length) {
      const idx = haystack.indexOf(normalizedNeedle, offset);
      if (idx === -1) break;
      matches.push({
        from: pos + idx,
        to: pos + idx + needle.length,
      });
      offset = idx + Math.max(1, needle.length);
    }
  });

  return matches;
}

/**
 * Replaces a single match using a ProseMirror transaction (undoable via `editor.commands.undo()`).
 */
export function replaceDocMatch(
  editor: Editor,
  match: DocSearchMatch,
  replacement: string,
): boolean {
  const tr = editor.state.tr.insertText(replacement, match.from, match.to);
  editor.view.dispatch(tr);
  return true;
}

/**
 * Replaces all occurrences in reverse document order inside a single transaction so
 * one Undo reverts the entire "Replace all" action cleanly.
 */
export function replaceAllDocMatches(
  editor: Editor,
  query: string,
  replacement: string,
  options?: { caseSensitive?: boolean },
): number {
  const matches = findDocMatches(editor, query, options);
  if (matches.length === 0) return 0;
  const tr = editor.state.tr;
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const m = matches[i];
    tr.insertText(replacement, m.from, m.to);
  }
  editor.view.dispatch(tr);
  return matches.length;
}
