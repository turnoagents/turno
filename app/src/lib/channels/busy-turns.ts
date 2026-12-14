/**
 * The channel's working flag, per turn (#454).
 *
 * TWO TURNS CAN RUN IN ONE CHANNEL. A person's turn and a hop, or two people's turns while one
 * waits: the server only ever announces "a turn started" and "a turn ended", so a plain boolean
 * loses the first one the moment the second ends. With an id on each announcement the browser can
 * keep the set and answer "is anything still running?" itself.
 *
 * THREE SOURCES, KEPT APART. `ids` is what named announcements said; `bare` is what an id-less one
 * said (and starts false, never seeded from the row's `busy`); `work` is the list the server keeps
 * of what the channel is waiting on — a routine firing, a hop. The row's `busy` is the answer of the
 * three, never an input. The Atlas proved both loops: feeding the derived value back made
 * `id on → id off` stay busy, and seeding `bare` from a read made a routine that had already ended
 * keep a conversation "working" until a reload.
 *
 * A TURN WITHOUT AN ID KEEPS THE OLD READING. An older server, or a turn announced by a runner that
 * does not know an id, moves `bare` exactly as it did before; the id set is untouched. That is what
 * keeps a mixed fleet working: the newest event is not always the one with the most information.
 *
 * THE SET IS BOUNDED. Nothing here can tell a late duplicate from a new turn, so the set keeps the
 * last `MAX_TURNS` ids; beyond that the oldest falls out. A reconnect re-reads the channel and
 * starts from what the server says, which is the only honest reset for events that were lost.
 */

export type BusyTurns = {
  /** Turns the server announced as running and has not announced as ended, oldest first. */
  ids: string[];
  /** The last id-less announcement, for turns nobody named. Never derived from `ids`. */
  bare?: boolean;
};

export type ApplyBusyOptions = {
  /**
   * The server's bare end is a run's end for every client (#584). A tab that is not running the
   * turn takes it as the end of the named turns too; a tab running its own turn drops the event
   * before it gets here (`withOwnTurnHeld`), so its named id stays until its own end.
   */
  clearNamedOnBareEnd?: boolean;
};

/** How many named turns one channel remembers. A channel does not run 32 turns at once. */
export const MAX_TURNS = 32;

/** Applies one announcement. Returns the state it was given when the event says nothing about work. */
export function applyBusy(
  state: BusyTurns | undefined,
  event: { busy?: boolean; turnId?: string; bareEnded?: true },
  options?: ApplyBusyOptions,
): BusyTurns {
  const base = state ?? { ids: [], bare: false };
  if (event.busy === undefined) return base;
  if (event.turnId === undefined) {
    if (event.busy === false && options?.clearNamedOnBareEnd)
      return { ids: [], bare: false };
    return { ...base, bare: event.busy };
  }
  if (event.busy) {
    if (base.ids.includes(event.turnId)) return base;
    return { ...base, ids: [...base.ids, event.turnId].slice(-MAX_TURNS) };
  }
  return {
    ...base,
    // The server's bare end, held while this tab's own turn ran (`withOwnTurnHeld`).
    ...(event.bareEnded ? { bare: false } : {}),
    ids: base.ids.filter((id) => id !== event.turnId),
  };
}

/**
 * Whether the channel is working: any named turn, the bare flag when nobody named one, or a work
 * list with something in it. The first two are the wire; the third is the server's stored answer,
 * which is what a read carries and what a routine looks like from a conversation.
 */
export function isBusy(
  state: BusyTurns | undefined,
  work: readonly unknown[] = [],
): boolean {
  const turns = state ?? { ids: [], bare: false };
  return turns.ids.length > 0 || turns.bare === true || work.length > 0;
}
