/**
 * Offline cache for phone remote mode (`turno-remote-offline`).
 *
 * Keeps the last 20 conversations, up to 50 text-only messages per conversation, and a 20 MB total
 * byte budget so a person opening Turno on their phone while the computer is asleep can still read
 * recent history. Attachment binary payloads are never stored here; only minimal identity metadata
 * (never tokens or secrets) is stored for cold offline boot.
 */
import type { Message } from "@ag-ui/client";
import type { AgentChannel, ChannelSummary } from "@/lib/channels/queries";

const REMOTE_OFFLINE_DB_NAME = "turno-remote-offline";
const REMOTE_OFFLINE_DB_VERSION = 2;

const CHANNELS_STORE = "channels";
const TRANSCRIPTS_STORE = "transcripts";
const PROFILES_STORE = "profiles";
export const OUTBOX_STORE = "outbox";

const MAX_CACHED_CONVERSATIONS = 20;
const MAX_CACHED_MESSAGES_PER_CONVERSATION = 50;
const MAX_OFFLINE_CACHE_BYTES = 20 * 1024 * 1024;

export type RemoteOfflineScope = {
  computerId: string;
  userId: string;
};

/**
 * Minimal user identity saved when the phone was last connected to a computer, used strictly to
 * render the read-only offline shell when the phone opens cold while the computer is asleep.
 * Never stores tokens, cookies, or secrets.
 */
export type CachedOfflineProfile = {
  computerId: string;
  userId: string;
  name: string | null;
  email: string;
  role: "admin" | "user";
  savedAt: number;
};

type CachedChannelRecord = {
  scopeKey: string;
  computerId: string;
  userId: string;
  channelId: string;
  channel: ChannelSummary;
  updatedAt: number;
  sizeBytes: number;
};

type CachedTranscriptRecord = {
  scopeKey: string;
  computerId: string;
  userId: string;
  channelId: string;
  threadId: string;
  messages: Message[];
  savedAt: number;
  sizeBytes: number;
};

let dbPromise: Promise<IDBDatabase | null> | null = null;
let openedDb: IDBDatabase | null = null;
let openedIndexedDb: IDBFactory | null = null;

function scopeKeyOf(scope: RemoteOfflineScope, id: string): string {
  return `${scope.computerId}::${scope.userId}::${id}`;
}

function estimateBytes(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return 0;
  }
}

function stripMessageAttachments(message: Message): Message {
  const raw = message as Message & { content?: unknown };
  if (typeof raw.content === "string" || raw.content === undefined) {
    return message;
  }
  if (!Array.isArray(raw.content)) {
    return message;
  }
  const stripped = raw.content.map((part) => {
    if (!part || typeof part !== "object") return part;
    const record = part as Record<string, unknown>;
    if (record.type === "text") return part;
    const filename =
      typeof record.filename === "string"
        ? record.filename
        : typeof record.name === "string"
          ? record.name
          : "Attachment";
    return {
      type: "text",
      text: `[${filename}]`,
    };
  });
  return {
    ...message,
    content: stripped,
  } as Message;
}

export function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

/**
 * Resolves when the IndexedDB transaction commits and REJECTS if it errors or aborts.
 * Outbox writes depend on this rejection so a failed write never silently drops a message.
 */
