import { productName } from "@openbot/shared/product-name";
// Adapted from CopilotKit/OpenBot PR #2819 (d0802006) and PR #2823 (ecbaaf22) (MIT).
import { createHash } from "node:crypto";
import {
  fillRunParts,
  jsonHash,
  RUN_PARTS_NEEDED,
  RUN_PARTS_NEEDED_TYPE,
  type RunPartName,
  type StoredHistoryBefore,
  stateParts,
} from "@openbot/shared/run-parts";

/**
 * Per-person, per-session bounded LRU cache with TTL expiration for run parts (`tools`, `context`,
 * `catalog`, and large `state` pieces) sent by SHA-256 reference (#765).
 *
 * SECURITY BOUNDARY. A hash is never shared across people or across distinct authentication
 * sessions. Every entry is keyed by `(scope, hash)` where `scope` binds the verified `actorId`
 * and a digest of the caller's session credential (`cookie` / `authorization` header). A person
 * who knows or guesses another person's part hash receives `RUN_PARTS_NEEDED` (409) and can never
 * read or materialize another person's tools, context, catalog, or state.
 */

export const DEFAULT_RUN_PARTS_MAX_BYTES = 32 * 1024 * 1024; // 32 MiB total ceiling
export const DEFAULT_RUN_PARTS_MAX_ENTRY_BYTES = 2 * 1024 * 1024; // 2 MiB per part ceiling
export const DEFAULT_RUN_PARTS_MAX_ENTRIES_PER_SCOPE = 128;
export const DEFAULT_RUN_PARTS_TTL_MS = 60 * 60 * 1000; // 1 hour

export type RunPartsStoreOptions = {
  /** Maximum total UTF-8 bytes stored across all scopes. Default: 32 MiB. */
  maxBytes?: number;
  /** Maximum UTF-8 bytes for a single part. Parts larger than this are used for the run but not cached. */
  maxEntryBytes?: number;
  /** Maximum entries retained for a single `(person, session)` scope. Default: 128. */
  maxEntriesPerScope?: number;
  /** Time-to-live in milliseconds before an untouched entry expires. Default: 1 hour. */
  ttlMs?: number;
  /** Clock for deterministic expiration tests. */
  now?: () => number;
};

type StoredEntry = {
  key: string;
  scope: string;
  hash: string;
  json: string;
  bytes: number;
  expiresAt: number;
};

export type RunPartsStore = {
  get(scope: string, hash: string): Promise<string | undefined>;
  put(
    scope: string,
    parts: readonly { hash: string; json: string }[],
  ): Promise<void>;
  rememberState(scope: string, state: unknown): Promise<void>;
  clear(): void;
  stats(): { bytes: number; entries: number };
};

/**
 * Derive a scope key that isolates run parts by person (`actorId`) and by session credential.
 */
export function runPartsScopeFor(
  actorId: string,
  request?: Pick<Request, "headers">,
): string {
  const auth = request?.headers.get("authorization")?.trim() ?? "";
  const cookie = request?.headers.get("cookie")?.trim() ?? "";
  const sessionMaterial = auth || cookie;
  if (!sessionMaterial) return `actor:${actorId}:local`;
  const sessionDigest = createHash("sha256")
    .update(sessionMaterial)
    .digest("hex")
    .slice(0, 32);
  return `actor:${actorId}:session:${sessionDigest}`;
}

