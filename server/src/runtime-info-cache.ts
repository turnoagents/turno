/**
 * The per-person cache of `/api/runtime/info` (#402). Its own module, with no imports, so the
 * Bot routes can drop an entry without loading the whole Copilot runtime (the app's tests import
 * those routes under the browser's type rules).
 */
/**
 * How long one person's `/info` answer is reused (#402).
 *
 * SHORT ON PURPOSE. The answer names every Bot the person can see and its capabilities; a Bot
 * created or edited elsewhere should not stay invisible for long. Five seconds removes the repeated
 * build on every navigation — a person moving between tabs inside one breath — and bounds staleness
 * to something nobody can notice.
 */
export const RUNTIME_INFO_TTL_MS =
  Number(process.env.OPENBOT_INFO_CACHE_MS ?? "5000") || 0;
export const MAX_RUNTIME_INFO_ENTRIES = 500;

/** Per person, because the answer is the roster that person can see. */
const runtimeInfoCache = new Map<string, { body: string; until: number }>();

function pruneRuntimeInfoCache(at: number, maxEntries: number): void {
  for (const [key, entry] of runtimeInfoCache) {
    if (entry.until <= at) {
      runtimeInfoCache.delete(key);
    }
  }
  while (runtimeInfoCache.size > maxEntries) {
    const oldest = runtimeInfoCache.keys().next().value;
    if (oldest === undefined) break;
    runtimeInfoCache.delete(oldest);
  }
}

/**
 * Drops one person's cached `/info` (#402).
 *
 * Called where the fleet changes for that person: a Bot created, edited or deleted. The TTL would
 * cover it in five seconds, but a screen that creates a Bot and navigates immediately would read
 * the old roster, and that is exactly the moment a cache is noticed.
 */
export function forgetRuntimeInfo(actorId?: string): void {
  if (actorId === undefined) runtimeInfoCache.clear();
  else runtimeInfoCache.delete(actorId);
}

/**
 * The cached answer for one person at `at`, or null when there is none to serve (#402).
 *
 * Split out so the decision is testable without a runtime: the hook asks this, and a `null` means
 * "let the runtime build the fleet". A hit is the body and the headers the browser is owed.
 */
export function cachedRuntimeInfo(
  actorId: string,
  at: number = Date.now(),
): { body: string; headers: Record<string, string> } | null {
  // Zero disables it, which is how the "before" measurement runs the same code (#402).
  if (RUNTIME_INFO_TTL_MS <= 0) return null;
  const entry = runtimeInfoCache.get(actorId);
  if (!entry) return null;
  if (entry.until <= at) {
    runtimeInfoCache.delete(actorId);
    return null;
  }
  runtimeInfoCache.delete(actorId);
  runtimeInfoCache.set(actorId, entry);
  return {
    body: entry.body,
    headers: {
      "content-type": "application/json",
      "cache-control": "private, max-age=0, must-revalidate",
    },
  };
}

/** Files one person's answer for the next {@link RUNTIME_INFO_TTL_MS} (#402). */
export function rememberRuntimeInfo(
  actorId: string,
  body: string,
  at: number = Date.now(),
  maxEntries: number = MAX_RUNTIME_INFO_ENTRIES,
): void {
  runtimeInfoCache.delete(actorId);
  runtimeInfoCache.set(actorId, { body, until: at + RUNTIME_INFO_TTL_MS });
  pruneRuntimeInfoCache(at, maxEntries);
}

export function runtimeInfoCacheSize(): number {
  return runtimeInfoCache.size;
}
