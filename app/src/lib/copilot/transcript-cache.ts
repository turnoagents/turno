import type { Message } from "@ag-ui/core";
import { isInternalMessageId } from "@openbot/shared/handoff-markers";

/**
 * The last few messages of each conversation, kept in the browser (#610 r2).
 *
 * THE FIRST PAINT SHOULD NOT WAIT FOR THE SERVER. Opening a conversation used to show a skeleton
 * until the runtime agent and then the history answered; the same last lines were already on this
 * screen a moment ago. Twenty is what the person needs to recognize where they were — the newest
 * page the server sends is fifty, and the rest pages in from the top.
 *
 * NOT A SECOND SOURCE OF TRUTH. It is painted at once and replaced by the server's answer as soon
 * as it lands; a message deleted on the server disappears with that replacement, and `clear()` on
 * sign-out is what keeps one person's lines off the next person's screen.
 *
 * INDEXEDDB, NOT LOCALSTORAGE. A conversation carries parts and tool results, and localStorage is
 * synchronous, small and string-only; the paint is a few milliseconds later and does not block.
 *
 * IT HAS A CEILING (#610 r3). The browser is not an archive: fifty conversations and about five
 * megabytes, oldest out first. Without it every conversation ever opened stayed for ever, and the
 * paint it buys on the next opening was paid with a store that only grew.
 */
const DB_NAME = "openbot-transcripts";
const STORE = "threads";
const VERSION = 2;

/** How many messages a conversation keeps. The same tail the opening draws. */
export const CACHED_MESSAGES = 20;
/** How many conversations the cache holds, newest first. */
export const CACHE_MAX_THREADS = 50;
/** How many bytes the cache holds, across every conversation. */
export const CACHE_MAX_BYTES = 5 * 1024 * 1024;

export type CachedTranscript = {
  messages: Message[];
  messageTimes: Record<string, string>;
};

/**
 * THE SAME TAIL, IN MEMORY, FOR THE SWITCHES THIS SESSION (#610 r2).
 *
 * IndexedDB is the durable copy, and opening it is not free — in the built app it can take longer
 * than the runtime agent, which would put the paint after the wait it exists to remove. A
 * conversation opened earlier in this window is already here, so going back to it paints on the
 * first frame; the database stays for the next launch.
 */
const session = new Map<
  string,
  {
    userId: string;
    transcript: CachedTranscript;
    savedAt: number;
    bytes: number;
  }
>();

type CachedRow = CachedTranscript & {
  threadId: string;
  userId: string;
  savedAt: number;
  bytes: number;
};

/** What one kept conversation weighs, as the browser will store it. */
export function cachedBytes(transcript: CachedTranscript): number {
  try {
    return new TextEncoder().encode(
      JSON.stringify({
        messages: transcript.messages,
        messageTimes: transcript.messageTimes,
      }),
    ).length;
  } catch {
    return 0;
  }
}

/**
 * Which conversations go, oldest first, until the cache fits (#610 r3).
 *
 * Pure, so the ceiling can be tested without a browser. `bytes` travels on every row because the
 * only honest measure of "five megabytes" is the serialized size, not the number of messages: one
 * conversation carrying tool results is worth dozens of short ones.
 */
export function cachedRowsToEvict(
  rows: readonly { threadId: string; savedAt: number; bytes: number }[],
  limits: { maxThreads?: number; maxBytes?: number } = {},
): string[] {
  const maxThreads = limits.maxThreads ?? CACHE_MAX_THREADS;
  const maxBytes = limits.maxBytes ?? CACHE_MAX_BYTES;
  const oldestFirst = [...rows].sort(
    (left, right) =>
      left.savedAt - right.savedAt ||
      left.threadId.localeCompare(right.threadId),
  );
  let count = oldestFirst.length;
  let total = oldestFirst.reduce((sum, row) => sum + row.bytes, 0);
  const evicted: string[] = [];
  while (
    (count > maxThreads || total > maxBytes) &&
    evicted.length < oldestFirst.length
  ) {
    const row = oldestFirst[evicted.length];
    if (!row) break;
    evicted.push(row.threadId);
    count -= 1;
    total -= row.bytes;
  }
  return evicted;
}

/** The session copy obeys the same ceiling as the stored one. */
function evictSession(): void {
  const rows = [...session].map(([threadId, row]) => ({
    threadId,
    savedAt: row.savedAt,
    bytes: row.bytes,
  }));
  for (const threadId of cachedRowsToEvict(rows)) session.delete(threadId);
}

/**
 * What may be kept, out of what the server sent.
 *
 * THE RULES OF THE TRANSCRIPT APPLY HERE TOO (#622): a turn written for a model is marked with an
 * `internal:` id and is not something the person ever saw, so it is not written to a cache that
 * draws without a model in front of it. The clock map is cut to the same ids, so a row that was
 * dropped does not leave a time behind.
 */
export function transcriptForCache(
  messages: readonly Message[],
  messageTimes: Readonly<Record<string, string>> = {},
): CachedTranscript {
  const kept = messages
    .filter((message) => !isInternalMessageId(message.id))
    .slice(-CACHED_MESSAGES);
  const ids = new Set(kept.map((message) => message.id));
  return {
    messages: kept,
    messageTimes: Object.fromEntries(
      Object.entries(messageTimes).filter(([id]) => ids.has(id)),
    ),
  };
}

