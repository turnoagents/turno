// Ported from CopilotKit/OpenBot, #2720 (MIT)
import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { askWhoIsSignedIn } from "@/lib/auth/session-check";
import {
  type WindowAttention,
  watchWindowAttention,
  windowAttention,
} from "@/lib/desktop/window-attention";
import { queryClient } from "@/query-client";
import {
  type ControlState,
  cancelControl,
  readControlOutcome,
  releaseControl,
  takeControl,
} from "./control";
import { nextReadIn, SETTLED_MS, STEADY_READS } from "./poll-pace";

type Action = "take" | "release" | "cancel";
type Snapshot = {
  control: ControlState | null;
  busy: boolean;
  problem: string | null;
  /** A control read did not come back, so ownership is unknown and input waits. Not an error. */
  reconnecting: boolean;
  /**
   * The server has no computer for this Bot (404 or not running). The poll stops asking: there is
   * nothing to learn twice a second, and every ask was a request and a console line for an answer
   * that cannot change by itself (#102).
   */
  absent: boolean;
};
const EMPTY: Snapshot = {
  control: null,
  busy: false,
  problem: null,
  reconnecting: false,
  absent: false,
};
type ControlStore = {
  getSnapshot: () => Snapshot;
  refresh: () => Promise<void>;
  change: (action: Action) => Promise<boolean>;
  subscribe: (listener: () => void) => () => void;
};
const stores = new Map<string, ControlStore>();
/**
 * Bots the server has said have no computer running.
 *
 * A control store lives only while a screen is subscribed, and a conversation being opened, closed
 * and reopened made a new one each time — which asked, learned the same 404 or "not running", and
 * stopped, once per open (#102). The fact belongs to the Bot, not to one store, so it is kept here
 * for the life of the page: a new store starts already knowing, and nothing goes out. `refresh`
 * clears it, which is what a screen that has reason to think the computer is up calls.
 */
const noComputer = new Set<string>();
/** How many reads in a row may fail before input is paused: two, about two seconds. */
const MISSED_READS_BEFORE_PAUSE = 2;
/** The pace of the read while something is moving. See `nextReadIn` for when it slows. */
const READ_EVERY_MS = 1000;

/**
 * One authoritative poll and mutation gate per visible Bot, shared by chat, sidebar and modal.
 *
 * The read is scheduled, not an interval: one at a time, never while the window is out of sight,
 * rarely while OpenBot Desktop is behind another app, and less often while the answer stays the
 * same. A slow read holds the next one back instead of stacking connections on the server.
 */
