import { useEffect, useState } from "react";
import type { AbstractAgent } from "@/lib/turno-chat";

/**
 * A cap on the streams one origin keeps open, shared by every page of the app.
 *
 * WHY. A browser gives one origin about six HTTP/1.1 connections. Each conversation carrying a
 * turn keeps a `/connect` stream open, and a person with several turns going — or several windows
 * of the app — filled the pool. The next conversation's `GET /api/channels/<id>` then queued for
 * seconds behind them, and the composer waited with it. Measured in #699: three steady streams,
 * ten requests queued for 4.4–4.9 s each, a switch taking 10 s; with no other page streaming, the
 * same switch took 0.5–1.5 s.
 *
 * The streams are not interchangeable: a page watching a turn should keep it, and one the person
 * is not using can read the conversation with GET and join again when it comes forward. So the
 * pages elect the two worth keeping — active first, then recently used — and the rest let go.
 *
 * WITHOUT BroadcastChannel (an old WebView, a test environment) nothing here changes: every page
 * keeps its stream, as before.
 */

/** How many streams the pages of one origin may keep open together. */
export const MAX_HELD_STREAMS = 2;
/** How often a page says it is still alive. */
export const LEASE_BEAT_MS = 1_000;
/** How long a page may go unheard before its lease is taken as gone. Kept under five seconds. */
export const LEASE_TTL_MS = 3_000;
/** How recently a page was used decides between pages that are equally visible. */
const CHANNEL_NAME = "openbot:follow-stream-leases";

/** How much a page is in front of the person: focused beats visible beats hidden. */
export type StreamStanding = "active" | "visible" | "hidden";

/** One page's claim on a stream, as every page sees it. */
export type LeaseEntry = {
  /** The stream's id: unique per claim, so one page can hold more than one. */
  id: string;
  standing: StreamStanding;
  /** When this claim began, for a stable order between equal entries. */
  since: number;
  /** The last time the page was used, for the tie between equally visible pages. */
  activeAt: number;
  /** The last time the page was heard from. */
  beat: number;
};

const STANDING_RANK: Record<StreamStanding, number> = {
  active: 0,
  visible: 1,
  hidden: 2,
};

/**
 * The entries still alive, most worth keeping first.
 *
 * Active before visible before hidden; between two of the same standing, the page used most
 * recently wins, because that is the one the person just touched. `since` and then `id` only make
 * the order stable, so two pages elect the same winners from the same entries.
 */
export function rankLeases(
  entries: Iterable<LeaseEntry>,
  now: number,
  ttl = LEASE_TTL_MS,
): LeaseEntry[] {
  return [...entries]
    .filter((entry) => now - entry.beat <= ttl)
    .sort(
      (left, right) =>
        STANDING_RANK[left.standing] - STANDING_RANK[right.standing] ||
        right.activeAt - left.activeAt ||
        left.since - right.since ||
        left.id.localeCompare(right.id),
    );
}

/** The entries that may keep their stream: the first {@link MAX_HELD_STREAMS} alive. */
export function leaseWinners(
  entries: Iterable<LeaseEntry>,
  now: number,
  ttl = LEASE_TTL_MS,
  max = MAX_HELD_STREAMS,
): Set<string> {
  return new Set(
    rankLeases(entries, now, ttl)
      .slice(0, max)
      .map((entry) => entry.id),
  );
}

/** The leases a page keeps while it is open; pure, so election and expiry are testable. */
export class LeaseBoard {
  private readonly entries = new Map<string, LeaseEntry>();

  constructor(private readonly max = MAX_HELD_STREAMS) {}

  /** Record or refresh one lease. A beat only refreshes `beat`; rank fields come from the page. */
  hear(next: LeaseEntry): void {
    const previous = this.entries.get(next.id);
    this.entries.set(
      next.id,
      previous
        ? {
            ...next,
            since: previous.since,
            activeAt: Math.max(previous.activeAt, next.activeAt),
          }
        : next,
    );
  }

  forget(id: string): void {
    this.entries.delete(id);
  }

  /** Drop pages that have gone unheard for longer than the TTL. Returns whether any went. */
  prune(now: number, ttl = LEASE_TTL_MS): boolean {
    let dropped = false;
    for (const [id, entry] of this.entries) {
      if (now - entry.beat > ttl) {
        this.entries.delete(id);
        dropped = true;
      }
    }
    return dropped;
  }

