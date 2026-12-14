/**
 * A small in-memory guard against re-sending the same message over and over.
 *
 * Better Auth already rate-limits its own HTTP routes. This is the second half: a caller that is
 * allowed to ask, but asks ten times, must not send ten emails. It is per process, like the auth
 * rate limiter, so a multi-replica deployment gets one window per replica; that is still enough to
 * stop a loop, and it adds no table to the database for a counter.
 */
export type EmailRateDecision =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number };

export function createEmailRateLimiter(
  options: { windowMs?: number; max?: number; now?: () => number } = {},
) {
  const windowMs = options.windowMs ?? 15 * 60_000;
  const max = options.max ?? 3;
  const now = options.now ?? Date.now;
  const sent = new Map<string, number[]>();

  const prune = (key: string, at: number) => {
    const recent = (sent.get(key) ?? []).filter(
      (timestamp) => at - timestamp < windowMs,
    );
    if (recent.length === 0) sent.delete(key);
    else sent.set(key, recent);
    return recent;
  };

  return {
    /** Whether one more message may go out for this key now. Never records anything by itself. */
    check(key: string): EmailRateDecision {
      const at = now();
      const recent = prune(key, at);
      if (recent.length < max) return { allowed: true };
      const oldest = recent[0] ?? at;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((windowMs - (at - oldest)) / 1000),
        ),
      };
    },

    /** Record a send that actually happened, so only real sends consume the allowance. */
    record(key: string): void {
      const at = now();
      const recent = prune(key, at);
      recent.push(at);
      sent.set(key, recent);
    },

    /**
     * Synchronously check and reserve one slot before an async send. Calling `release()` on the
     * returned handle rolls back the reservation if creating or delivering the message fails.
     */
    reserve(
      key: string,
    ):
      | { allowed: true; release: () => void }
      | { allowed: false; retryAfterSeconds: number } {
      const at = now();
      const recent = prune(key, at);
      if (recent.length >= max) {
        const oldest = recent[0] ?? at;
        return {
          allowed: false,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil((windowMs - (at - oldest)) / 1000),
          ),
        };
      }
      recent.push(at);
      sent.set(key, recent);
      let released = false;
      return {
        allowed: true,
        release: () => {
          if (released) return;
          released = true;
          const entries = sent.get(key);
          if (!entries) return;
          const index = entries.lastIndexOf(at);
          if (index !== -1) entries.splice(index, 1);
          if (entries.length === 0) sent.delete(key);
        },
      };
    },
  };
}

export type EmailRateLimiter = ReturnType<typeof createEmailRateLimiter>;
