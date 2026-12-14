import type { OfficeContentSnapshot } from "@/lib/office/view";

const STORAGE_PREFIX = "turno:office-offline-v1:";

/** Per-document storage cap (2 MB) to protect localStorage quota. */
const MAX_OFFLINE_ENTRY_BYTES = 2 * 1024 * 1024;

export interface OfflineOfficeEntry {
  docId: string;
  snapshot: OfficeContentSnapshot;
  baseVersion: number;
  title: string;
  summary: string;
  pendingCount: number;
  savedAt: number;
}

export interface OfflineQueueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): OfflineQueueStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function keyForDoc(docId: string): string {
  return `${STORAGE_PREFIX}${docId}`;
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function loadOfflineSnapshot(
  docId: string,
  storage: OfflineQueueStorage | null = defaultStorage(),
): OfflineOfficeEntry | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(keyForDoc(docId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineOfficeEntry>;
    if (
      !parsed ||
      parsed.docId !== docId ||
      typeof parsed.baseVersion !== "number" ||
      !parsed.snapshot ||
      typeof parsed.title !== "string"
    ) {
      return null;
    }
    return {
      docId: parsed.docId,
      snapshot: parsed.snapshot,
      baseVersion: parsed.baseVersion,
      title: parsed.title,
      summary: typeof parsed.summary === "string" ? parsed.summary : "",
      pendingCount:
        typeof parsed.pendingCount === "number" && parsed.pendingCount > 0
          ? parsed.pendingCount
          : 1,
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveOfflineSnapshot(
  input: Omit<OfflineOfficeEntry, "pendingCount" | "savedAt">,
  storage: OfflineQueueStorage | null = defaultStorage(),
): {
  saved: boolean;
  entry?: OfflineOfficeEntry;
  reason?: "too_large" | "storage_error";
} {
  if (!storage) {
    return { saved: false, reason: "storage_error" };
  }
  const existing = loadOfflineSnapshot(input.docId, storage);
  const entry: OfflineOfficeEntry = {
    docId: input.docId,
    snapshot: input.snapshot,
    // Keep the earliest unsent baseVersion so server version conflicts are never masked.
    baseVersion: existing ? existing.baseVersion : input.baseVersion,
    title: input.title,
    summary: input.summary,
    pendingCount: existing ? existing.pendingCount + 1 : 1,
    savedAt: Date.now(),
  };

  let serialized: string;
  try {
    serialized = JSON.stringify(entry);
  } catch {
    return { saved: false, reason: "storage_error" };
  }

  if (utf8ByteLength(serialized) > MAX_OFFLINE_ENTRY_BYTES) {
    return { saved: false, reason: "too_large" };
  }

  try {
    storage.setItem(keyForDoc(input.docId), serialized);
    return { saved: true, entry };
  } catch {
    return { saved: false, reason: "storage_error" };
  }
}

function clearOfflineSnapshot(
  docId: string,
  storage: OfflineQueueStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(keyForDoc(docId));
  } catch {
    // ignore storage errors on cleanup
  }
}

function isVersionConflictError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: number; code?: string };
  return (
    e.status === 409 ||
    e.code === "VERSION_CONFLICT" ||
    e.code === "AGENT_CONFLICT"
  );
}

/**
 * Attempts to flush a queued local snapshot back to the server.
 *
 * If the server version has advanced past `entry.baseVersion` (or the server responds
 * with 409 VERSION_CONFLICT), the local copy is preserved intact and `{ status: "conflict" }`
 * is returned so the editor can surface the conflict state without erasing anything.
 */
export async function flushOfflineSnapshot(options: {
  docId: string;
  serverVersion: number;
  save: (entry: OfflineOfficeEntry) => Promise<unknown>;
  storage?: OfflineQueueStorage | null;
}): Promise<{
  status: "empty" | "flushed" | "conflict" | "error";
  entry?: OfflineOfficeEntry;
}> {
  const storage =
    options.storage === undefined ? defaultStorage() : options.storage;
  const entry = loadOfflineSnapshot(options.docId, storage);
  if (!entry) {
    return { status: "empty" };
  }

  if (entry.baseVersion < options.serverVersion) {
    return { status: "conflict", entry };
  }

  try {
    await options.save(entry);
    clearOfflineSnapshot(options.docId, storage);
    return { status: "flushed", entry };
  } catch (err) {
    if (isVersionConflictError(err)) {
      return { status: "conflict", entry };
    }
    return { status: "error", entry };
  }
}

export interface PendingOfficeSave {
  snapshot: OfficeContentSnapshot;
  summary: string;
  title: string;
}

export interface OfficeSaveController {
  syncServerVersion(version: number): void;
  getConfirmedVersion(): number;
  getPending(): (PendingOfficeSave & { baseVersion: number }) | null;
  schedule(edit: PendingOfficeSave, options?: { offline?: boolean }): void;
  flushNow(): Promise<void>;
  dispose(): void;
}

/**
 * Serializes editor snapshot saves so continuous typing never races against its own
 * in-flight save with a stale `baseVersion` (false 409).
 *
 * Rules:
 * - Only one save runs at a time.
 * - `baseVersion` is read from `confirmedVersion` at SEND time, not at edit time.
 * - `confirmedVersion` advances from each successful save response (and server refetches).
 * - Edits arriving while a save is in flight coalesce into the latest snapshot and flush
 *   immediately after the in-flight save completes with the updated `confirmedVersion`.
 * - Offline or failed saves persist to the offline queue keeping the earliest unsent `baseVersion`.
 */
export function createOfficeSaveController(options: {
  docId: string;
  initialVersion: number;
  debounceMs?: number;
  storage?: OfflineQueueStorage | null;
  save: (
    payload: PendingOfficeSave & { baseVersion: number },
  ) => Promise<{ currentVersion?: number } | undefined>;
  onOfflineCount?: (count: number) => void;
  onOfflineStorageFailed?: (
    reason: "too_large" | "storage_error" | null,
  ) => void;
  onConflict?: (err: unknown) => void;
}): OfficeSaveController {
  const debounceMs = options.debounceMs ?? 700;
  const storage =
    options.storage === undefined ? defaultStorage() : options.storage;
  let confirmedVersion = options.initialVersion;
  let inFlight = false;
  let editGen = 0;
  let activeEdit: (PendingOfficeSave & { gen: number }) | null = null;
  let queuedEdit: (PendingOfficeSave & { gen: number }) | null = null;
  let offlineEdit: (PendingOfficeSave & { gen: number }) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let drainPromise: Promise<void> | null = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const persistOffline = (
    edit: PendingOfficeSave & { gen: number },
    baseVersion: number,
  ) => {
    offlineEdit = edit;
    const saved = saveOfflineSnapshot(
      {
        docId: options.docId,
        snapshot: edit.snapshot,
        baseVersion,
        title: edit.title,
        summary: edit.summary,
      },
      storage,
    );
    if (saved.saved) {
      options.onOfflineStorageFailed?.(null);
      options.onOfflineCount?.(saved.entry?.pendingCount ?? 1);
    } else {
      // Storage refused the entry (e.g. > 2 MB): keep the edit in memory, do not
      // report a false pending count, and notify the UI to warn the user.
      options.onOfflineStorageFailed?.(saved.reason ?? "storage_error");
    }
    return saved;
  };

  const drain = (): Promise<void> => {
    if (inFlight) {
      return drainPromise ?? Promise.resolve();
    }
    if (disposed || !queuedEdit) {
      return Promise.resolve();
    }
    inFlight = true;
    const run = (async () => {
      try {
        while (!disposed && queuedEdit) {
          const current = queuedEdit;
          queuedEdit = null;
          activeEdit = current;
          const baseVersion = confirmedVersion;
          try {
            const saved = await options.save({
              snapshot: current.snapshot,
              summary: current.summary,
              title: current.title,
              baseVersion,
            });
            activeEdit = null;
            if (
              saved &&
              typeof saved.currentVersion === "number" &&
              saved.currentVersion > confirmedVersion
            ) {
              confirmedVersion = saved.currentVersion;
            }
            const hasNewerOffline =
              offlineEdit !== null && offlineEdit.gen > current.gen;
            if (!queuedEdit && !hasNewerOffline) {
              offlineEdit = null;
              clearOfflineSnapshot(options.docId, storage);
              options.onOfflineStorageFailed?.(null);
              options.onOfflineCount?.(0);
            }
          } catch (err) {
            // Pick the newest edit across in-flight, queued online, and offline edits
            // so a failed older save never overwrites a newer offline edit.
            const nextQueued = queuedEdit as
              | (PendingOfficeSave & { gen: number })
              | null;
            const nextOffline = offlineEdit as
              | (PendingOfficeSave & { gen: number })
              | null;
            let latest = current;
            if (nextQueued && nextQueued.gen > latest.gen) {
              latest = nextQueued;
            }
            if (nextOffline && nextOffline.gen > latest.gen) {
              latest = nextOffline;
            }
            queuedEdit = null;
            activeEdit = null;
            persistOffline(latest, baseVersion);
            if (isVersionConflictError(err)) {
              options.onConflict?.(err);
            }
            break;
          }
        }
      } finally {
        inFlight = false;
        activeEdit = null;
        drainPromise = null;
      }
    })();
    drainPromise = run;
    return run;
  };

  return {
    syncServerVersion(version: number) {
      if (version > confirmedVersion) {
        confirmedVersion = version;
      }
    },
    getConfirmedVersion() {
      return confirmedVersion;
    },
    getPending() {
      let best: (PendingOfficeSave & { gen: number }) | null = null;
      for (const candidate of [activeEdit, queuedEdit, offlineEdit]) {
        if (candidate && (!best || candidate.gen > best.gen)) {
          best = candidate;
        }
      }
      if (!best) return null;
      return {
        snapshot: best.snapshot,
        summary: best.summary,
        title: best.title,
        baseVersion: confirmedVersion,
      };
    },
    schedule(edit, opts) {
      if (disposed) return;
      editGen += 1;
      const stamped = { ...edit, gen: editGen };
      if (opts?.offline) {
        clearTimer();
        queuedEdit = null;
        persistOffline(stamped, confirmedVersion);
        return;
      }
      queuedEdit = stamped;
      clearTimer();
      if (inFlight) {
        // The active save will drain `queuedEdit` as soon as it resolves with the new version.
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        void drain();
      }, debounceMs);
    },
    async flushNow() {
      clearTimer();
      if (!queuedEdit && offlineEdit) {
        queuedEdit = offlineEdit;
      }
      await drain();
    },
    dispose() {
      clearTimer();
      const pending = queuedEdit ?? activeEdit;
      if (pending) {
        saveOfflineSnapshot(
          {
            docId: options.docId,
            snapshot: pending.snapshot,
            baseVersion: confirmedVersion,
            title: pending.title,
            summary: pending.summary,
          },
          storage,
        );
      }
      disposed = true;
    },
  };
}
