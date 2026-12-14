import { useQueryClient } from "@tanstack/react-query";
import { type MutableRefObject, useEffect, useRef } from "react";
import {
  type AgentChannel,
  type ChannelSummary,
  type ChannelWork,
  channelKeys,
} from "@/lib/channels/queries";
import { onRunStartedAway } from "@/lib/channels/turns-finished-away";
import { type useAgent, useTurnoChat } from "@/lib/turno-chat";
import { whileObserved } from "./approval-context";
import {
  quietRunPeriod,
  type RunLiveness,
  SILENT_AFTER_ASKS,
  watchQuietRun,
} from "./quiet-run";
import { onStreamLeaseRegain, streamUnderLease } from "./stream-lease";

type FollowAgent = ReturnType<typeof useAgent>["agent"];

/** What the follow hook needs from either read: the open conversation or its roster row. */
export type FollowRow = {
  id: string;
  busy?: boolean;
  work?: readonly ChannelWork[];
  lastMessage: string | null;
  lastMessageAt: string | null;
  lastMessageAgentId: string | null;
};

/**
 * The open conversation's own read first, the roster row as the fallback (#489).
 *
 * A turn started on another device is announced on the socket, and `use-channel-events` writes the
 * announcement into both reads. The open conversation is the one the person is looking at; using it
 * means a lost or late roster patch cannot leave the join behind. The roster still supplies the last
 * line when the socket has not said it yet.
 */
export function followRow(
  detail: AgentChannel | undefined,
  listing: ChannelSummary | undefined,
): FollowRow | undefined {
  if (!detail) return listing;
  return {
    id: detail.id,
    busy: detail.busy,
    work: detail.work,
    lastMessage:
      detail.lastMessage !== undefined
        ? detail.lastMessage
        : (listing?.lastMessage ?? null),
    lastMessageAt: detail.lastMessageAt ?? listing?.lastMessageAt ?? null,
    lastMessageAgentId:
      detail.lastMessageAgentId !== undefined
        ? detail.lastMessageAgentId
        : (listing?.lastMessageAgentId ?? null),
  };
}

/** Delay before each join retry, after a join that found no run. The list is the cap. */
export const JOIN_RETRY_DELAYS_MS = [
  0, 350, 900, 2_000, 4_000, 6_000, 8_000,
] as const;
/** How long a join may be open without a run event before it is released and retried. */
const NO_RUN_MS = 12_000;
/** How long a person's new message keeps the follow trying before the roster has caught up. */
const PERSON_SIGNAL_MS = 15_000;
/** Retries of the person's stored line while the store catches up (the list is the cap). */
const PERSON_RETRY_DELAYS_MS = [0, 300, 700, 1_500, 3_000, 5_000] as const;

/** Whether this channel's row says a turn is going, from any device. */
export function channelIsBusy(
  channels: readonly Pick<FollowRow, "id" | "busy" | "work">[] | undefined,
  channelId: string,
): boolean {
  const row = (channels ?? []).find((channel) => channel.id === channelId);
  return row?.busy === true || (row?.work?.length ?? 0) > 0;
}

/**
 * Whether a turn the roster reports should be joined from here.
 *
 * Kept pure and exported so the gates are provable without a browser: the turn is this tab's own,
 * a join is already open, the cache storm guard has not passed, or the bounded retry list is spent.
 */
export function canFollowTurn({
  busy,
  ownsTurn,
  active,
  now,
  lastAttempt,
  attempt,
}: {
  busy: boolean;
  ownsTurn: boolean;
  active: boolean;
  now: number;
  lastAttempt: number;
  attempt: number;
}): boolean {
  return (
    busy &&
    !ownsTurn &&
    !active &&
    now - lastAttempt >= 250 &&
    attempt < JOIN_RETRY_DELAYS_MS.length
  );
}

