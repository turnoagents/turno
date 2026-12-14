import { describe, expect, test } from "bun:test";
import { applyBusy, isBusy, MAX_TURNS } from "@/lib/channels/busy-turns";

/**
 * The set behind the working flag (#454). The reason the bare flag is its own field is the second
 * case: `id on → id off` used to end with the derived `busy` still true, and the line never left.
 */
describe("applyBusy", () => {
  test("a named turn starts and ends, and the answer is not busy", () => {
    const started = applyBusy(undefined, { busy: true, turnId: "turn-a" });
    expect(started?.ids).toEqual(["turn-a"]);
    expect(isBusy(started)).toBe(true);

    const ended = applyBusy(started, { busy: false, turnId: "turn-a" });
    expect(ended?.ids).toEqual([]);
    expect(isBusy(ended)).toBe(false);
  });

  test("the derived answer is never an input: id on, id off ends idle", () => {
    // The row's `busy` was true because of the turn itself. Feeding it back is the old defect.
    let state = { ids: [] as string[], bare: false };
    state = applyBusy(state, { busy: true, turnId: "turn-a" }) as typeof state;
    expect(isBusy(state)).toBe(true);
    state = applyBusy(state, { busy: false, turnId: "turn-a" }) as typeof state;

    expect(state.ids).toEqual([]);
    expect(state.bare).toBe(false);
    expect(isBusy(state)).toBe(false);
  });

  test("a bare start and end move only the bare flag", () => {
    const on = applyBusy(undefined, { busy: true });
    expect(on?.bare).toBe(true);
    expect(on?.ids).toEqual([]);
    expect(isBusy(on)).toBe(true);

    const off = applyBusy(on, { busy: false });
    expect(isBusy(off)).toBe(false);
  });

  test("id on, bare on/off, id off: the bare end does not hide the named turn", () => {
    let state = applyBusy(undefined, { busy: true, turnId: "turn-a" });
    state = applyBusy(state, { busy: true });
    state = applyBusy(state, { busy: false });
    expect(isBusy(state)).toBe(true);

    state = applyBusy(state, { busy: false, turnId: "turn-a" });
    expect(isBusy(state)).toBe(false);
  });

  test("two turns, the first ends: the channel is still busy", () => {
    const both = applyBusy(
      applyBusy(undefined, { busy: true, turnId: "turn-a" }),
      { busy: true, turnId: "turn-b" },
    );
    const afterFirst = applyBusy(both, { busy: false, turnId: "turn-a" });

    expect(afterFirst?.ids).toEqual(["turn-b"]);
    expect(isBusy(afterFirst)).toBe(true);
  });

  test("the same start twice is one turn", () => {
    const once = applyBusy(undefined, { busy: true, turnId: "turn-a" });
    const twice = applyBusy(once, { busy: true, turnId: "turn-a" });
    expect(twice?.ids).toEqual(["turn-a"]);
  });

  test("the set is bounded: the oldest falls out at MAX_TURNS", () => {
    let state = applyBusy(undefined, { busy: true, turnId: "turn-0" });
    for (let index = 1; index < MAX_TURNS + 3; index += 1) {
      state = applyBusy(state, { busy: true, turnId: `turn-${index}` });
    }

    expect(state?.ids).toHaveLength(MAX_TURNS);
    expect(state?.ids[0]).toBe("turn-3");
    expect(state?.ids.at(-1)).toBe(`turn-${MAX_TURNS + 2}`);
  });

  test("a work list with something in it is busy even with no turn named", () => {
    expect(isBusy(undefined, [{ kind: "routine" }])).toBe(true);
    expect(isBusy({ ids: [], bare: false }, [])).toBe(false);
    expect(isBusy({ ids: [], bare: true }, [])).toBe(true);
  });

  test("the turn that ended is gone even when it was never started here", () => {
    const ended = applyBusy(
      { ids: ["turn-a"] },
      { busy: false, turnId: "turn-b" },
    );
    expect(ended?.ids).toEqual(["turn-a"]);
  });
});
