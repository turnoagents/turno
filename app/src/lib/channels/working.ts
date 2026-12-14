/**
 * WHETHER A TURN IS RUNNING, in one place, so a screen cannot answer it two ways (#454).
 *
 * THE STOP IS THE PERSON'S ANSWER, AND IT WINS — BUT ONLY FOR THE TURN THEY STOPPED. Stop aborts
 * this browser's run; the server keeps its own until the model comes back, and `busy`/`isRunning`
 * keep saying "working" for however long that takes. So a turn the person stopped does not draw a
 * band, whatever the wire still says.
 *
 * A TURN THAT STARTED AFTER IT DOES. The old rule was a single "the person stopped" flag, and it
 * hid every later turn until this screen sent something — a turn from another device included. With
 * the server naming turns, the rule is per id: of the turns the channel announces, the band is up
 * when at least one is not in the stopped set. When every announced turn was stopped, the screen is
 * idle even if the server's stale flags disagree.
 *
 * A TURN WITHOUT AN ID KEEPS THE OLD RULE, which is the honest one: nothing distinguishes it from
 * the turn that was stopped.
 *
 * The rest is #465's reading, kept as it was: `agent.isRunning` is true for the whole replay of a
 * thread's history, so a replay is not a run; the counters are what this browser started and still
 * owes; `busy` is the server's own word, the only one a turn from another device has.
 */
export type TurnWorkingState = {
  /** The conversation is closed for this screen (deleted, archived, cut off by the plan). */
  cutOff: boolean;
  /** Turns the channel announces as running, by id. Empty when the server named none. */
  activeTurnIds: readonly string[];
  /** The turn ids this screen stopped. Cleared by the next send. */
  stoppedTurnIds: ReadonlySet<string>;
  /** A Stop with no id to match (a server or a turn that named none): today's rule. */
  stoppedWithoutId: boolean;
  /** The channel says busy with no turn named — an older server, or a runner without an id. */
  busyWithoutId: boolean;
  /** The agent reports a run on the wire — which includes the join replaying a thread. */
  agentRunning: boolean;
  /** The join is reconstructing the thread and has found no turn going yet. */
  replaying: boolean;
  /** Turns this browser started and has not seen come back, the gaps between tools included. */
  turnsInFlight: number;
  /** Turns started here, in other conversations this screen left, that are still going. */
  turnsAway: number;
  /** A handoff hop is carrying this conversation's turn on. */
  carryingOn: boolean;
};

export function isTurnWorking(state: TurnWorkingState): boolean {
  if (state.cutOff) return false;
  if (state.activeTurnIds.some((id) => !state.stoppedTurnIds.has(id))) {
    return true;
  }
  if (state.stoppedWithoutId) return false;
  /*
   * Everything the channel announced was stopped and has ended: idle until something new is named.
   * The bare flags are exactly what the old turn leaves behind while it winds down.
   */
  if (state.stoppedTurnIds.size > 0) return false;
  return (
    (state.agentRunning && !state.replaying) ||
    state.turnsInFlight > 0 ||
    state.turnsAway > 0 ||
    state.carryingOn ||
    state.busyWithoutId
  );
}