export function idbTransactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () =>
      reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export function openRemoteOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  if (openedIndexedDb !== indexedDB) {
    openedDb = null;
    dbPromise = null;
    openedIndexedDb = indexedDB;
  }
  if (openedDb) {
    return Promise.resolve(openedDb);
  }
  if (dbPromise) {
    return dbPromise;
  }
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(
        REMOTE_OFFLINE_DB_NAME,
        REMOTE_OFFLINE_DB_VERSION,
      );
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(CHANNELS_STORE)) {
          const store = db.createObjectStore(CHANNELS_STORE, {
            keyPath: "scopeKey",
          });
          store.createIndex("by_scope", ["computerId", "userId"]);
        }
        if (!db.objectStoreNames.contains(TRANSCRIPTS_STORE)) {
          const store = db.createObjectStore(TRANSCRIPTS_STORE, {
            keyPath: "scopeKey",
          });
          store.createIndex("by_scope", ["computerId", "userId"]);
        }
        if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
          const store = db.createObjectStore(OUTBOX_STORE, {
            keyPath: "id",
          });
          store.createIndex("by_scope_channel", [
            "computerId",
            "userId",
            "channelId",
          ]);
          store.createIndex("by_scope", ["computerId", "userId"]);
        }
        if (!db.objectStoreNames.contains(PROFILES_STORE)) {
          db.createObjectStore(PROFILES_STORE, {
            keyPath: "computerId",
          });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        openedDb = db;
        db.onclose = () => {
          if (openedDb === db) openedDb = null;
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      request.onblocked = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

async function enforceCacheLimits(
  db: IDBDatabase,
  scope: RemoteOfflineScope,
): Promise<void> {
  const tx = db.transaction([CHANNELS_STORE, TRANSCRIPTS_STORE], "readwrite");
  const channelsStore = tx.objectStore(CHANNELS_STORE);
  const transcriptsStore = tx.objectStore(TRANSCRIPTS_STORE);

  const [allChannels, allTranscripts] = await Promise.all([
    idbRequest(
      channelsStore.index("by_scope").getAll([scope.computerId, scope.userId]),
    ) as Promise<CachedChannelRecord[]>,
    idbRequest(
      transcriptsStore
        .index("by_scope")
        .getAll([scope.computerId, scope.userId]),
    ) as Promise<CachedTranscriptRecord[]>,
  ]);

  // Keep only the 20 most recently updated conversations.
  allChannels.sort((a, b) => b.updatedAt - a.updatedAt);
  const keptChannelIds = new Set(
    allChannels.slice(0, MAX_CACHED_CONVERSATIONS).map((row) => row.channelId),
  );
  for (const dropped of allChannels.slice(MAX_CACHED_CONVERSATIONS)) {
    channelsStore.delete(dropped.scopeKey);
  }

  // Drop transcripts whose conversation is no longer in the top 20, or beyond 20 transcripts.
  allTranscripts.sort((a, b) => b.savedAt - a.savedAt);
  const survivingTranscripts: CachedTranscriptRecord[] = [];
  for (const row of allTranscripts) {
    const keepByChannel =
      keptChannelIds.size === 0 || keptChannelIds.has(row.channelId);
    if (
      keepByChannel &&
      survivingTranscripts.length < MAX_CACHED_CONVERSATIONS
    ) {
      survivingTranscripts.push(row);
    } else {
      transcriptsStore.delete(row.scopeKey);
    }
  }

  // Enforce the 20 MB total byte cap by evicting oldest transcripts first.
  const channelBytes = allChannels
    .slice(0, MAX_CACHED_CONVERSATIONS)
    .reduce((sum, row) => sum + (row.sizeBytes || 0), 0);
  let totalBytes =
    channelBytes +
    survivingTranscripts.reduce((sum, row) => sum + (row.sizeBytes || 0), 0);

  while (
    totalBytes > MAX_OFFLINE_CACHE_BYTES &&
    survivingTranscripts.length > 0
  ) {
    const oldest = survivingTranscripts.pop();
    if (!oldest) break;
    transcriptsStore.delete(oldest.scopeKey);
    totalBytes -= oldest.sizeBytes || 0;
  }

  await idbTransactionDone(tx);
}

export async function saveRemoteChannelList(
  scope: RemoteOfflineScope,
  channels: readonly ChannelSummary[],
): Promise<void> {
  try {
    const db = await openRemoteOfflineDb();
    if (!db) return;
    const capped = channels.slice(0, MAX_CACHED_CONVERSATIONS);
    const tx = db.transaction(CHANNELS_STORE, "readwrite");
    const store = tx.objectStore(CHANNELS_STORE);
    const existing = (await idbRequest(
      store.index("by_scope").getAll([scope.computerId, scope.userId]),
    )) as CachedChannelRecord[];
    const nextIds = new Set(capped.map((channel) => channel.id));
    for (const row of existing) {
      if (!nextIds.has(row.channelId)) {
        store.delete(row.scopeKey);
      }
    }
    const now = Date.now();
    for (let i = 0; i < capped.length; i += 1) {
      const channel = capped[i];
      const timestamp = channel.lastMessageAt
        ? Date.parse(channel.lastMessageAt)
        : Date.parse(channel.createdAt);
      const record: CachedChannelRecord = {
        scopeKey: scopeKeyOf(scope, channel.id),
        computerId: scope.computerId,
        userId: scope.userId,
        channelId: channel.id,
        channel,
        updatedAt: Number.isFinite(timestamp) ? timestamp : now - i,
        sizeBytes: estimateBytes(channel),
      };
      store.put(record);
    }
    await idbTransactionDone(tx);
    await enforceCacheLimits(db, scope);
  } catch {
    // Best-effort offline cache; never break online reads.
  }
}

export async function readRemoteChannelList(
  scope: RemoteOfflineScope,
): Promise<ChannelSummary[]> {
  try {
    const db = await openRemoteOfflineDb();
    if (!db) return [];
    const tx = db.transaction(CHANNELS_STORE, "readonly");
    const store = tx.objectStore(CHANNELS_STORE);
    const rows = (await idbRequest(
      store.index("by_scope").getAll([scope.computerId, scope.userId]),
    )) as CachedChannelRecord[];
    rows.sort((a, b) => b.updatedAt - a.updatedAt);
    return rows.slice(0, MAX_CACHED_CONVERSATIONS).map((row) => row.channel);
  } catch {
    return [];
  }
}

export async function readRemoteChannel(
  scope: RemoteOfflineScope,
  channelId: string,
): Promise<AgentChannel | null> {
  try {
    const db = await openRemoteOfflineDb();
    if (!db) return null;
    const tx = db.transaction(CHANNELS_STORE, "readonly");
    const store = tx.objectStore(CHANNELS_STORE);
    const row = (await idbRequest(store.get(scopeKeyOf(scope, channelId)))) as
      | CachedChannelRecord
      | undefined;
    return row?.channel ?? null;
  } catch {
    return null;
  }
}

export async function saveRemoteTranscript(
  scope: RemoteOfflineScope,
  channelId: string,
  threadId: string,
  messages: readonly Message[],
): Promise<void> {
  try {
    const db = await openRemoteOfflineDb();
    if (!db) return;
    const tail = messages
      .slice(-MAX_CACHED_MESSAGES_PER_CONVERSATION)
      .map(stripMessageAttachments);
    const record: CachedTranscriptRecord = {
      scopeKey: scopeKeyOf(scope, channelId),
      computerId: scope.computerId,
      userId: scope.userId,
      channelId,
      threadId,
      messages: tail,
      savedAt: Date.now(),
      sizeBytes: estimateBytes(tail),
    };
    const tx = db.transaction(TRANSCRIPTS_STORE, "readwrite");
    tx.objectStore(TRANSCRIPTS_STORE).put(record);
    await idbTransactionDone(tx);
    await enforceCacheLimits(db, scope);
  } catch {
    // Best-effort offline cache.
  }
}

export async function readRemoteTranscript(
  scope: RemoteOfflineScope,
  channelId: string,
): Promise<{ threadId: string; messages: Message[]; savedAt: number } | null> {
  try {
    const db = await openRemoteOfflineDb();
    if (!db) return null;
    const tx = db.transaction(TRANSCRIPTS_STORE, "readonly");
    const row = (await idbRequest(
      tx.objectStore(TRANSCRIPTS_STORE).get(scopeKeyOf(scope, channelId)),
    )) as CachedTranscriptRecord | undefined;
    if (!row) return null;
    return {
      threadId: row.threadId,
      messages: row.messages,
      savedAt: row.savedAt,
    };
  } catch {
    return null;
  }
}

export async function saveRemoteOfflineProfile(
  profile: Omit<CachedOfflineProfile, "savedAt">,
): Promise<void> {
  try {
    const db = await openRemoteOfflineDb();
    if (!db) return;
    const record: CachedOfflineProfile = {
      ...profile,
      savedAt: Date.now(),
    };
    const tx = db.transaction(PROFILES_STORE, "readwrite");
    tx.objectStore(PROFILES_STORE).put(record);
    await idbTransactionDone(tx);
  } catch {
    // Best-effort offline profile save.
  }
}

export async function readRemoteOfflineProfile(
  computerId: string,
): Promise<CachedOfflineProfile | null> {
  try {
    const db = await openRemoteOfflineDb();
    if (!db) return null;
    const tx = db.transaction(PROFILES_STORE, "readonly");
    const row = (await idbRequest(
      tx.objectStore(PROFILES_STORE).get(computerId),
    )) as CachedOfflineProfile | undefined;
    return row ?? null;
  } catch {
    return null;
  }
}

/**
 * Wipes all cached channels, transcripts, offline profiles, and pending outbox items.
 * Called ONLY on sign-out, account switch, device revocation (`revoked`), and "Forget this
 * computer" — never on normal reconnect actions like "Try again", "Cancel", or `replaced`.
 */
export async function clearRemoteOfflineData(): Promise<void> {
  try {
    const db = await openRemoteOfflineDb();
    if (!db) return;
    const stores = [
      CHANNELS_STORE,
      TRANSCRIPTS_STORE,
      OUTBOX_STORE,
      PROFILES_STORE,
    ].filter((name) => db.objectStoreNames.contains(name));
    if (stores.length === 0) return;
    const tx = db.transaction(stores, "readwrite");
    for (const name of stores) {
      tx.objectStore(name).clear();
    }
    await idbTransactionDone(tx);
  } catch {
    // Ignore storage errors during cleanup.
  }
}