  winners(now: number, ttl = LEASE_TTL_MS): Set<string> {
    return leaseWinners(this.entries.values(), now, ttl, this.max);
  }

  holds(id: string, now: number, ttl = LEASE_TTL_MS): boolean {
    return this.winners(now, ttl).has(id);
  }

  entriesNow(): LeaseEntry[] {
    return [...this.entries.values()];
  }
}

/* ------------------------------------------------------------------------------------------------
 * The page's side of the election.
 * ---------------------------------------------------------------------------------------------- */

type LeaseMessage = {
  kind: "claim" | "beat" | "bye";
  page: string;
  entry?: LeaseEntry;
};

export type StreamLease = {
  /** Whether the page may start or keep the stream. A denied lease never opens one. */
  granted: boolean;
  /** Resolves when another page needs the slot; the holder must stop its stream. */
  revoked: Promise<void>;
  /** Stop holding. Safe to call more than once. */
  release(): void;
  /** Called once if the lease is revoked while held. */
  onRevoke(listener: () => void): void;
};

const grantedForever = (): StreamLease => ({
  granted: true,
  revoked: new Promise<void>(() => {}),
  release() {},
  onRevoke() {},
});

/** A page id that is unique for the lifetime of this document, and never reused across reloads. */
function newPageId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}

type Held = {
  entry: LeaseEntry;
  release: () => void;
  revoke: () => void;
  onRevoke: (listener: () => void) => void;
};

let channel: BroadcastChannel | null | undefined;
let pageId = "";
const board = new LeaseBoard();
const held = new Map<string, Held>();
let beats: ReturnType<typeof setInterval> | undefined;
let sequence = 0;
const regain = new Set<() => void>();

function now(): number {
  return Date.now();
}

function standingNow(): StreamStanding {
  if (typeof document === "undefined") return "active";
  if (document.visibilityState !== "visible") return "hidden";
  return document.hasFocus() ? "active" : "visible";
}

function openChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  pageId = newPageId();
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
  } catch {
    channel = null;
    return channel;
  }
  channel.addEventListener("message", (event: MessageEvent<LeaseMessage>) => {
    const message = event.data;
    if (!message || message.page === pageId) return;
    if (message.kind === "bye") {
      if (message.entry) board.forget(message.entry.id);
      elect();
      return;
    }
    if (!message.entry) return;
    board.hear(message.entry);
    if (message.kind === "claim") say("beat", message.entry);
    elect();
  });
  document.addEventListener("visibilitychange", cameForward);
  window.addEventListener("focus", cameForward);
  window.addEventListener("pointerdown", touched, { passive: true });
  window.addEventListener("keydown", touched, { passive: true });
  window.addEventListener("pagehide", goodbye);
  return channel;
}

/** A page used again: its rank goes up, without asking it to join anything. */
function touched(): void {
  bump();
}

/** A page coming into view may now deserve a stream it had to give up. */
function cameForward(): void {
  bump();
  if (document.visibilityState !== "visible" || held.size > 0) return;
  for (const listener of regain) listener();
}

function bump(): void {
  const at = now();
  for (const item of held.values()) {
    item.entry = {
      ...item.entry,
      standing: standingNow(),
      activeAt: at,
      beat: at,
    };
    board.hear(item.entry);
    say("beat", item.entry);
  }
  elect();
}

function say(kind: LeaseMessage["kind"], entry?: LeaseEntry): void {
  try {
    channel?.postMessage({ kind, page: pageId, entry } satisfies LeaseMessage);
  } catch {
    // A closed channel is a page on its way out; its lease expires on its own.
  }
}

function elect(): void {
  const at = now();
  board.prune(at);
  const winners = board.winners(at);
  for (const [id, item] of held) {
    if (winners.has(id)) continue;
    held.delete(id);
    item.revoke();
  }
}

function startBeats(): void {
  if (beats !== undefined) return;
  beats = setInterval(() => {
    const at = now();
    for (const item of held.values()) {
      item.entry = { ...item.entry, beat: at };
      board.hear(item.entry);
      say("beat", item.entry);
    }
    board.prune(at);
    elect();
    if (held.size === 0 && beats !== undefined) {
      clearInterval(beats);
      beats = undefined;
    }
  }, LEASE_BEAT_MS);
}

