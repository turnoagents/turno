import type { Segment } from "prompt-area/helpers";

/**
 * What somebody was typing in a conversation, kept while they look at another one (usability audit, 05/12).
 *
 * The composer is mounted per conversation, so leaving a channel used to drop the half-written
 * message on the floor. The words (and chips) are kept per channel in memory and in localStorage,
 * so they also survive the app being closed. Attachments are not kept: they are uploads in flight,
 * and a stale one coming back would be worse than an empty strip.
 */
const PREFIX = "turno.composer-draft.";
/** Bound the in-memory LRU cache so long sessions across many channels never leak memory; localStorage still persists drafts. */
export const MAX_MEMORY_DRAFTS = 100;
const memory = new Map<string, Segment[]>();

function touchMemory(channelId: string, segments: Segment[]): void {
  memory.delete(channelId);
  memory.set(channelId, segments);
  while (memory.size > MAX_MEMORY_DRAFTS) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }
}

/** Current number of drafts held in the in-memory cache. */
export function memoryDraftCount(): number {
  return memory.size;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function hasContent(segments: Segment[]): boolean {
  return segments.some((segment) =>
    segment.type === "text" ? segment.text.trim() !== "" : true,
  );
}

export function loadDraft(channelId: string | undefined): Segment[] | null {
  if (!channelId) return null;
  const kept = memory.get(channelId);
  if (kept) {
    touchMemory(channelId, kept);
    return kept;
  }
  const raw = storage()?.getItem(PREFIX + channelId);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const segments = parsed as Segment[];
    if (!hasContent(segments)) return null;
    touchMemory(channelId, segments);
    return segments;
  } catch {
    return null;
  }
}

export function saveDraft(
  channelId: string | undefined,
  segments: Segment[],
): void {
  if (!channelId) return;
  const store = storage();
  if (!hasContent(segments)) {
    memory.delete(channelId);
    store?.removeItem(PREFIX + channelId);
    return;
  }
  touchMemory(channelId, segments);
  try {
    store?.setItem(PREFIX + channelId, JSON.stringify(segments));
  } catch {
    // Storage full or blocked: the in-memory copy still covers switching conversations.
  }
}

/** Every kept draft gone, in memory and in storage. For tests, which share one module and storage. */
export function clearDrafts(): void {
  memory.clear();
  const store = storage();
  if (!store) return;
  for (let index = store.length - 1; index >= 0; index--) {
    const key = store.key(index);
    if (key?.startsWith(PREFIX)) store.removeItem(key);
  }
}
