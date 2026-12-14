/**
 * A small per-process rate limit for the public waitlist form.
 *
 * IN MEMORY, ON PURPOSE. The table must not become a location log, so the IP is never written;
 * a deployment with several replicas gets one window per replica, which is enough for a form that
 * is not worth a shared store. The map is bounded and prunes expired keys.
 */
export type WaitlistRateLimiter = {
  take(key: string): boolean;
};

export function createWaitlistRateLimiter(
  options: { limit?: number; windowMs?: number; now?: () => number } = {},
): WaitlistRateLimiter {
  const limit = options.limit ?? 5;
  const windowMs = options.windowMs ?? 60 * 60_000;
  const now = options.now ?? Date.now;
  const hits = new Map<string, number[]>();

  function prune(at: number) {
    for (const [key, times] of hits) {
      const recent = times.filter((time) => at - time < windowMs);
      if (recent.length === 0) hits.delete(key);
      else hits.set(key, recent);
    }
  }

  return {
    take(key: string) {
      const at = now();
      if (hits.size > 5_000) prune(at);
      const recent = (hits.get(key) ?? []).filter(
        (time) => at - time < windowMs,
      );
      if (recent.length >= limit) {
        hits.set(key, recent);
        return false;
      }
      recent.push(at);
      hits.set(key, recent);
      return true;
    },
  };
}
