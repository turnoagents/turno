/**
 * How much of a host path a narrow row shows (#206): both ends, never only the tail.
 *
 * A path is read from both ends: the root says which computer folder this is, and the last segment
 * says which folder. `title` carries the whole string, so cutting the middle never hides it for
 * good.
 */
export function folderPathDisplay(
  path: string,
  tailLength = 18,
): { head: string; tail: string | null } {
  if (path.length <= tailLength + 12) return { head: path, tail: null };
  return { head: path.slice(0, -tailLength), tail: path.slice(-tailLength) };
}