function stopBeatsIfIdle(): void {
  if (held.size === 0 && beats !== undefined) {
    clearInterval(beats);
    beats = undefined;
  }
}

export function isStreamLeaseBeatRunning(): boolean {
  return beats !== undefined;
}

function goodbye(): void {
  for (const item of held.values()) {
    say("bye", item.entry);
    board.forget(item.entry.id);
  }
}

/**
 * Claim one stream slot for this page. Denied when two better pages already hold theirs; the
 * caller then reads the conversation with GET and leaves the socket free.
 */
export function claimStreamLease(): StreamLease {
  if (openChannel() === null) return grantedForever();
  const id = `${pageId}:${++sequence}`;
  const at = now();
  const entry: LeaseEntry = {
    id,
    standing: standingNow(),
    since: at,
    activeAt: at,
    beat: at,
  };
  board.hear(entry);
  let revoked = false;
  let revoke = () => {};
  const revokedPromise = new Promise<void>((resolve) => {
    revoke = () => {
      if (revoked) return;
      revoked = true;
      resolve();
    };
  });
  const release = () => {
    if (!held.delete(id)) return;
    board.forget(id);
    say("bye", entry);
    elect();
    stopBeatsIfIdle();
  };
  const lease: StreamLease = {
    granted: board.holds(id, at),
    revoked: revokedPromise,
    release,
    onRevoke(listener) {
      void revokedPromise.then(listener);
    },
  };
  if (!lease.granted) {
    revoke();
    return lease;
  }
  held.set(id, {
    entry,
    release,
    revoke,
    onRevoke: (listener) => void revokedPromise.then(listener),
  });
  say("claim", entry);
  startBeats();
  elect();
  // Hearing a better page right after the claim takes the slot back.
  lease.granted = held.has(id);
  if (!lease.granted) return lease;
  return lease;
}

/**
 * Run a stream under the shared cap. A denied lease runs nothing: the conversation still opens
 * from its stored history, and the next focus may claim a slot and join.
 */
export async function streamUnderLease<T>(
  agent: Pick<AbstractAgent, "detachActiveRun">,
  stream: () => Promise<T>,
): Promise<T | undefined> {
  const lease = claimStreamLease();
  if (!lease.granted) {
    lease.release();
    return undefined;
  }
  let stopped = false;
  lease.onRevoke(() => {
    if (stopped) return;
    stopped = true;
    void agent.detachActiveRun().catch(() => undefined);
  });
  try {
    return await stream();
  } finally {
    stopped = true;
    lease.release();
  }
}

/** Called when a page that had no stream comes forward and may claim one. */
export function onStreamLeaseRegain(listener: () => void): () => void {
  regain.add(listener);
  return () => regain.delete(listener);
}

/**
 * Register a stream that is this page's own turn, so the cap can let go of it when another page
 * needs the slot.
 *
 * A PERSON'S SEND IS NOT REFUSED BY THE CAP. The run starts here and goes on on the server either
 * way; what the lease decides is whether this page keeps the socket that carries it. A page that
 * has lost its place starts the run and lets go of its copy at once (`detachActiveRun`), leaving
 * the turn to the server and the thread to replay when the conversation is opened again. The
 * `letGoHere` half, which keeps the SDK from taking the run's unanswered steps twice, is the
 * caller's, because only it holds the runtime.
 */
export async function trackStreamUnderLease<T>(
  agent: Pick<AbstractAgent, "detachActiveRun">,
  stream: () => Promise<T>,
): Promise<T> {
  const lease = claimStreamLease();
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    void agent.detachActiveRun().catch(() => undefined);
  };
  lease.onRevoke(stop);
  try {
    return await stream();
  } finally {
    stopped = true;
    lease.release();
  }
}

/** A counter that changes when the page comes forward; put it in a join effect's dependencies. */
export function useStreamLeaseRegain(): number {
  const [epoch, setEpoch] = useState(0);
  useEffect(
    () => onStreamLeaseRegain(() => setEpoch((value) => value + 1)),
    [],
  );
  return epoch;
}
