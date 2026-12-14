/**
 * The vendored brand marks, as the URLs of the files the build copies out (#401).
 *
 * The same files the desktop setup window draws, read from `shared/marks/` so there is one copy of
 * each vendor's artwork rather than two to keep in step. See `shared/marks/README.md` before
 * adding, renaming or drawing anything here: the rules in it are the reason a brand with no mark
 * shows its name alone instead of a monogram we invented.
 *
 * As URLs rather than SVG source on purpose: an `<img>` cannot execute anything, so drawing these
 * needs no `dangerouslySetInnerHTML` and what is in the file never becomes a security question.
 *
 * URLs, not inlined data URIs: 280 marks inlined were 2.1 MB of the main script, read before the
 * sign-in screen could draw. Now the script holds one short line per mark and the browser fetches a
 * mark when a row first draws it, and keeps it. `vite.config.ts` turns inlining off for this folder,
 * or Vite would still inline every mark under 4 kB. What a mark looks like (one colour, own ground)
 * can no longer be read from the URL, so `marks-traits.ts` holds it.
 */
const files = import.meta.glob("../../../shared/marks/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;

const byId = new Map<string, string>(
  Object.entries(files).map(([path, uri]) => [
    path.replace(/^.*\/marks\//, "").replace(".svg", ""),
    uri,
  ]),
);

/** The mark for a brand id, or null where no maintained set has one. */
export function markFor(id: string | null | undefined): string | null {
  return (
    (id &&
      byId.get(
        id === "github-mcp" ? "github" : id === "gmail-mcp" ? "gmail" : id,
      )) ??
    null
  );
}
