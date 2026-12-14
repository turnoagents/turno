import { describe, expect, test } from "bun:test";
import { isTurnWorking, type TurnWorkingState } from "@/lib/channels/working";

/**
 * The band's fact, tested where it is decided (#454).
 *
 * THE TWO CASES THAT MATTER are the first pair: the turn the person stopped does not come back when
 * the server keeps working on it, and a turn that starts after the Stop does show. Every other case
 * is here so the fix cannot be "ignore the wire": a turn from another device, a handoff and the
 * browser's own runs still light the band.
 */
const resting: TurnWorkingState = {
  cutOff: false,
  activeTurnIds: [],
  stoppedTurnIds: new Set(),
  stoppedWithoutId: false,
  busyWithoutId: false,
  agentRunning: false,
  replaying: false,
  turnsInFlight: 0,
  turnsAway: 0,
  carryingOn: false,
};

describe("isTurnWorking", () => {
  test("nothing running is not working", () => {
    expect(isTurnWorking(resting)).toBe(false);
  });

  test("the turn I stopped stays hidden while the server still answers it", () => {
    expect(
      isTurnWorking({
        ...resting,
        activeTurnIds: ["turn-a"],
        stoppedTurnIds: new Set(["turn-a"]),
        stoppedWithoutId: true,
        busyWithoutId: true,
        agentRunning: true,
      }),
    ).toBe(false);
  });

  test("a new turn shows after my Stop, on the same channel", () => {
    expect(
      isTurnWorking({
        ...resting,
        activeTurnIds: ["turn-b"],
        stoppedTurnIds: new Set(["turn-a"]),
        stoppedWithoutId: true,
      }),
    ).toBe(true);
  });

  test("two turns, one stopped: the other one keeps the band up", () => {
    expect(
      isTurnWorking({
        ...resting,
        activeTurnIds: ["turn-a", "turn-b"],
        stoppedTurnIds: new Set(["turn-a"]),
        stoppedWithoutId: true,
      }),
    ).toBe(true);
  });

  test("two turns, both stopped: the screen is idle", () => {
    expect(
      isTurnWorking({
        ...resting,
        activeTurnIds: ["turn-a", "turn-b"],
        stoppedTurnIds: new Set(["turn-a", "turn-b"]),
      }),
    ).toBe(false);
  });

  test("the stopped turn ending does not resurrect the band through the bare flags", () => {
    expect(
      isTurnWorking({
        ...resting,
        activeTurnIds: [],
        stoppedTurnIds: new Set(["turn-a"]),
        busyWithoutId: true,
        agentRunning: true,
      }),
    ).toBe(false);
  });

  test("a turn without an id keeps the old rule: stopped means stopped", () => {
    expect(
      isTurnWorking({
        ...resting,
        busyWithoutId: true,
        stoppedWithoutId: true,
      }),
    ).toBe(false);
    expect(isTurnWorking({ ...resting, busyWithoutId: true })).toBe(true);
  });

  test("a turn this browser started is working", () => {
    expect(isTurnWorking({ ...resting, turnsInFlight: 1 })).toBe(true);
  });

  test("a turn from another device is working through the ids or the bare busy", () => {
    expect(isTurnWorking({ ...resting, activeTurnIds: ["turn-b"] })).toBe(true);
    expect(isTurnWorking({ ...resting, busyWithoutId: true })).toBe(true);
  });

  test("a handoff hop carrying the turn on is working", () => {
    expect(isTurnWorking({ ...resting, carryingOn: true })).toBe(true);
  });

  test("the join replaying a thread is not a run", () => {
    expect(
      isTurnWorking({ ...resting, agentRunning: true, replaying: true }),
    ).toBe(false);
    expect(isTurnWorking({ ...resting, agentRunning: true })).toBe(true);
  });

  test("a cut-off conversation is never working", () => {
    expect(
      isTurnWorking({
        ...resting,
        cutOff: true,
        activeTurnIds: ["turn-b"],
        busyWithoutId: true,
      }),
    ).toBe(false);
  });
});
