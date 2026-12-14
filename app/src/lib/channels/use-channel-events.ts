import { CAPABILITIES_QUERY } from "@openbot/shared/client-capabilities";
import type { FullAccessChatEvent } from "@openbot/shared/conversation-logic";
import {
  type Query,
  type QueryClient,
  useQueryClient,
} from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { askWhoIsSignedIn, signedInNow } from "@/lib/auth/session-check";
import { CAPABILITIES } from "@/lib/client";
import { applyFullAccessEvent } from "@/lib/conversation/full-access";
import { noticeChannelEvent } from "@/lib/notifications/reply-notice";
import { socketUrl as buildSocketUrl } from "@/lib/socket-url";
import { type ApplyBusyOptions, applyBusy, isBusy } from "./busy-turns";
import { hasOwnBusy, holdBareEnd, takeHeldEnd } from "./own-busy";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  type ChannelWork,
  channelKeys,
} from "./queries";

/**
 * Keep the roster live.
 *
 * The query remains the source of truth; socket events only patch its cache. Reconnects refetch the
 * list to recover events missed while disconnected.
 *
 * Two connections can drop and only one is this one. `onopen` covers this socket. The other is the
 * server's subscription to Postgres, which stays invisible here — so the server sends a resync when
 * it comes back, answered with the same refetch.
 */

/** The server saying it may have missed announcements, so the roster we hold may be wrong. */
export type ChannelResyncEvent = { resync: true };

/** What arrives on the socket. `resync` is the discriminant; an activity event never carries it. */
export type ChannelSocketMessage = ChannelActivityEvent | ChannelResyncEvent;

export function isResync(message: unknown): message is ChannelResyncEvent {
  return (
    typeof message === "object" &&
    message !== null &&
    (message as ChannelResyncEvent).resync === true
  );
}

/**
 * Whether a parsed socket payload has the shape of anything this roster handles.
 *
 * The `try` around `JSON.parse` is not enough: `JSON.parse("null")` succeeds with
 * `null`, and `JSON.parse("5")` succeeds with `5`, and both used to reach `isResync`
 * — `null.resync` throwing a `TypeError` inside `onmessage` for the first, and a
 * spurious roster-wide refetch for the second when the channel id came back
 * `undefined`. Binary frames arrive as `Blob` rather than text and never parse.
 */
