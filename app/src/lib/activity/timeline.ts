import type { Message } from "@ag-ui/core";
import { useEffect } from "react";
import { useTurnoChat } from "@/lib/turno-chat";

/**
 * The conversation's steps, kept for the Activity tab.
 *
 * This is a view of the same AG-UI messages the transcript draws, not a second event path: the
 * channel hands its agent's messages here on every change, exactly as it already does for the
 * computer's Activity pane (`lib/computers/activity.ts`). The component that draws the timeline
 * projects those messages through the same `toVisibleChatItems` and `stepDetails` the chat uses, so a
 * Slack call, a browser step and a subtask are one kind of event in both places.
 *
 * WHAT A TIME IS. AG-UI messages carry no timestamp, so the only honest hour is the one this page
 * watched a call start. It is kept per call id, in this browser, so reopening the conversation
 * shows the hours it saw before. A step from another device, or from before this browser first
 * watched the conversation, has no time and draws none rather than a guessed one.
 */
export type TimelineFeed = {
  messages: readonly Message[];
  times: ReadonlyMap<string, number>;
};

const TIMES_KEY = "openbot:activity-times:";
const LIMIT = 500;

const feeds = new Map<string, TimelineFeed>();
const listeners = new Set<() => void>();
const NONE: TimelineFeed = { messages: [], times: new Map() };
/**
 * The ids this page has already accounted for, per conversation.
 *
 * The agent hands back the SAME messages array and mutates it, so the feed's own `messages` cannot
 * say which ids were already there: by the time an id is read, it is in both. This is the previous
 * set, kept beside the feed for exactly that comparison.
 */
const seen = new Map<string, Set<string>>();
/**
 * The conversations with a turn running on this page now.
 *
 * A tool call can be drawn complete the first time (an interrupt that lands in the same tick), so
 * the renderer cannot tell "I watched this start" from "this came from history" by the call's state
 * alone. The channel says which it is: while its agent is running — and not while the join replays
 * the thread — a marker with no watched hour is a live event and may take the hour it is first
 * drawn. When the turn ends the flag goes, so history later scrolled into view invents nothing.
 */
const live = new Set<string>();
/**
 * The tool calls this page has already drawn, per conversation.
 *
 * A live turn re-renders every marker, including the ones from history. Without this, the first
 * render during a turn would stamp an old call with the current hour. A call is accounted for the
 * first time it is drawn, whether or not it gets an hour then.
 */
const drawnTools = new Map<string, Set<string>>();

function notify(): void {
  for (const listener of listeners) listener();
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function loadTimes(id: string): Map<string, number> {
  const raw = storage()?.getItem(TIMES_KEY + id);
  if (!raw) return new Map();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return new Map();
    const times = new Map<string, number>();
    for (const [callId, at] of Object.entries(parsed)) {
      if (typeof at === "number" && Number.isFinite(at)) times.set(callId, at);
    }
    return times;
  } catch {
    return new Map();
  }
}

function keepTimes(id: string, times: ReadonlyMap<string, number>): void {
  const trimmed = [...times].slice(-LIMIT);
  try {
    storage()?.setItem(
      TIMES_KEY + id,
      JSON.stringify(Object.fromEntries(trimmed)),
    );
  } catch {
    // The page still has the times it watched; only the next reload loses them.
  }
}

/** The latest messages this conversation's page has seen. Called by `ChannelChat`. */
export function recordTimeline(id: string, messages: readonly Message[]): void {
  const current = feeds.get(id);
  const before = seen.get(id);
  let times = current?.times ?? loadTimes(id);

  /*
   * A MESSAGE THAT ARRIVES WHILE THE PAGE WATCHES GETS THE HOUR IT ARRIVED. Another Bot's answer
   * comes back as an ordinary message, with no timestamp of its own, so this is the one honest
   * hour its marker can show — and only when it was appended after something this page already
   * knew. A page's first read is history, and older pages loaded above the conversation are
   * history too: neither gets a time invented for it.
   */
  if (before && before.size > 0) {
    const lastKnown = messages.reduce(
      (last, message, index) => (before.has(message.id) ? index : last),
      -1,
    );
    if (lastKnown >= 0) {
      let watched: Map<string, number> | null = null;
      for (let index = lastKnown + 1; index < messages.length; index += 1) {
        const message = messages[index];
        if (!message || before.has(message.id)) continue;
        watched ??= new Map(times);
        watched.set(message.id, Date.now());
      }
      if (watched) {
        times = watched;
        keepTimes(id, watched);
      }
    }
  }

  const known = before ?? new Set<string>();
  for (const message of messages) known.add(message.id);
  seen.set(id, known);

  if (current?.messages === messages && times === current?.times) return;
  feeds.set(id, { messages, times });
  notify();
}

/** A tool call this page watched start, which is the one time it can state as a fact. */
export function noteTimelineStart(
  id: string,
  toolCallId: string,
  at = Date.now(),
): void {
  const current = feeds.get(id) ?? { messages: [], times: loadTimes(id) };
  if (current.times.has(toolCallId)) return;
  const times = new Map(current.times).set(toolCallId, at);
  feeds.set(id, { messages: current.messages, times });
  keepTimes(id, times);
  notify();
}

export function timelineFor(id: string): TimelineFeed {
  return feeds.get(id) ?? NONE;
}

/** Whether a turn is running in this conversation on this page right now. */
export function timelineIsLive(id: string): boolean {
  return live.has(id);
}

/** Whether this page has already drawn the marker for this tool call. */
export function timelineToolWasDrawn(id: string, toolCallId: string): boolean {
  return drawnTools.get(id)?.has(toolCallId) ?? false;
}

/** Account for a tool call's marker the first time it is drawn; see `drawnTools`. */
export function markTimelineToolDrawn(id: string, toolCallId: string): void {
  const calls = drawnTools.get(id) ?? new Set<string>();
  calls.add(toolCallId);
  drawnTools.set(id, calls);
}

/** The channel saying its turn started or ended; see `live`. */
export function recordTurnLive(id: string, running: boolean): void {
  if (live.has(id) === running) return;
  if (running) live.add(id);
  else live.delete(id);
  notify();
}

export function subscribeToTimeline(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Feed the timeline from the conversation the channel already holds.
 *
 * The subscription says when a call started; the effect after every render hands over the messages
 * the transcript is drawing, including a frontend tool's answer the SDK splices in without an event.
 */
export function useConversationTimeline(
  id: string,
  messages: readonly Message[],
  /** A turn is running and this is not the join replaying the thread. */
  running = false,
): void {
  const { copilotkit } = useTurnoChat();
  useEffect(
    () =>
      copilotkit.subscribe({
        onToolExecutionStart: ({ toolCallId }) => {
          noteTimelineStart(id, toolCallId);
        },
      }).unsubscribe,
    [copilotkit, id],
  );
  useEffect(() => {
    recordTimeline(id, messages);
    recordTurnLive(id, running);
  });
}