function database(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      const store = db.objectStoreNames.contains(STORE)
        ? request.transaction?.objectStore(STORE)
        : db.createObjectStore(STORE, { keyPath: "threadId" });
      if (store && !store.indexNames.contains("savedAt"))
        store.createIndex("savedAt", "savedAt");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

function finished<T>(request: IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
}

/** Resolves when a write has committed (or failed): the screen never waits on it anyway. */
function completed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
    transaction.onabort = () => resolve();
  });
}

async function rowsFor(db: IDBDatabase): Promise<CachedRow[]> {
  try {
    const transaction = db.transaction(STORE, "readonly");
    const rows = await finished<CachedRow[]>(
      transaction.objectStore(STORE).getAll(),
    );
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/**
 * The last lines kept for this conversation, or null.
 *
 * A record written by another account is dropped rather than shown: the id is the one from
 * `/api/me`, and an empty one (the query still on its way) accepts, because sign-out clearing is
 * what makes the browser's copy belong to one person.
 */
export function peekCachedTranscript(
  threadId: string,
  userId: string,
): CachedTranscript | null {
  const inMemory = session.get(threadId);
  if (!inMemory) return null;
  if (inMemory.userId && userId && inMemory.userId !== userId) return null;
  return inMemory.transcript;
}

/**
 * The same, from this session's copy or else from IndexedDB. `peekCachedTranscript` is the
 * synchronous half, for the first paint of a conversation opened again in this session (CEO,
 * 05/12): reading only here, after the paint, drew the loading placeholder for two frames.
 */
export async function readCachedTranscript(
  threadId: string,
  userId: string,
): Promise<CachedTranscript | null> {
  const inMemory = session.get(threadId);
  if (inMemory) {
    if (inMemory.userId && userId && inMemory.userId !== userId) return null;
    return inMemory.transcript;
  }
  const db = await database();
  if (!db) return null;
  try {
    const transaction = db.transaction(STORE, "readonly");
    const row = await finished<CachedRow>(
      transaction.objectStore(STORE).get(threadId),
    );
    if (!row) return null;
    if (row.userId && userId && row.userId !== userId) {
      await forgetCachedTranscript(threadId);
      return null;
    }
    return { messages: row.messages, messageTimes: row.messageTimes };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/**
 * Keep the tail of a conversation for the next opening. Never throws into the screen.
 *
 * Written first, then the ceiling is applied: the conversation the person just opened is the one
 * that must survive, and it is the newest, so it is the last one `cachedRowsToEvict` would name.
 */
export async function saveCachedTranscript(
  threadId: string,
  userId: string,
  messages: readonly Message[],
  messageTimes: Readonly<Record<string, string>> = {},
): Promise<void> {
  const transcript = transcriptForCache(messages, messageTimes);
  if (transcript.messages.length === 0) return;
  const savedAt = Date.now();
  const bytes = cachedBytes(transcript);
  session.set(threadId, { userId, transcript, savedAt, bytes });
  evictSession();

  const db = await database();
  if (!db) return;
  try {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).put({
      threadId,
      userId,
      savedAt,
      bytes,
      ...transcript,
    } satisfies CachedRow);
    await completed(transaction);

    const rows = await rowsFor(db);
    const evicted = cachedRowsToEvict(rows);
    if (evicted.length === 0) return;
    const cleanup = db.transaction(STORE, "readwrite");
    for (const id of evicted) cleanup.objectStore(STORE).delete(id);
    await completed(cleanup);
  } catch {
    // A cache that cannot be written is a slower next opening, never a failed one.
  } finally {
    db.close();
  }
}

/** Drop one conversation, for a thread the server says is gone. */
export async function forgetCachedTranscript(threadId: string): Promise<void> {
  session.delete(threadId);
  const db = await database();
  if (!db) return;
  try {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).delete(threadId);
    await completed(transaction);
  } catch {
    // Nothing to forget.
  } finally {
    db.close();
  }
}

/** Forget every conversation. Called on sign-out, before the next person can sign in. */
export async function clearTranscriptCache(): Promise<void> {
  session.clear();
  const db = await database();
  if (!db) return;
  try {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).clear();
    await completed(transaction);
  } catch {
    // A browser that refuses the delete leaves the sign-out itself untouched.
  } finally {
    db.close();
  }
}

/**
 * Fill this session's copy from IndexedDB once, when the app loads (CEO, 05/12).
 *
 * The first conversation opened after a launch had only the asynchronous read, which lands after
 * the first paint: the loading placeholder showed for two frames before the kept tail. Read here,
 * every kept conversation paints on its first frame. A row already in the session is newer and
 * stays; the account check is still made on every peek.
 */
export async function warmTranscriptCache(): Promise<void> {
  const db = await database();
  if (!db) return;
  try {
    for (const row of await rowsFor(db)) {
      if (session.has(row.threadId)) continue;
      session.set(row.threadId, {
        userId: row.userId,
        transcript: { messages: row.messages, messageTimes: row.messageTimes },
        savedAt: row.savedAt,
        bytes: row.bytes,
      });
    }
    evictSession();
  } catch {
    // Without the warm copy the first opening falls back to the asynchronous read.
  } finally {
    db.close();
  }
}

if (typeof window !== "undefined") void warmTranscriptCache();
