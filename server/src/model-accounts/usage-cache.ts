/**
 * One account's last usage reading, kept so the screen never waits on the provider (#436).
 *
 * THE MEASUREMENT. `POST /api/me/model-accounts/:id/quota` took 12.3 s in production and the Caddy
 * in front of it answered 502 at 10.6 s — Bun's default idle timeout closed the connection while the
 * handler was still starting a Python process per account. `GET /api/usage/me` summed those reads in
 * series and reached 19.5 s. The reading itself is not the person's: it is a plan's windows, which
 * change on the order of minutes, and the screen already showed a five-minute-old snapshot when it
 * had one.
 *
 * THE RULE, WHICH IS THE POINT OF THIS FILE:
 *
 *   • a fresh reading is answered at once;
 *   • a stale one is answered at once TOO, and a refresh starts in the background;
 *   • no reading at all is answered at once with `{pending}`, and a refresh starts in the
 *     background — the request never waits for the provider;
 *   • a refresh that fails KEEPS the last reading, so a provider having a bad minute does not erase
 *     what the person was looking at;
 *   • one refresh per account at a time, whatever the number of callers or screens.
 *
 * The alternative — waiting, with a longer server timeout — was rejected: it would make the seconds
 * a provider is slow visible to the person, which is exactly the complaint.
 */

/** What a usage source answers, as this cache needs it. */
export type CachedUsage = {
  plan: string | null;
  windows: unknown[];
  /** `null` when the provider answered and `undefined` when the source has no such field. */
  unavailableReason?: string | null;
  /** The login is gone and has to be made again (#467); absent on sources that cannot say. */
  needsReconnect?: boolean;
};

export type UsageReading<T extends CachedUsage> = {
  usage: T | null;
  /** When the reading answered was taken, ISO. Null when there is none yet. */
  fetchedAt: string | null;
  /** True when the answered reading is older than `staleAfterMs`. */
  stale: boolean;
};

export type UsageCacheOptions = {
  /** How long a reading is useful without a refresh. The quota window now uses a minute (#559). */
  staleAfterMs?: number;
  now?: () => number;
};

const DEFAULT_STALE_AFTER_MS = 60_000;

/**
 * Build the cache over one source (`claude-code.ts`, `grok-code.ts`): `read(ownerUserId, accountId)`
 * is the slow call that starts a process, and it is never on the request path.
 */
export function createUsageCache<T extends CachedUsage>(
  read: (ownerUserId: string, accountId: string) => Promise<T>,
  options: UsageCacheOptions = {},
) {
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const now = options.now ?? Date.now;
  type Entry = { usage: T; at: number };
  const entries = new Map<string, Entry>();
  /** Refreshes running now, by key, so two screens make one call. */
  const running = new Map<string, Promise<void>>();

  const key = (ownerUserId: string, accountId: string) =>
    `${ownerUserId}\u0000${accountId}`;

  function refresh(ownerUserId: string, accountId: string): Promise<void> {
    const id = key(ownerUserId, accountId);
    const inFlight = running.get(id);
    if (inFlight) return inFlight;
    const started: Promise<void> = read(ownerUserId, accountId)
      .then((usage) => {
        // A reading that started before `forget` is about a login that is no longer there.
        if (running.get(id) === started) entries.set(id, { usage, at: now() });
      })
      .catch(() => {
        /*
         * KEEP THE LAST READING. A provider that refused, a helper that timed out or a process that
         * could not start says nothing about the plan's windows; erasing the reading would turn a
         * bad minute into an empty screen. With no reading at all, nothing is stored and the next
         * request tries again.
         */
      })
      .finally(() => {
        if (running.get(id) === started) running.delete(id);
      });
    running.set(id, started);
    return started;
  }

  return {
    /**
     * The reading to answer with, at once. A stale one starts its refresh here, so the caller does
     * not have to know the rule.
     */
    peek(ownerUserId: string, accountId: string): UsageReading<T> {
      const id = key(ownerUserId, accountId);
      const entry = entries.get(id);
      if (!entry) {
        void refresh(ownerUserId, accountId);
        return { usage: null, fetchedAt: null, stale: true };
      }
      const age = now() - entry.at;
      const stale = age >= staleAfterMs;
      if (stale) void refresh(ownerUserId, accountId);
      return {
        usage: entry.usage,
        fetchedAt: new Date(entry.at).toISOString(),
        stale,
      };
    },

    /** A refresh to await, for a caller that has nothing and wants a first reading now (boot, tests). */
    load(ownerUserId: string, accountId: string): Promise<void> {
      return refresh(ownerUserId, accountId);
    },

    /** What is held, without starting anything. For a caller that must not have side effects. */
    held(ownerUserId: string, accountId: string): UsageReading<T> {
      const entry = entries.get(key(ownerUserId, accountId));
      if (!entry) return { usage: null, fetchedAt: null, stale: true };
      return {
        usage: entry.usage,
        fetchedAt: new Date(entry.at).toISOString(),
        stale: now() - entry.at >= staleAfterMs,
      };
    },

    /** Drop what is held: the account signed in, out or was removed, and the next read starts over. */
    forget(ownerUserId: string, accountId: string): void {
      const id = key(ownerUserId, accountId);
      entries.delete(id);
      running.delete(id);
    },

    /** Whether a refresh is running for this account; for tests and for a caller that reports it. */
    refreshing(ownerUserId: string, accountId: string): boolean {
      return running.has(key(ownerUserId, accountId));
    },
  };
}

export type UsageCache<T extends CachedUsage> = ReturnType<
  typeof createUsageCache<T>
>;
