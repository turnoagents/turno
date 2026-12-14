/**
 * The dark-theme file of a mark, from `shared/marks/<id>-dark.svg` (see `marks-dark.ts` for which
 * marks have one and how it is made), a URL like the marks themselves (see `marks.ts`).
 *
 * Its own module, not an export of `lib/marks.ts`: many tests replace `@/lib/marks` with a stub that
 * has `markFor` alone, and a second named export there would break every one of them.
 */
const files = import.meta.glob("../../../shared/marks/*-dark.svg", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;

const byId = new Map<string, string>(
  Object.entries(files).map(([path, uri]) => [
    path.replace(/^.*\/marks\//, "").replace("-dark.svg", ""),
    uri,
  ]),
);

/** The white version of a fixed near-black mark, or null where the mark needs none. */
export function markDarkFor(id: string | null | undefined): string | null {
  return (id && byId.get(id)) ?? null;
}