export function createRunPartsStore(
  options: RunPartsStoreOptions = {},
): RunPartsStore {
  const maxBytes = options.maxBytes ?? DEFAULT_RUN_PARTS_MAX_BYTES;
  const maxEntryBytes =
    options.maxEntryBytes ?? DEFAULT_RUN_PARTS_MAX_ENTRY_BYTES;
  const maxEntriesPerScope =
    options.maxEntriesPerScope ?? DEFAULT_RUN_PARTS_MAX_ENTRIES_PER_SCOPE;
  const ttlMs = options.ttlMs ?? DEFAULT_RUN_PARTS_TTL_MS;
  const now = options.now ?? Date.now;

  // Map preserves insertion order, which we use as an LRU queue (oldest first, newest last).
  const entries = new Map<string, StoredEntry>();
  const byScope = new Map<string, Set<string>>();
  let totalBytes = 0;

  const storageKey = (scope: string, hash: string) => `${scope}\0${hash}`;

  const removeEntry = (entry: StoredEntry) => {
    if (!entries.delete(entry.key)) return;
    totalBytes = Math.max(0, totalBytes - entry.bytes);
    const scopeKeys = byScope.get(entry.scope);
    if (scopeKeys) {
      scopeKeys.delete(entry.key);
      if (scopeKeys.size === 0) byScope.delete(entry.scope);
    }
  };

  const sweepExpired = (currentTime: number) => {
    for (const entry of entries.values()) {
      if (entry.expiresAt <= currentTime) {
        removeEntry(entry);
      }
    }
  };

  const touchEntry = (entry: StoredEntry, currentTime: number) => {
    entries.delete(entry.key);
    entry.expiresAt = currentTime + ttlMs;
    entries.set(entry.key, entry);
    // The per-scope queue is an LRU too: a read moves the entry to its end, so the next one
    // evicted from the scope is the least recently used, not the one added first.
    const scopeKeys = byScope.get(entry.scope);
    if (scopeKeys) {
      scopeKeys.delete(entry.key);
      scopeKeys.add(entry.key);
    }
  };

  const putOne = (
    scope: string,
    hash: string,
    json: string,
    currentTime: number,
  ) => {
    const bytes = Buffer.byteLength(json, "utf8");
    if (bytes > maxEntryBytes || bytes > maxBytes || maxBytes <= 0) return;

    const key = storageKey(scope, hash);
    const existing = entries.get(key);
    if (existing) {
      removeEntry(existing);
    }

    const scopeSet = byScope.get(scope) ?? new Set<string>();
    while (scopeSet.size >= maxEntriesPerScope) {
      const oldestKey = scopeSet.values().next().value;
      if (!oldestKey) break;
      const oldest = entries.get(oldestKey);
      if (oldest) removeEntry(oldest);
      else scopeSet.delete(oldestKey);
    }

    while (totalBytes + bytes > maxBytes && entries.size > 0) {
      const oldest = entries.values().next().value;
      if (!oldest) break;
      removeEntry(oldest);
    }

    const entry: StoredEntry = {
      key,
      scope,
      hash,
      json,
      bytes,
      expiresAt: currentTime + ttlMs,
    };
    entries.set(key, entry);
    let updatedScopeSet = byScope.get(scope);
    if (!updatedScopeSet) {
      updatedScopeSet = new Set<string>();
      byScope.set(scope, updatedScopeSet);
    }
    updatedScopeSet.add(key);
    totalBytes += bytes;
  };

  return {
    async get(scope: string, hash: string): Promise<string | undefined> {
      if (!scope) return undefined;
      const currentTime = now();
      const key = storageKey(scope, hash);
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= currentTime) {
        removeEntry(entry);
        return undefined;
      }
      touchEntry(entry, currentTime);
      return entry.json;
    },

    async put(
      scope: string,
      parts: readonly { hash: string; json: string }[],
    ): Promise<void> {
      if (!scope || parts.length === 0) return;
      const currentTime = now();
      sweepExpired(currentTime);
      for (const part of parts) {
        putOne(scope, part.hash, part.json, currentTime);
      }
    },

    async rememberState(scope: string, state: unknown): Promise<void> {
      if (!scope || state === undefined || state === null) return;
      const pieces = stateParts(state);
      if (pieces.length === 0) return;
      const hashed = await Promise.all(
        pieces.map(async (piece) => ({
          hash: await jsonHash(piece.json),
          json: piece.json,
        })),
      );
      await this.put(scope, hashed);
    },

    clear(): void {
      entries.clear();
      byScope.clear();
      totalBytes = 0;
    },

    stats(): { bytes: number; entries: number } {
      sweepExpired(now());
      return { bytes: totalBytes, entries: entries.size };
    },
  };
}

/**
 * Build the 409 `RUN_PARTS_NEEDED` problem response when a run references a hash the server does
 * not hold for this person and session.
 */
export function runPartsNeededResponse(
  parts: readonly (RunPartName | "state" | "history")[],
): Response {
  return new Response(
    JSON.stringify({
      type: RUN_PARTS_NEEDED_TYPE,
      title: "Some of this run's parts aren't here.",
      status: 409,
      detail: `${productName()} doesn't hold every part this run named. Send it again whole.`,
      code: RUN_PARTS_NEEDED,
      parts,
    }),
    {
      status: 409,
      headers: { "content-type": "application/problem+json" },
    },
  );
}

/**
 * Reconstruct a run or connect request whose `tools`, `context`, `catalog`, or `state` were sent
 * by SHA-256 reference.
 *
 * Returns:
 * - `{ kind: "passthrough" }` when the route is not `agent/run` or `agent/connect`, or the body is
 *   already whole.
 * - `{ kind: "filled", request }` with the full body restored and new parts stored under `scope`.
 * - `{ kind: "needed", response }` with a 409 `RUN_PARTS_NEEDED` problem response when any hash is
 *   missing, expired, or belongs to a different person/session.
 */
export async function resolveRunPartsRequest(
  request: Request,
  route: { method: string },
  scope: string,
  store: RunPartsStore,
  history?: StoredHistoryBefore,
): Promise<
  | { kind: "passthrough" }
  | { kind: "filled"; request: Request }
  | { kind: "needed"; response: Response }
> {
  if (route.method !== "agent/run" && route.method !== "agent/connect") {
    return { kind: "passthrough" };
  }
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return { kind: "passthrough" };
  }
  const filled = await fillRunParts(
    body,
    (hash) => store.get(scope, hash),
    history ? { history } : {},
  );
  if (filled.outcome === "needed") {
    return {
      kind: "needed",
      response: runPartsNeededResponse(filled.parts),
    };
  }
  if (filled.outcome === "as-sent") {
    if (
      body &&
      typeof body === "object" &&
      !Array.isArray(body) &&
      "state" in body
    ) {
      await store.rememberState(scope, (body as { state?: unknown }).state);
    }
    return { kind: "passthrough" };
  }
  await store.put(scope, filled.keep);
  if ("state" in filled.body) {
    await store.rememberState(scope, filled.body.state);
  }
  return {
    kind: "filled",
    request: new Request(request, {
      body: JSON.stringify(filled.body),
    }),
  };
}