/**
 * Follows a turn another device started in this conversation (#489).
 *
 * The conversation already joins a turn when it opens (`connectAgent`), but one open before the
 * turn began only learned about it when the reply was stored. This hook closes that gap:
 *
 *  - the roster is the signal. A new person's message starts the attempt even before the `busy`
 *    patch arrives; the person's stored line is read and retried while the store catches up;
 *  - the join is the same `connectAgent` the mount uses, through `whileObserved`. A join that finds
 *    no run is released by a run-event watchdog and retried with backoff; the list is the cap;
 *  - the conversation's own join is detached first when it is still open and a turn that began
 *    after this screen opened needs the opening snapshot;
 *  - one join at a time, never for this tab's own turn, and the shared `joining` ref makes the
 *    history read wait for the join before merging (the duplicate the old comment describes);
 *  - returning from the background refetches the roster but never restarts a healthy stream; a
 *    dead one is joined again.
 */
export function useFollowTurn({
  channelId,
  agent,
  after,
  ownsTurn,
  joining,
  ask,
  onEnd,
  onFollow,
  onPerson,
}: {
  channelId: string;
  agent: FollowAgent;
  /** The conversation's mount join: no follow may race it. */
  after: Promise<void>;
  /** Whether this tab is running a turn of its own. */
  ownsTurn: () => boolean;
  /** The one join slot the history read also waits on. */
  joining: MutableRefObject<Promise<void>>;
  /** Whether the conversation still has a run going, and any native approval it waits on. */
  ask: () => Promise<{
    outcome: RunLiveness;
    waiting: { until: number | null } | null;
  }>;
  /** Called when this screen joins a turn another device started, before the join. */
  onFollow?: () => void;
  /** Called when a follow join ends, before anything is read back. */
  onEnd?: () => void;
  /** Reads the stored person line, returning whether it is on screen now. */
  onPerson?: (preview: string) => boolean | Promise<boolean>;
}): void {
  const { copilotkit } = useTurnoChat();
  const queryClient = useQueryClient();
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const ownsTurnRef = useRef(ownsTurn);
  ownsTurnRef.current = ownsTurn;
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;
  const onFollowRef = useRef(onFollow);
  onFollowRef.current = onFollow;
  const onPersonRef = useRef(onPerson);
  onPersonRef.current = onPerson;
  const askRef = useRef(ask);
  askRef.current = ask;

  useEffect(() => {
    let mounted = true;
    let active = false;
    let lastAttempt = 0;
    let attempt = 0;
    let firstSync = true;
    let lastBusy = false;
    let retryTimer: number | undefined;
    let personTimer: number | undefined;
    let personTry = 0;
    let personSignalAt = 0;
    let lastPersonAt = "";
    let lastPersonPreview = "";
    let sawRow = false;

    const roster = (): readonly ChannelSummary[] | undefined =>
      queryClient
        .getQueryData<{
          pages: { channels: ChannelSummary[] }[];
        }>(channelKeys.list())
        ?.pages.flatMap((page) => page.channels);
    const detailNow = () =>
      queryClient.getQueryData<AgentChannel>(channelKeys.detail(channelId));
    const listedNow = () =>
      (roster() ?? []).find((channel) => channel.id === channelId);
    const clearRetry = () => {
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
        retryTimer = undefined;
      }
    };
    const clearPerson = () => {
      if (personTimer !== undefined) {
        window.clearTimeout(personTimer);
        personTimer = undefined;
      }
    };

    const starting = () =>
      channelIsBusy(roster(), channelId) ||
      (personSignalAt > 0 && Date.now() - personSignalAt < PERSON_SIGNAL_MS);

    /**
     * The person's line does not wait for the run's opening snapshot: the store may lag, so one
     * read is not enough. Retried while the callback says it is not on screen, with a cap.
     */
    const tryPerson = () => {
      if (!mounted || ownsTurnRef.current() || !onPersonRef.current) return;
      const preview = lastPersonPreview;
      const attemptPerson = async () => {
        let shown = false;
        try {
          shown = (await onPersonRef.current?.(preview)) === true;
        } catch {
          shown = false;
        }
        if (!mounted || shown || ownsTurnRef.current()) {
          if (shown) personTry = 0;
          return;
        }
        personTry += 1;
        if (personTry >= PERSON_RETRY_DELAYS_MS.length) return;
        personTimer = window.setTimeout(() => {
          personTimer = undefined;
          void attemptPerson();
        }, PERSON_RETRY_DELAYS_MS[personTry]);
      };
      clearPerson();
      personTry = 0;
      void attemptPerson();
    };

    /**
     * One join attempt. A join that carries no run is released by the watchdog and retried with
     * backoff; a join that hears a run is the one and only stream until the turn ends.
     */
    const follow = (restart: boolean) => {
      if (!mounted || active) return;
      if (
        !canFollowTurn({
          active,
          attempt,
          busy: starting(),
          lastAttempt,
          now: Date.now(),
          ownsTurn: ownsTurnRef.current(),
        })
      )
        return;
      active = true;
      lastAttempt = Date.now();
      // A turn of another device is going here: this screen's next send carries the thread's people.
      onFollowRef.current?.();
      const target = agentRef.current;
      let heard = false;
      const join = (async () => {
        if (restart && target.isRunning) {
          try {
            await target.detachActiveRun();
          } catch {
            // Nothing left to detach: the connect below is still the join that matters.
          }
        } else {
          // The mount join comes first: two joins over one thread would race the replay.
          await after;
        }
        if (!mounted || !starting() || ownsTurnRef.current()) {
          return;
        }
        const current = agentRef.current;
        if (current.isRunning) {
          return;
        }
        let noRunTimer: number | undefined;
        const watching = current.subscribe?.({
          onRunInitialized: () => {
            heard = true;
            // A join that heard a run is a join that worked: the retry cap is for joins that hear
            // nothing, not for a live run whose stream may later go silent.
            attempt = 0;
            if (noRunTimer !== undefined) {
              window.clearTimeout(noRunTimer);
              noRunTimer = undefined;
            }
          },
          onRunStartedEvent: () => {
            heard = true;
            attempt = 0;
            if (noRunTimer !== undefined) {
              window.clearTimeout(noRunTimer);
              noRunTimer = undefined;
            }
          },
        });
        // A connect kept open by the roster but never receiving a run is not a stream; release it
        // so the bounded backoff can try again.
        noRunTimer = window.setTimeout(() => {
          noRunTimer = undefined;
          if (!heard) void current.detachActiveRun().catch(() => undefined);
        }, NO_RUN_MS);
        /*
         * A JOIN THAT WENT SILENT IS JOINED AGAIN (#585). The service that carries a run's events
         * can stop sending them without closing the join: the runtime says the run is going and
         * nothing arrives. The watch ends `silent`, the join is let go of here, and the retry below
         * joins the thread again, which replays what was missed.
         */
        let quiet: ReturnType<typeof watchQuietRun> | null = null;
        const watch = watchQuietRun({
          ask: async () => {
            const answer = await askRef.current();
            // A native approval is a live turn waiting on the person, not a stream gone missing.
            if (answer.waiting) quiet?.heard();
            return answer.outcome;
          },
          quietMs: quietRunPeriod.ms,
          silentAfter: SILENT_AFTER_ASKS,
        });
        quiet = watch;
        try {
          const outcome = await Promise.race([
            whileObserved(current, () =>
              streamUnderLease(current, () =>
                copilotkit.connectAgent({ agent: current }),
              ),
            ).then(() => "joined" as const),
            watch.over,
          ]);
          if (outcome === "silent")
            await current.detachActiveRun().catch(() => undefined);
        } catch {
          // A join that fails is a join that is over; `onEnd` reads what the thread stored.
        } finally {
          watch.stop();
          if (noRunTimer !== undefined) window.clearTimeout(noRunTimer);
          watching?.unsubscribe();
        }
      })()
        .catch(() => undefined)
        .finally(() => {
          active = false;
          joining.current = Promise.resolve();
          if (!mounted) return;
          /*
           * The join ended while the roster still says a turn is going: it was a replay, an empty
           * attach, or a stream that died. Try again with the bounded backoff. A join that ends
           * when the turn is really over falls through to the last read below.
           */
          attempt += 1;
          if (
            starting() &&
            !ownsTurnRef.current() &&
            attempt < JOIN_RETRY_DELAYS_MS.length
          ) {
            clearRetry();
            retryTimer = window.setTimeout(() => {
              retryTimer = undefined;
              follow(true);
            }, JOIN_RETRY_DELAYS_MS[attempt]);
            return;
          }
          attempt = 0;
          personSignalAt = 0;
          onEndRef.current?.();
        });
      joining.current = join;
    };

    const sync = () => {
      if (!mounted) return;
      const first = firstSync;
      firstSync = false;
      const listed = listedNow();
      const row = followRow(detailNow(), listed);
      if (row && !sawRow) {
        sawRow = true;
        lastPersonAt = row.lastMessageAt ?? "";
      }
      /*
       * A PERSON'S LINE MAY COME FROM EITHER THE PAGED ROSTER OR THE OPEN CONVERSATION'S DETAIL
       * READ. A conversation outside page 1 of the sidebar has no `listed` row, so checking only
       * `listed` missed messages sent from another device. `ownsTurnRef` still prevents this tab
       * from joining its own in-flight send, and `lastPersonAt` deduplicates repeated stamps.
       */
      if (
        row &&
        row.lastMessageAgentId === null &&
        row.lastMessageAt !== null &&
        row.lastMessageAt !== lastPersonAt
      ) {
        lastPersonAt = row.lastMessageAt;
        lastPersonPreview = row.lastMessage ?? listed?.lastMessage ?? "";
        // This tab's own message is already streaming here; it must not start a join to itself.
        if (!ownsTurnRef.current()) {
          personSignalAt = Date.now();
          clearRetry();
          lastAttempt = 0;
          attempt = 0;
          tryPerson();
          follow(true);
        }
        return;
      }
      const busy = row ? channelIsBusy([row], channelId) : false;
      if (!busy) {
        lastBusy = false;
        lastAttempt = 0;
        attempt = 0;
        if (
          personSignalAt > 0 &&
          Date.now() - personSignalAt > PERSON_SIGNAL_MS
        ) {
          personSignalAt = 0;
          clearRetry();
          clearPerson();
        }
        return;
      }
      const startingNow = !lastBusy;
      lastBusy = true;
      if (startingNow && !first) {
        lastAttempt = 0;
        attempt = 0;
        follow(true);
      }
    };

    /*
     * The open conversation's own read is the primary signal (#489); the roster's list stays as the
     * fallback. A subscription for every message read would wake this too often, so only these two
     * keys are heard.
     */
    const offCache = queryClient.getQueryCache().subscribe((event) => {
      const key = event.query.queryKey;
      if (
        key[0] === "channels" &&
        (key[1] === "list" || (key[1] === "detail" && key[2] === channelId))
      )
        sync();
    });
    const offRun = onRunStartedAway(channelId, () => {
      lastAttempt = 0;
      attempt = 0;
      personSignalAt = Date.now();
      follow(false);
    });
    const resume = () => {
      if (document.visibilityState !== "visible") return;
      void queryClient.invalidateQueries({ queryKey: channelKeys.list() });
      /*
       * THE OPEN CONVERSATION IS THE ONE THAT MATTERS HERE. On the phone the background can swallow
       * the busy event, and the roster is not the read that decides the join; refetching the detail
       * is what lets the next sync see a turn that started while the socket was away.
       */
      void queryClient.invalidateQueries({
        queryKey: channelKeys.detail(channelId),
      });
      if (personSignalAt > 0) tryPerson();
      // A healthy stream is not restarted by looking at the tab again; a dead one is joined.
      follow(false);
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    window.addEventListener("online", resume);
    const offLease = onStreamLeaseRegain(() => {
      // Another page gave the stream slot back as this one came forward (#699).
      lastAttempt = 0;
      attempt = 0;
      follow(false);
    });
    sync();

    return () => {
      mounted = false;
      clearRetry();
      clearPerson();
      offCache();
      offRun();
      offLease();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("online", resume);
      if (active) joining.current = Promise.resolve();
    };
  }, [after, channelId, copilotkit, joining, queryClient]);
}
