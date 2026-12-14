import { describe, expect, test } from "bun:test";
import {
  hashEntry,
  reconcileEntries,
  type StoredEntry,
} from "../src/learning/memory-identity";

/** Stored rows for a file whose entries are `texts`, with ids `id-0`, `id-1`, ... */
function stored(texts: string[]): StoredEntry[] {
  return texts.map((text, position) => ({
    id: `id-${position}`,
    position,
    hash: hashEntry(text),
  }));
}

function minter() {
  let n = 0;
  return () => `new-${++n}`;
}

describe("stable memory ids", () => {
  test("an unchanged file keeps every id and is not ambiguous", () => {
    const before = stored(["a", "b", "c"]);
    const result = reconcileEntries(
      before,
      ["a", "b", "c"].map(hashEntry),
      minter(),
    );
    expect(result.entries.map((entry) => entry.id)).toEqual([
      "id-0",
      "id-1",
      "id-2",
    ]);
    expect(
      result.entries.every((entry) => !entry.isNew && !entry.ambiguous),
    ).toBe(true);
    expect(result.dropped).toEqual([]);
  });

  test("an entry inserted in the middle gets a new id; the others keep theirs", () => {
    const result = reconcileEntries(
      stored(["a", "b"]),
      ["a", "x", "b"].map(hashEntry),
      minter(),
    );
    expect(result.entries.map((entry) => entry.id)).toEqual([
      "id-0",
      "new-1",
      "id-1",
    ]);
    expect(result.entries[1]?.isNew).toBe(true);
    expect(result.dropped).toEqual([]);
  });

  test("deleting the first entry shifts positions but drops only that entry's id", () => {
    const result = reconcileEntries(
      stored(["a", "b", "c"]),
      ["b", "c"].map(hashEntry),
      minter(),
    );
    expect(result.entries.map((entry) => entry.id)).toEqual(["id-1", "id-2"]);
    expect(result.entries.every((entry) => !entry.ambiguous)).toBe(true);
    expect(result.dropped).toEqual(["id-0"]);
  });

  test("a deleted middle entry leaves its neighbours' ids intact", () => {
    const result = reconcileEntries(
      stored(["a", "b", "c", "d"]),
      ["a", "c", "d"].map(hashEntry),
      minter(),
    );
    expect(result.entries.map((entry) => entry.id)).toEqual([
      "id-0",
      "id-2",
      "id-3",
    ]);
    expect(result.dropped).toEqual(["id-1"]);
  });

  test("a repeated content whose position moved is ambiguous: its id is kept, no event is owed", () => {
    // `same` sits at 0 and 2 before; the first copy is deleted, so the survivor's position moves.
    const result = reconcileEntries(
      stored(["same", "other", "same"]),
      ["other", "same"].map(hashEntry),
      minter(),
    );
    expect(result.entries.length).toBe(2);
    expect(result.entries.some((entry) => entry.ambiguous)).toBe(true);
    expect(new Set(result.entries.map((entry) => entry.id)).size).toBe(2);
  });

  test("a changed entry is a new id: the old content is gone, the new one is new", () => {
    const result = reconcileEntries(
      stored(["a", "b"]),
      ["a", "B"].map(hashEntry),
      minter(),
    );
    expect(result.entries[0]?.id).toBe("id-0");
    expect(result.entries[1]?.isNew).toBe(true);
    expect(result.dropped).toEqual(["id-1"]);
  });

  test("an empty file drops every stored id; a first look mints one id per entry", () => {
    expect(reconcileEntries(stored(["a", "b"]), [], minter()).dropped).toEqual([
      "id-0",
      "id-1",
    ]);
    const fresh = reconcileEntries([], ["a", "b"].map(hashEntry), minter());
    expect(fresh.entries.map((entry) => entry.id)).toEqual(["new-1", "new-2"]);
    expect(fresh.entries.every((entry) => entry.isNew)).toBe(true);
  });
});
