/**
 * Stable ids for a Bot's memory entries (`MEMORY.md` and `USER.md`).
 *
 * The Hermes keeps memories as an ordered list in a file, so an entry's position is not an identity:
 * deleting one entry moves every entry after it. This module keeps a UUID per entry and matches the
 * entries of a file as they are now against the entries it saw last time, by content hash, in order
 * (a longest common subsequence). Matched entries keep their UUID, new entries get a new one, and
 * entries that disappeared lose theirs.
 *
 * When one content appears more than once in a file, the match can be read two ways. Those matches
 * keep their UUID but are marked `ambiguous`, and the caller emits no event for them: it would be
 * guessing which person-visible memory changed.
 *
 * Pure: no I/O. The caller persists the result under the Bot's profile lease.
 */
import { createHash, randomUUID } from "node:crypto";

export type StoredEntry = {
  id: string;
  position: number;
  hash: string;
};

export type ReconciledEntry = {
  id: string;
  /** No stored entry matched: the UUID was just minted. */
  isNew: boolean;
  /** Matched, but the content repeats in this file and the position moved: no event for it. */
  ambiguous: boolean;
};

export type Reconciliation = {
  /** One per current entry, in the file's order. */
  entries: ReconciledEntry[];
  /** UUIDs of stored entries that no longer exist. */
  dropped: string[];
};

/** Sequences longer than this are not aligned; the caller treats every entry as new (safe, no events). */
const MAX_ALIGNED = 2_000;

export function hashEntry(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Matches `current` (hashes, in file order) against `stored` (sorted by position) and returns the id
 * of each current entry. `mint` is injectable so tests get predictable ids.
 */
export function reconcileEntries(
  stored: readonly StoredEntry[],
  current: readonly string[],
  mint: () => string = randomUUID,
): Reconciliation {
  const ordered = [...stored].sort((a, b) => a.position - b.position);
  const pairs =
    ordered.length <= MAX_ALIGNED && current.length <= MAX_ALIGNED
      ? alignedPairs(
          ordered.map((entry) => entry.hash),
          current,
        )
      : [];

  const hashCount = new Map<string, number>();
  for (const entry of ordered)
    hashCount.set(entry.hash, (hashCount.get(entry.hash) ?? 0) + 1);
  const currentCount = new Map<string, number>();
  for (const hash of current)
    currentCount.set(hash, (currentCount.get(hash) ?? 0) + 1);

  const matchOfCurrent = new Map<number, number>();
  for (const [i, j] of pairs) matchOfCurrent.set(j, i);

  const usedStored = new Set<number>();
  const entries: ReconciledEntry[] = current.map((hash, j) => {
    const i = matchOfCurrent.get(j);
    if (i === undefined) return { id: mint(), isNew: true, ambiguous: false };
    usedStored.add(i);
    const stored0 = ordered[i] as StoredEntry;
    const moved = stored0.position !== j;
    const repeated =
      (hashCount.get(hash) ?? 0) > 1 || (currentCount.get(hash) ?? 0) > 1;
    return { id: stored0.id, isNew: false, ambiguous: moved && repeated };
  });

  const dropped = ordered
    .filter((_, i) => !usedStored.has(i))
    .map((entry) => entry.id);
  return { entries, dropped };
}

/**
 * Longest common subsequence of two hash lists, as index pairs in increasing order. Ties are broken
 * toward the earlier position on both sides, so an unchanged file matches exactly itself.
 */
function alignedPairs(
  a: readonly string[],
  b: readonly string[],
): Array<[number, number]> {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  // table[i * width + j] = LCS length of a[i..] and b[j..]; flat so every read is a plain index.
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const diagonal = table[(i + 1) * width + j + 1] ?? 0;
      const down = table[(i + 1) * width + j] ?? 0;
      const right = table[i * width + j + 1] ?? 0;
      table[i * width + j] =
        a[i] === b[j] ? diagonal + 1 : Math.max(down, right);
    }
  }
  const at = (i: number, j: number) => table[i * width + j] ?? 0;
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j] && at(i, j) === at(i + 1, j + 1) + 1) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}