function createControlStore(computerId: string): ControlStore {
  // A Bot a previous screen already learned has no computer: nothing to ask, nothing to show.
  let snapshot: Snapshot = noComputer.has(computerId)
    ? { ...EMPTY, absent: true }
    : EMPTY;
  let version = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading: AbortController | undefined;
  /** Reads in a row that could not reach the computer. See `refresh`. */
  let failures = 0;
  /** The session is gone; no more reads until a new screen/session. */
  let signedOut = false;
  /** Reads in a row that answered what the one before did, which slows the next (`nextReadIn`). */
  let unchanged = 0;
  /**
   * The last read timed out or answered 503, so the computer did not say who holds the wheel. The
   * next read waits `SETTLED_MS`; a good state, or anything the person does, brings the full pace
   * back (#694). Without it a slow computer was asked again one second later, and every open view
   * held another of the browser's six connections.
   */
  let settled = false;
  let attention: WindowAttention = windowAttention();
  let stopWatching: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: Snapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  /**
   * Ask again when the pace says (`nextReadIn`), in place of whatever was planned. A wheel changing
   * hands settles within a read or two, so that is watched at full pace; an absent computer is not
   * asked again by the clock.
   */
  const schedule = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!listeners.size || snapshot.absent || signedOut) return;
    const pace = nextReadIn(
      attention,
      snapshot.control?.transitioning ? 0 : unchanged,
      READ_EVERY_MS,
    );
    // A failed read is not a wheel standing still: it waits before asking the same question again.
    const wait = pace === null || !settled ? pace : Math.max(pace, SETTLED_MS);
    if (wait === null) return;
    timer = setTimeout(() => {
      timer = undefined;
      // A read or a change under way plans the next read when it is done.
      if (!snapshot.busy && !reading) void refresh();
    }, wait);
  };
  const refresh = async () => {
    if (signedOut) return;
    const mine = version;
    reading?.abort();
    const abort = new AbortController();
    reading = abort;
    const read = await readControlOutcome(
      computerId,
      undefined,
      abort.signal,
    ).catch(() => ({ state: null, absent: false, settled: true }));
    if (reading === abort) reading = undefined;
    if (abort.signal.aborted || mine !== version || snapshot.busy) return;
    if (read.settled) settled = true;
    apply(read);
    schedule();
  };
  const apply = (read: Awaited<ReturnType<typeof readControlOutcome>>) => {
    /*
     * A 401 IS NOT A COMPUTER HICCUP: the session is gone. Stop the read loop and ask the app who
     * is signed in; invalidating the query takes the route guard to sign-in. Repeating the read on
     * the one-second pace only made the expired session noisier. (#2816)
     */
    if (read.signedOut) {
      signedOut = true;
      failures = 0;
      if (
        snapshot.control ||
        snapshot.problem ||
        snapshot.reconnecting ||
        snapshot.absent
      )
        publish({
          ...snapshot,
          control: null,
          problem: null,
          reconnecting: false,
          absent: false,
        });
      void queryClient.invalidateQueries({
        queryKey: currentUserQueryOptions().queryKey,
      });
      // And tell the app, so the gate runs again and the tab signs in (`SignedOutWatch`).
      void askWhoIsSignedIn(queryClient);
      return;
    }
    const control = read.state;
    /*
     * A 404 (or "not running") is an answer: this Bot has no computer, and no further ask changes
     * it by itself. It is published once so a screen can stay quiet, and the clock stops. Not
     * `reconnecting`: nothing is being retried, and a person reading "reconnecting" over a Bot that
     * never had a computer would be told about a fault that is not there.
     */
    if (read.absent) {
      noComputer.add(computerId);
      if (snapshot.absent && snapshot.control === null) return;
      publish({
        ...snapshot,
        control: null,
        problem: null,
        reconnecting: false,
        absent: true,
      });
      return;
    }
    /*
     * THE COMPUTER MAY HAVE ARRIVED. A read that answers after a 404 means this Bot has one now —
     * somebody started it, or the deployment caught up — so the poll starts again by itself. That
     * is the half that keeps "no computer" from becoming "never look again".
     */
    noComputer.delete(computerId);
    /*
     * One read that did not come back is not news. It used to blank the control state at once, which
     * took the wheel off a person mid-sentence: their keyboard stopped being forwarded and every key
     * they held was let go over there, for a hiccup the next read recovered from. The computer still
     * refuses input from anybody not holding the wheel, whatever this shows.
     */
    failures = control ? 0 : failures + 1;
    // A read that did come back is proof the computer is answering again: full pace from now.
    if (control) settled = false;
    // A read that did not come back is not a wheel standing still: the next one is not put off.
    if (!control) unchanged = 0;
    if (!control && failures < MISSED_READS_BEFORE_PAUSE && snapshot.control)
      return;
    /*
     * A READ THAT KEPT FAILING IS NOT AN OWNERSHIP ERROR. It means this browser could not ask who
     * holds the wheel, so input waits; that is a quiet reconnecting state, not a red failure. The
     * red line stays for a change that was actually refused or could not be reached.
     */
    const reconnecting = !control;
    const problem = reconnecting ? null : snapshot.problem;
    // The same answer as last time changes nothing on screen, so nothing is told. Every view of the
    // computer re-rendered once a second for a state that had not moved.
    if (
      problem === snapshot.problem &&
      reconnecting === snapshot.reconnecting &&
      JSON.stringify(control) === JSON.stringify(snapshot.control) &&
      !snapshot.absent
    ) {
      if (control) unchanged += 1;
      return;
    }
    unchanged = 0;
    publish({ ...snapshot, control, problem, reconnecting, absent: false });
  };
  /*
   * Keep the same store through Strict Mode resubscriptions and pending mutations.
   *
   * A STORE THAT LEARNED THERE IS NO COMPUTER IS KEPT. It holds one fact — this Bot has none — and
   * throwing it away on unmount made the next screen that asked create a new one, ask again, learn
   * the same 404 and stop: a conversation being opened and closed paid a request each time for an
   * answer that had not changed. Kept, the answer is already there and nothing goes out.
   */
  const disposeWhenUnused = () =>
    queueMicrotask(() => {
      if (
        !listeners.size &&
        !snapshot.busy &&
        !snapshot.absent &&
        stores.get(computerId) === store
      )
        stores.delete(computerId);
    });
  const change = async (action: Action): Promise<boolean> => {
    if (snapshot.busy || snapshot.control?.transitioning) return false;
    const control = snapshot.control;
    const requestId = control?.request?.id;
    if (action !== "take" && !requestId) {
      publish({
        ...snapshot,
        problem:
          "The handoff request could not be identified. Retry the connection.",
        reconnecting: false,
      });
      return false;
    }
    version++;
    reading?.abort();
    publish({ ...snapshot, busy: true, problem: null, reconnecting: false });
    try {
      const next =
        action === "take"
          ? await takeControl(
              computerId,
              control?.requested ? requestId : undefined,
            )
          : requestId
            ? action === "release"
              ? await releaseControl(computerId, requestId)
              : await cancelControl(computerId, requestId)
            : null;
      publish({
        control: next ?? control,
        busy: false,
        problem: next
          ? null
          : "Control could not be changed. Check the connection and retry.",
        reconnecting: false,
        // A change that went through is proof the computer is there.
        absent: next ? false : snapshot.absent,
      });
      return next !== null;
    } catch {
      publish({
        ...snapshot,
        busy: false,
        problem: "The computer could not be reached. Retry when it reconnects.",
        reconnecting: false,
      });
      return false;
    } finally {
      // The person just acted: what follows is watched at full pace.
      unchanged = 0;
      settled = false;
      schedule();
      disposeWhenUnused();
    }
  };
  /*
   * Looked at again (the tab shown, OpenBot Desktop back in front): read at once, at full pace from
   * then on. Out of sight, or behind another app: only the next read moves.
   */
  const onAttention = (next: WindowAttention) => {
    const before = attention;
    attention = next;
    if (next === "hidden" || (next === "unfocused" && before === "shown")) {
      schedule();
      return;
    }
    unchanged = 0;
    settled = false;
    if (!signedOut && !snapshot.busy && !reading) void refresh();
  };
  // Anything the person presses on the page: a read put off because nothing moved comes round soon.
  const onActivity = () => {
    if (unchanged < STEADY_READS && !settled) return;
    unchanged = 0;
    settled = false;
    schedule();
  };
  const store: ControlStore = {
    getSnapshot: () => snapshot,
    // Asked for by the person (Retry): as fresh as a change.
    refresh: () => {
      unchanged = 0;
      settled = false;
      return refresh();
    },
    change,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (!stopWatching) {
        attention = windowAttention();
        unchanged = 0;
        settled = false;
        stopWatching = watchWindowAttention({
          attention: onAttention,
          activity: onActivity,
        });
        /*
         * A store that already learned there is no computer asks nothing and starts no clock.
         * Something that knows the computer may now exist calls `refresh`, which clears `absent`.
         */
        if (!snapshot.busy && !snapshot.absent && !signedOut) void refresh();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        clearTimeout(timer);
        timer = undefined;
        stopWatching?.();
        stopWatching = undefined;
        reading?.abort();
        version++;
        disposeWhenUnused();
      };
    },
  };
  return store;
}
const noSubscription = () => () => undefined;
const emptySnapshot = () => EMPTY;
/**
 * Whether a person other than the signed-in one holds the wheel.
 *
 * The control state names the holder (`heldBy`), and on a Bot shared by several people the wheel in somebody's hands is
 * not necessarily the hands of the person looking: telling them "You have control" and offering Hand back put them
 * at the controls of someone else's session, with their clicks reaching a browser that is recording somebody else. A
 * holder the state does not name (a take from before the wheel knew whose it was) or a signed-in person not known yet
 * reads as the person looking, as every take did before.
 */
export function heldByOther(
  control: ControlState | null,
  me: string | undefined,
): boolean {
  return (
    control?.holder === "human" &&
    control.heldBy !== undefined &&
    me !== undefined &&
    control.heldBy !== me
  );
}

export function useComputerControl(computerId: string, enabled = true) {
  let store = enabled ? stores.get(computerId) : undefined;
  if (enabled && !store) {
    store = createControlStore(computerId);
    stores.set(computerId, store);
  }
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? noSubscription,
    store?.getSnapshot ?? emptySnapshot,
    emptySnapshot,
  );
  // The app's one client, passed rather than found through a provider: this hook runs in places drawn without one.
  const me = useQuery(currentUserQueryOptions(), queryClient).data?.id;
  return {
    ...snapshot,
    /** Someone other than the signed-in person holds the wheel: nothing here is theirs to drive or hand back. */
    someoneElse: heldByOther(snapshot.control, me),
    change: store?.change,
    refresh: store?.refresh,
  };
}
