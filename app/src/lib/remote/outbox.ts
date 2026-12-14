/**
 * Phone-side outbox for messages written while the paired computer is asleep.
 *
 * Every entry is minted with a UUID v4 (`newId()`) so that when the app-level drainer forwards it
 * to the computer's server queue (`POST /api/channels/:channelId/queue`), retries after a dropped
 * response are idempotent and never create duplicate turns.
 *
 * Write failures are NEVER swallowed: `enqueueRemoteOutbox` rejects when IndexedDB is unavailable
 * or the transaction errors/aborts so the composer can restore the person's text and show an error.
 */
import { newId } from "@/lib/new-id";
import {
  idbRequest,
  idbTransactionDone,
  OUTBOX_STORE,
  openRemoteOfflineDb,
  type RemoteOfflineScope,
} from "./offline-cache";

export type RemoteOutboxStatus = "queued" | "sending" | "failed";

export type RemoteOutboxReplyTo = {
  id?: string;
  text: string;
  author?: string;
};

export type RemoteOutboxEntry = {
  id: string;
  computerId: string;
  userId: string;
  channelId: string;
  text: string;
  agentId?: string | null;
  commandIds?: string[];
  connectionKeys?: string[];
  replyTo?: RemoteOutboxReplyTo;
  createdAt: number;
  status: RemoteOutboxStatus;
  error?: string;
};

type OutboxListener = () => void;

const listeners = new Set<OutboxListener>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeRemoteOutbox(listener: OutboxListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function sortFifo(entries: RemoteOutboxEntry[]): RemoteOutboxEntry[] {
  return entries.sort((a, b) =>
    a.createdAt !== b.createdAt
      ? a.createdAt - b.createdAt
      : a.id.localeCompare(b.id),
  );
}

/**
 * Persists a message to the phone outbox while the computer is asleep.
 * Rejects if IndexedDB cannot be opened or the write transaction fails/aborts.
 */
export async function enqueueRemoteOutbox(input: {
  scope: RemoteOfflineScope;
  channelId: string;
  text: string;
  agentId?: string | null;
  commandIds?: readonly string[];
  connectionKeys?: readonly string[];
  replyTo?: RemoteOutboxReplyTo;
}): Promise<RemoteOutboxEntry> {
  const db = await openRemoteOfflineDb();
  if (!db) {
    throw new Error("Offline storage is unavailable on this browser.");
  }
  const entry: RemoteOutboxEntry = {
    id: newId(),
    computerId: input.scope.computerId,
    userId: input.scope.userId,
    channelId: input.channelId,
    text: input.text,
    ...(input.agentId ? { agentId: input.agentId } : {}),
    ...(input.commandIds && input.commandIds.length > 0
      ? { commandIds: [...input.commandIds] }
      : {}),
    ...(input.connectionKeys && input.connectionKeys.length > 0
      ? { connectionKeys: [...input.connectionKeys] }
      : {}),
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    createdAt: Date.now(),
    status: "queued",
  };
  const tx = db.transaction(OUTBOX_STORE, "readwrite");
  tx.objectStore(OUTBOX_STORE).put(entry);
  await idbTransactionDone(tx);
  notify();
  return entry;
}

export async function listRemoteOutbox(
  scope: RemoteOfflineScope,
  channelId: string,
): Promise<RemoteOutboxEntry[]> {
  try {
    const db = await openRemoteOfflineDb();
    if (!db) return [];
    const tx = db.transaction(OUTBOX_STORE, "readonly");
    const store = tx.objectStore(OUTBOX_STORE);
    const rows = (await idbRequest(
      store
        .index("by_scope_channel")
        .getAll([scope.computerId, scope.userId, channelId]),
    )) as RemoteOutboxEntry[];
    return sortFifo(rows);
  } catch {
    return [];
  }
}

export async function listAllRemoteOutbox(
  scope: RemoteOfflineScope,
): Promise<RemoteOutboxEntry[]> {
  try {
    const db = await openRemoteOfflineDb();
    if (!db) return [];
    const tx = db.transaction(OUTBOX_STORE, "readonly");
    const store = tx.objectStore(OUTBOX_STORE);
    const rows = (await idbRequest(
      store.index("by_scope").getAll([scope.computerId, scope.userId]),
    )) as RemoteOutboxEntry[];
    return sortFifo(rows);
  } catch {
    return [];
  }
}

export async function updateRemoteOutboxEntry(
  id: string,
  patch: Partial<Pick<RemoteOutboxEntry, "text" | "status" | "error">>,
): Promise<RemoteOutboxEntry | null> {
  const db = await openRemoteOfflineDb();
  if (!db) return null;
  const tx = db.transaction(OUTBOX_STORE, "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  const current = (await idbRequest(store.get(id))) as
    | RemoteOutboxEntry
    | undefined;
  if (!current) {
    await idbTransactionDone(tx);
    return null;
  }
  const updated: RemoteOutboxEntry = {
    ...current,
    ...patch,
  };
  if (patch.error === undefined && "error" in patch) {
    delete updated.error;
  }
  store.put(updated);
  await idbTransactionDone(tx);
  notify();
  return updated;
}

export async function removeRemoteOutboxEntry(id: string): Promise<void> {
  const db = await openRemoteOfflineDb();
  if (!db) return;
  const tx = db.transaction(OUTBOX_STORE, "readwrite");
  tx.objectStore(OUTBOX_STORE).delete(id);
  await idbTransactionDone(tx);
  notify();
}
