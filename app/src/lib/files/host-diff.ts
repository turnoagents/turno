import { structuredPatch } from "diff";

/**
 * The difference between the two texts a host edit carries (#664), as rows for the preview and as
 * the counts the block's chip shows.
 *
 * BOTH ENDS GET THEIR FINAL NEWLINE. `structuredPatch` treats "a\nb" and "a\nb\n" as different
 * lines, so an edit that only appended `c` used to read "−b +b +c". The preview is a summary, not a
 * patch to apply, so the missing newline at the end of either side is not a change worth drawing.
 */
export type HostDiffRow = {
  /** The row's place in the diff; a diff is read top to bottom and never reordered. */
  id: number;
  kind: "add" | "del" | "same" | "gap";
  text: string;
};

export type HostDiff = {
  rows: HostDiffRow[];
  added: number;
  removed: number;
};

function withFinalNewline(text: string): string {
  if (text === "" || text.endsWith("\n")) return text;
  return `${text}\n`;
}

export function hostDiff(before: string, after: string): HostDiff {
  const patch = structuredPatch(
    "",
    "",
    withFinalNewline(before),
    withFinalNewline(after),
    undefined,
    undefined,
    { context: 3 },
  );
  const rows: HostDiffRow[] = [];
  let added = 0;
  let removed = 0;
  for (const [index, hunk] of patch.hunks.entries()) {
    if (index > 0) rows.push({ id: rows.length, kind: "gap", text: "" });
    for (const line of hunk.lines) {
      // "\ No newline at end of file" is about the patch format, not the code.
      if (line.startsWith("\\")) continue;
      const mark = line.charAt(0);
      const kind = mark === "+" ? "add" : mark === "-" ? "del" : "same";
      if (kind === "add") added += 1;
      if (kind === "del") removed += 1;
      rows.push({ id: rows.length, kind, text: line.slice(1) });
    }
  }
  return { rows, added, removed };
}
