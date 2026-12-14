import { describe, expect, test } from "bun:test";
import {
  LEASE_TTL_MS,
  LeaseBoard,
  MAX_HELD_STREAMS,
  rankLeases,
} from "@/lib/copilot/stream-lease";

const entry = (
  id: string,
  standing: "active" | "visible" | "hidden",
  at: number,
  beat = at,
) => ({ id, standing, since: at, activeAt: at, beat });

describe("stream lease election", () => {
  test("keeps the two pages the person is most likely watching", () => {
    const board = new LeaseBoard();
    board.hear(entry("old", "active", 1_000));
    board.hear(entry("new", "active", 2_000));
    board.hear(entry("hidden", "hidden", 3_000));

    expect([...board.winners(3_000)]).toEqual(["new", "old"]);
    expect(board.holds("hidden", 3_000)).toBe(false);
  });

  test("the page used most recently wins between equally visible pages", () => {
    const board = new LeaseBoard();
    board.hear({ ...entry("quiet", "active", 1_000), activeAt: 1_000 });
    board.hear({ ...entry("touched", "active", 1_000), activeAt: 2_500 });
    board.hear(entry("third", "active", 3_000));

    expect([...board.winners(3_000)]).toEqual(["third", "touched"]);
  });

  test("a focused page outranks a hidden one, whatever its age", () => {
    const board = new LeaseBoard();
    board.hear(entry("hidden", "hidden", 1_000, 9_000));
    board.hear(entry("second", "hidden", 1_500, 9_000));
    board.hear(entry("focused", "active", 9_000));

    expect([...board.winners(9_000)]).toEqual(["focused", "second"]);
  });

  test("a stable order makes two pages elect the same winners", () => {
    const entries = [
      entry("b", "visible", 1_000),
      entry("a", "visible", 1_000),
      entry("c", "visible", 1_000),
    ];
    expect(rankLeases(entries, 1_000).map((lease) => lease.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  test("the cap is two", () => {
    expect(MAX_HELD_STREAMS).toBe(2);
  });
});

describe("stream lease expiry", () => {
  test("a page that stops beating frees its slot at the TTL", () => {
    const board = new LeaseBoard();
    board.hear(entry("gone", "active", 1_000));
    board.hear(entry("waiting", "active", 1_000));

    expect(board.holds("gone", 1_000)).toBe(true);
    expect(board.prune(1_000 + LEASE_TTL_MS)).toBe(false);
    expect(board.holds("gone", 1_000 + LEASE_TTL_MS)).toBe(true);

    const late = 1_000 + LEASE_TTL_MS + 1;
    expect(board.prune(late)).toBe(true);
    expect(board.holds("gone", late)).toBe(false);
  });

  test("a closed page frees its slot at once", () => {
    const board = new LeaseBoard();
    board.hear(entry("closed", "active", 3_000, 3_000));
    board.hear(entry("first", "active", 2_000, 3_000));
    board.hear(entry("next", "active", 1_000, 3_000));
    expect(board.holds("next", 3_000)).toBe(false);

    board.forget("closed");
    expect(board.holds("next", 3_000)).toBe(true);
  });

  test("the lease is gone well inside the five seconds the tab close allows", () => {
    expect(LEASE_TTL_MS).toBeLessThanOrEqual(5_000);
  });
});