export function isChannelSocketMessage(
  value: unknown,
): value is ChannelSocketMessage {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse one socket frame into something the roster can act on, or `null` to drop it.
 *
 * Pure and exported so the drop rules are provable without a socket: unparseable
 * text, non-object JSON (`null`, numbers, strings, arrays) and activity events with
 * no string channel id are all ignored rather than crashing or refetching the roster.
 */
export function parseChannelSocketMessage(
  data: unknown,
): ChannelSocketMessage | null {
  if (typeof data !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isChannelSocketMessage(parsed)) return null;
  if (isResync(parsed)) return parsed;
  if (typeof parsed.channelId !== "string") return null;
  return parsed;
}

export type ChannelActivityEvent = {
  channelId: string;
  lastMessage: string | null;
  lastMessageAt: string | null;
  lastMessageAgentId: string | null;
  /**
   * A Bot's reply, its first line as plain text, for the notice a reply raises while OpenBot is out
   * of sight. `lastMessage` runs every line into one. Only on a Bot's message, and absent from a
   * server older than this.
   */
  firstLine?: string;
  /**
   * What the channel is called now: a newly written summary, or a rename. Null when a cleared name
   * leaves it with no summary yet. Absent on an ordinary activity event.
   */
  summary?: string | null;
  /** A person's first words, newly written: the row's name until its summary. Absent otherwise. */
  opening?: string;
  /** The channel is gone from every member's roster. Absent on an ordinary activity event. */
  deleted?: true;
  /**
   * This member's pin, changed. Absent on an ordinary activity event.
   *
   * The server scopes a pin to the member who made it, so one arriving here is the reader's own,
   * made in another tab or on another replica.
   */
  pinned?: boolean;
  /**
   * A turn started or ended in this channel. Absent on an ordinary activity event.
   *
   * Carries no message: it patches only the row's `busy` flag, so the roster can show a working
   * indicator without disturbing the preview or the order.
   */
  busy?: boolean;
  /**
   * WHICH TURN that flag is about, when the server named it (#454). Optional: an older server, and
   * a runner that does not know an id, send the bare boolean. See `busy-turns.ts`.
   */
  turnId?: string;
  /**
   * The server had already said, without an id, that the run ended, and this tab held that word
   * while its own turn ran (`withOwnTurnHeld`). Set here, never sent by the server.
   */
  bareEnded?: true;
  /**
   * Everything the channel is waiting on now, replacing what the row held. Absent on an ordinary
   * activity event. Rides on every busy event, and alone on the one the server sends when a hop
   * settles without a turn starting or ending.
   */
  work?: ChannelWork[];
  /**
   * When the server read `work`, as fixed-width UTC that compares as a string. Two events can
   * arrive in the other order from the one they were read in, so a list older than the one already
   * held is ignored. See `newerWork`.
   */
  workAt?: string;
  /** #744 — the Full Access card's lifecycle, for the conversation it names. */
  fullAccess?: FullAccessChatEvent;
  /** #743 — Updated agent list and automatic name when agents are added/removed in a space. */
  agentIds?: string[];
  name?: string;
  /** Server-side channel queue changed (item enqueued, claimed, sent, edited, cancelled, or errored). */
  queueUpdated?: true;
  /** Error recorded on the paused server queue head, or null when cleared. */
  queueError?: string | null;
};

/**
 * One announcement applied to one row: the page cache and the open conversation both come through
 * here, so the two ways cannot disagree.
 *
 * `busyBare` is seeded from the row's read (`busy` is what the server derived from `work` when the
 * page loaded) and from then on only moves with an id-less announcement. The row's `busy` is
 * always the answer, never an input: that loop is what kept the line up after `id on → id off`.
 */
export function applyBusyToChannel(
  channel: AgentChannel,
  activity: ChannelActivityEvent,
  options?: ApplyBusyOptions,
): AgentChannel {
  /*
   * THREE SOURCES, NEVER EACH OTHER. `bare` starts false — the row's `busy` is derived from `work`
   * and seeding it here is what kept a routine "working" after it ended. The work list is the
   * server's stored answer, replaced only by a fresher one (see `newerWork`).
   */
  const state = applyBusy(
    { ids: channel.busyTurns ?? [], bare: channel.busyBare ?? false },
    activity,
    options,
  );
  const fresh = newerWork(channel, activity);
  const work = fresh ? activity.work : channel.work;
  const named =
    activity.turnId !== undefined || (channel.busyTurns ?? []).length > 0;
  return {
    ...channel,
    busy: isBusy(state, work ?? []),
    /*
     * The bare flag is stored only while a named turn is in the set: without ids the row's `busy`
     * IS the bare answer, and a second copy would be one more thing to drift.
     */
    ...(state.ids.length > 0 ? { busyBare: state.bare === true } : {}),
    ...(named ? { busyTurns: state.ids } : {}),
    ...(fresh && activity.work !== undefined ? { work: activity.work } : {}),
    ...(fresh && activity.workAt !== undefined
      ? { workAt: activity.workAt }
      : {}),
  };
}

/** Sets compare by value: the reducer appends and removes, so the order is the history. */
function sameIds(first: readonly string[], second: readonly string[]): boolean {
  return (
    first.length === second.length &&
    first.every((id, index) => id === second[index])
  );
}

/** The infinite query's cache, which holds pages rather than one array. */
type ChannelCache = { pages: ChannelPage[]; pageParams: unknown[] };

/**
 * Apply one event to the cached pages.
 *
 * Pure, and exported, because the patching rules are the whole of what a socket event does to the
 * screen and they should be provable without a socket. Returns the cache it was given when nothing
 * changed, so React re-renders nothing, and `"unknown"` when the event names a channel no page
 * holds — which the caller answers with a refetch rather than a patch.
 */
export function applyChannelEvent(
  data: ChannelCache,
  activity: ChannelActivityEvent,
  options?: ApplyBusyOptions,
): ChannelCache | "unknown" {
  const holdingPage = data.pages.findIndex((page) =>
    page.channels.some((channel) => channel.id === activity.channelId),
  );

  // Must run before the patch below, which spreads the event onto the existing row — reaching that
  // first would stamp `deleted: true` on the row instead of removing it. An unknown channel here is
  // already gone from this cache, so there is nothing to patch or invalidate for, unlike the
  // "unknown channel" case below for an ordinary event.
  if (activity.deleted) {
    if (holdingPage === -1) return data;
    const page = data.pages[holdingPage] as ChannelPage;
    const pages = data.pages.slice();
    pages[holdingPage] = {
      ...page,
      channels: page.channels.filter(
        (channel) => channel.id !== activity.channelId,
      ),
    };
    return { ...data, pages };
  }

  // An unknown channel id means the roster is stale; refetch rather than patch.
  if (holdingPage === -1) return "unknown";

  const page = data.pages[holdingPage] as ChannelPage;
  const index = page.channels.findIndex(
    (channel) => channel.id === activity.channelId,
  );
  const previous = page.channels[index];
  if (!previous) return data;

  /* One field, and no re-sort: naming a conversation is not something anybody said in it. */
  if (activity.summary !== undefined) {
    if (previous.summary === activity.summary) return data;
    const channels = page.channels.slice();
    channels[index] = { ...previous, summary: activity.summary };
    const pages = data.pages.slice();
    pages[holdingPage] = { ...page, channels };
    return { ...data, pages };
  }

  /* #743 — Space agent roster updated in another tab or by another member. */
  if (activity.agentIds !== undefined) {
    const channels = page.channels.slice();
    channels[index] = {
      ...previous,
      agentIds: activity.agentIds,
      ...(activity.name !== undefined ? { name: activity.name } : {}),
    };
    const pages = data.pages.slice();
    pages[holdingPage] = { ...page, channels };
    return { ...data, pages };
  }

  /*
   * An opening patches the one field too, for the same reason. It can come from a person's message
   * the server found stale as the last message, so the spread below would carry nulls onto the row.
   */
  if (activity.opening !== undefined) {
    if (previous.opening === activity.opening) return data;
    const channels = page.channels.slice();
    channels[index] = { ...previous, opening: activity.opening };
    const pages = data.pages.slice();
    pages[holdingPage] = { ...page, channels };
    return { ...data, pages };
  }

  /*
   * A pin patches the one field it is about.
   *
   * The spread below would carry this event's null message onto the row and wipe the preview the
   * roster renders. No re-sort either: a pin is not activity, and pinned rows are lifted at render
   * time by `pinnedFirst`, not by the order they sit in here.
   */
  if (activity.pinned !== undefined) {
    if (previous.pinned === activity.pinned) return data;
    const channels = page.channels.slice();
    channels[index] = { ...previous, pinned: activity.pinned };
    const pages = data.pages.slice();
    pages[holdingPage] = { ...page, channels };
    return { ...data, pages };
  }

  /*
   * A busy signal patches the one field it is about, and never re-sorts.
   *
   * The spread below would carry this event's null message onto the row and wipe the preview. Busy
   * is also not activity — a channel does not jump to the top of the roster because a turn started
   * in it — so the order is left exactly as it was.
   */
  if (activity.busy !== undefined || activity.work !== undefined) {
    const rows = applyBusyToChannel(previous, activity, options);
    if (
      (previous.busy ?? false) === (rows.busy ?? false) &&
      sameWork(previous.work, rows.work) &&
      sameIds(previous.busyTurns ?? [], rows.busyTurns ?? []) &&
      (previous.busyBare ?? false) === (rows.busyBare ?? false) &&
      (previous.workAt ?? "") === (rows.workAt ?? "")
    )
      return data;
    const channels = page.channels.slice();
    channels[index] = {
      ...previous,
      busy: rows.busy,
      ...(rows.busyBare === undefined ? {} : { busyBare: rows.busyBare }),
      ...(rows.busyTurns === undefined ? {} : { busyTurns: rows.busyTurns }),
      ...(rows.work === undefined ? {} : { work: rows.work }),
      ...(rows.workAt === undefined ? {} : { workAt: rows.workAt }),
    };
    const pages = data.pages.slice();
    pages[holdingPage] = { ...page, channels };
    return { ...data, pages };
  }

  // Preserve object identity for unchanged rows so memoized rows do not re-render.
  const next = page.channels.slice();
  next[index] = { ...previous, ...activity };
  next.sort(byRecency);

  // An event that changes nothing visible, a duplicate, or a report the server ignored as stale,
  // returns the original object, so React re-renders nothing at all.
  if (next.every((channel, at) => channel === page.channels[at])) return data;

  const pages = data.pages.slice();
  pages[holdingPage] = { ...page, channels: next };
  return { ...data, pages };
}

/**
 * The same list, entry for entry. Compared rather than replaced so an event that changes nothing
 * leaves the cache alone and the transcript does not re-render to draw the same rows.
 */
function sameWork(
  left: readonly ChannelWork[] | undefined,
  right: readonly ChannelWork[] | undefined,
): boolean {
  const a = left ?? [];
  const b = right ?? [];
  return (
    a.length === b.length &&
    a.every(
      (entry, at) =>
        entry.key === b[at]?.key &&
        entry.since === b[at]?.since &&
        entry.botName === b[at]?.botName,
    )
  );
}

/**
 * Whether this event's work list should replace the one held.
 *
 * Only when it carries one, and was not read before the one already held. A list from a fetch has
 * no stamp and gives way to any event; an event without a stamp, from an older server, always
 * wins, as every event did before stamps.
 */
function newerWork(
  held: { workAt?: string },
  activity: ChannelActivityEvent,
): boolean {
  if (activity.work === undefined) return false;
  if (!held.workAt || !activity.workAt) return true;
  return activity.workAt >= held.workAt;
}

/**
 * Apply one event's work list to the open conversation's own read.
 *
 * The conversation screen reads the channel by id rather than from the roster: the roster is paged,
 * and the conversation somebody has open need not be on a page they have loaded. So the list is
 * patched there too, and only there when the event carries one.
 */
export function applyChannelWork(
  channel: AgentChannel | undefined,
  activity: ChannelActivityEvent,
): AgentChannel | undefined {
  if (!channel || !newerWork(channel, activity)) return channel;
  if (sameWork(channel.work, activity.work)) return channel;
  return {
    ...channel,
    work: activity.work,
    ...(activity.workAt ? { workAt: activity.workAt } : {}),
  };
}

const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 30_000;

/**
 * How long to wait before reconnecting, after `attempt` tries in a row (0 for the first): a random
 * moment between now and a ceiling that doubles with each try, from half a second to thirty
 * ("full jitter", AWS Builders' Library, "Timeouts, retries and backoff with jitter").
 *
 * AT RANDOM, NOT AFTER A FIXED TIME. A deploy closes every person's socket in the same moment, and a
 * fixed wait brought every one of them back in the same moment too. Drawn at random, they come back
 * spread over the wait.
 *
 * Ported from CopilotKit/OpenBot, #2668 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
 */
export function reconnectDelayMs(
  attempt: number,
  random: number = Math.random(),
): number {
  const ceiling = Math.min(FIRST_RETRY_MS * 2 ** attempt, MAX_RETRY_MS);
  return Math.round(ceiling * random);
}

/**
 * The longest a socket that came back waits, at random, before it reads the lists again: a
 * reconnect after a deploy, or the server's word that it may have missed something (`resync`), which
 * every open tab hears at once.
 */
export const RECOVERY_READ_SPREAD_MS = 2_000;

/** A random moment within {@link RECOVERY_READ_SPREAD_MS}. */
export function recoveryReadDelayMs(random: number = Math.random()): number {
  return Math.round(RECOVERY_READ_SPREAD_MS * random);
}

/**
 * The socket names the newer messages this app understands in its query, as every request does in
 * its OpenBot-Capabilities header (`lib/client.ts`): a browser can't set a header on a WebSocket.
 *
 * Ported from CopilotKit/OpenBot, #2287 (MIT).
 */
function socketUrl() {
  const query = new URLSearchParams({ [CAPABILITIES_QUERY]: CAPABILITIES });
  return `${buildSocketUrl("/api/channels/events")}?${query}`;
}

/**
 * An event as this tab takes it: the server's bare "not working" is dropped while this tab is
 * between two runs of its own turn, and the rest of the event (what the conversation waits on) is
 * still taken. Null when nothing is left.
 *
 * The server says a run's end to every client (#584), so a row in another tab or on a phone stops
 * saying Working when the browser that sent is gone. A turn this tab runs can be several runs (a
 * chart, an approval, a step the browser takes between two), and its own row must keep working
 * until the tab says its turn ended (`setChannelBusy`). Other tabs have no own turn here, so they
 * take the server's word and clear the named turn the sender's tab announced.
 *
 * The end is held, not lost: it is taken with the turn's own end (`bareEnded`). Otherwise the bare
 * start that came before it was never answered, and a turn the provider refused left the
 * conversation "Working…" until a reload.
 */
export function withOwnTurnHeld<
  T extends {
    channelId: string;
    busy?: boolean;
    turnId?: string;
    work?: unknown;
  },
>(activity: T): T | null {
  const { channelId } = activity;
  if (activity.busy === undefined) return activity;
  if (activity.turnId !== undefined) {
    if (activity.busy || hasOwnBusy(channelId) || !takeHeldEnd(channelId))
      return activity;
    return { ...activity, bareEnded: true };
  }
  if (activity.busy || !hasOwnBusy(channelId)) {
    holdBareEnd(channelId, false);
    return activity;
  }
  holdBareEnd(channelId, true);
  if (activity.work === undefined) return null;
  const { busy: _ended, ...rest } = activity;
  return rest as T;
}

/** Reads waiting on a read under way, to read once more when it lands. */
const readAgainAfter = new WeakSet<Query>();

/**
 * Read a query once more when the read under way lands, since that read may have begun before the
 * change being answered.
 *
 * The read under way is let finish rather than cancelled: cancelling and starting again under a
 * stream of events starves it. However many changes arrive while it runs, it is read once more, once.
 *
 * Ported from CopilotKit/OpenBot, #1741 (MIT).
 */
export function readAgainWhenLanded(
  queryClient: QueryClient,
  query: Query,
): void {
  if (readAgainAfter.has(query)) return;
  readAgainAfter.add(query);
  const cache = queryClient.getQueryCache();
  const stop = cache.subscribe((event) => {
    if (event.query !== query || query.state.fetchStatus === "fetching") return;
    stop();
    readAgainAfter.delete(query);
    void queryClient.invalidateQueries(
      { queryKey: query.queryKey, exact: true },
      { cancelRefetch: false },
    );
  });
}

/**
 * Patch the paged roster cache with an activity event, or invalidate when the channel is not on any
 * loaded page. If a patch lands while a roster fetch is already in flight, schedule one follow-up
 * refetch once the in-flight read lands so an older snapshot does not overwrite a newer name (#1741).
 */
export function applyToRoster(
  queryClient: QueryClient,
  shown: ChannelActivityEvent | null,
): void {
  if (!shown) return;
  let listed = true;
  queryClient.setQueryData(
    channelKeys.list(),
    (data: ChannelCache | undefined) => {
      if (!data) return data;
      const patched = applyChannelEvent(data, shown, {
        clearNamedOnBareEnd: true,
      });
      if (patched !== "unknown") return patched;
      listed = false;
      return data;
    },
  );
  if (listed) {
    const list = queryClient
      .getQueryCache()
      .find({ queryKey: channelKeys.list(), exact: true });
    if (list?.state.fetchStatus === "fetching")
      readAgainWhenLanded(queryClient, list);
    return;
  }
  // An unknown channel id means the roster is stale; refetch rather than patch.
  void queryClient.invalidateQueries({
    queryKey: channelKeys.list(),
  });
}

export function useChannelEvents() {
  const queryClient = useQueryClient();
  const router = useRouter();

  useEffect(() => {
    let socket: WebSocket | undefined;
    let retryTimer: number | undefined;
    let readTimer: number | undefined;
    /** Reconnects tried in a row since the socket was last open. */
    let attempts = 0;
    /** Whether this socket has been open before, so an opening is a reconnect. */
    let wasOpen = false;
    let stopped = false;
    /** When this socket last asked who is signed in, after being refused before it opened. */
    let askedAt: number | undefined;
    /** Waiting for somebody to be signed in again, after OpenBot said nobody is. */
    let stopWaiting: (() => void) | undefined;

    /** Read the lists again, as nothing patched while it was not heard can be trusted. */
    const readAgain = () => {
      readTimer = undefined;
      void queryClient.invalidateQueries({ queryKey: channelKeys.list() });
      void queryClient.invalidateQueries({ queryKey: channelKeys.details() });
    };
    /**
     * The same read, after a random moment: what every open tab does at once after a deploy or a
     * resync is spread out rather than sent together. One wait at a time.
     */
    const readAgainSoon = () => {
      if (readTimer !== undefined) return;
      readTimer = window.setTimeout(readAgain, recoveryReadDelayMs());
    };

    const retryLater = () => {
      if (stopped) return;
      retryTimer = window.setTimeout(connect, reconnectDelayMs(attempts));
      attempts += 1;
    };

    /*
     * Nobody signed in: not reconnected. The app runs its gate again (`SignedOutWatch`), which takes
     * the tab to signing in, and this screen goes with it.
     */
    const waitForSignIn = () => {
      if (stopped || stopWaiting) return;
      const stop = queryClient.getQueryCache().subscribe(() => {
        if (!signedInNow(queryClient)) return;
        stop();
        stopWaiting = undefined;
        attempts = 0;
        connect();
      });
      stopWaiting = stop;
    };

    /**
     * A socket refused before it opened. A browser never shows the page why, so OpenBot is asked who
     * is signed in: on the first refusal since the socket was last open, and then no more often than
     * {@link MAX_RETRY_MS}. Nobody: wait for a sign-in; anything else: as before.
     */
    const refusedBeforeOpening = () => {
      const now = Date.now();
      if (askedAt !== undefined && now - askedAt < MAX_RETRY_MS) {
        retryLater();
        return;
      }
      askedAt = now;
      askWhoIsSignedIn(queryClient).then((answer) => {
        if (stopped) return;
        if (answer === "signed-out") waitForSignIn();
        else retryLater();
      }, retryLater);
    };

    const connect = () => {
      if (stopped) return;
      let opened = false;
      socket = new WebSocket(socketUrl());

      socket.onopen = () => {
        opened = true;
        askedAt = undefined;
        attempts = 0;
        /*
         * RECOVER WHAT THE DISCONNECT SWALLOWED, INCLUDING THE TURN SET (#454). A `busy:false` that
         * arrived while the socket was down is lost, and so is every id it would have cleared: the
         * refetch below replaces the row with the server's read, which carries `busy` (derived from
         * the queue's work) and none of `busyTurns`/`busyBare` — both are client-only — so no id
         * survives a reconnection. The resync message the server sends for its own dropped
         * subscription goes through the same invalidation below.
         *
         * The first opening reads at once, as the page loads; a reconnect waits a random moment,
         * because a deploy brings every tab back.
         */
        if (wasOpen) readAgainSoon();
        else readAgain();
        wasOpen = true;
      };

      socket.onmessage = (message) => {
        const parsed = parseChannelSocketMessage(message.data);
        if (!parsed) return;

        // Refetch rather than patch: there is no delta to apply. Checked before anything reads
        // `channelId`, because this message has none.
        if (isResync(parsed)) {
          readAgainSoon();
          return;
        }

        const activity = parsed;
        /*
         * A run's end the server says while this tab is between two runs of its own turn is not
         * taken for its row; other tabs take it and clear the named turn the sender announced.
         */
        const shown = withOwnTurnHeld(activity);
        // A group conversation's shared transcript moves with the same events; refetch it if open.
        void queryClient.invalidateQueries({
          queryKey: ["groups", activity.channelId],
        });

        /*
         * The list is paged, so the cache holds pages rather than one array.
         *
         * The channel is patched inside whichever page holds it and that page is re-sorted. Sorting
         * across pages is deliberately not attempted: a channel that has just become the most recent
         * belongs at the top of page one, and moving a row between pages would fight the cursors the
         * next fetch uses. The page it is on stays correct, and the next refetch puts it in order.
         */
        applyToRoster(queryClient, shown);

        // #744: the agent asked for Full Access, or the request moved on. The card reads this.
        if (activity.fullAccess)
          applyFullAccessEvent(queryClient, activity.fullAccess);

        if (
          (activity.queueUpdated || activity.queueError !== undefined) &&
          typeof window !== "undefined"
        ) {
          window.dispatchEvent(
            new CustomEvent("turno:channel-queue-updated", {
              detail: {
                channelId: activity.channelId,
                queueError: activity.queueError,
              },
            }),
          );
        }

        // A Bot's reply, while OpenBot is out of sight: the notice, when the person allowed them.
        noticeChannelEvent(activity, queryClient, (channelId) => {
          void router.navigate({
            to: "/channel/$channelId",
            params: { channelId },
          });
        });

        /*
         * THE BUSY SIGNAL REACHES THE OPEN CONVERSATION TOO (#489/#454). The roster row already
         * carries it, but the screen reads the channel by id, not the paged roster. A turn started
         * on another device is exactly the case the conversation's own read cannot know about.
         *
         * The last line rides here as well: the follow hook reads this detail when the roster
         * event was lost, and the open conversation has no row in the paged list to borrow it from.
         */
        if (
          shown &&
          (shown.work !== undefined ||
            shown.busy !== undefined ||
            shown.agentIds !== undefined ||
            shown.lastMessageAt !== null)
        ) {
          queryClient.setQueryData(
            channelKeys.detail(activity.channelId),
            (channel: AgentChannel | undefined) => {
              if (!channel) return channel;
              let next = channel;
              if (shown.work !== undefined)
                next = applyChannelWork(next, shown) ?? next;
              if (shown.busy !== undefined)
                next = applyBusyToChannel(next, shown, {
                  clearNamedOnBareEnd: true,
                });
              if (shown.agentIds !== undefined) {
                next = {
                  ...next,
                  agentIds: shown.agentIds,
                  ...(shown.name !== undefined ? { name: shown.name } : {}),
                };
              }
              /*
               * Events can arrive out of order across replicas. A line older than the one already
               * held is not news, the same rule `newerWork` applies to the work list.
               */
              if (
                shown.lastMessageAt !== null &&
                (next.lastMessageAt === null ||
                  shown.lastMessageAt >= next.lastMessageAt)
              ) {
                next = {
                  ...next,
                  lastMessage: shown.lastMessage,
                  lastMessageAt: shown.lastMessageAt,
                  lastMessageAgentId: shown.lastMessageAgentId,
                };
              }
              return next;
            },
          );
        }

        /*
         * A tab looking at the channel somebody just deleted in another tab.
         *
         * The tab that issued the delete moves itself once the request returns. Every other tab only
         * ever hears about it here, and dropping the row without moving leaves that tab on a route
         * whose channel no longer resolves: an error, or an empty conversation, depending on which
         * query answers first.
         *
         * Read off the router at event time rather than through `useParams`, so the effect does not
         * have to be torn down and reconnected on every navigation just to keep this value fresh.
         */
        if (activity.deleted) {
          const { pathname } = router.state.location;
          if (
            pathname === `/channel/${activity.channelId}` ||
            pathname === `/group/${activity.channelId}`
          ) {
            void router.navigate({ to: "/" });
          }
        }
      };

      // WebSocket needs explicit reconnect handling.
      socket.onclose = () => {
        if (stopped) return;
        // Refused before it opened: a session that ended, or a server hiccup (asked above).
        if (!opened) refusedBeforeOpening();
        else retryLater();
      };
    };

    /*
     * SCHEDULED, NOT IMMEDIATE. React's development StrictMode mounts, unmounts and mounts again; a
     * socket opened synchronously on the discarded mount was closed while still CONNECTING, and
     * WebKit logs that as "WebSocket is closed before the connection is established" on every dev
     * screen (#377, D21). One task later the discarded mount is gone and no socket is opened for it.
     * The reconnect path below keeps the same timer.
     */
    retryTimer = window.setTimeout(connect, 0);

    return () => {
      stopped = true;
      stopWaiting?.();
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      if (readTimer !== undefined) window.clearTimeout(readTimer);
      // Cleared first: the close below must not schedule a reconnect for a screen that is gone.
      if (socket) socket.onclose = null;
      socket?.close();
    };
  }, [queryClient, router]);
}

/**
 * Most recent first, where starting a conversation counts as activity.
 *
 * Deliberately the same rule the roster query uses, `coalesce(last_message_at, created_at) desc` in
 * channels/routes.ts. If these two disagree the list reorders itself the moment an event arrives,
 * which looks like rows jumping for no reason.
 */
function byRecency(left: ChannelSummary, right: ChannelSummary) {
  const at = (channel: ChannelSummary) =>
    channel.lastMessageAt ?? channel.createdAt;
  return at(right).localeCompare(at(left));
}
