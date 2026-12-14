import {
  clientAddressForLimits,
  parseTrustedProxyCidrs,
  type TrustedProxies,
} from "../client-address";

export const CLAIM_RATE_WINDOW_MS = 10 * 60_000;
export const CLAIM_RATE_MAX_ATTEMPTS = 5;
export const CLAIM_RATE_MAX_ENTRIES = 5_000;

/**
 * Resolves the client identity key for `POST /api/servers/claim` rate limiting (#404, M-03).
 *
 * `X-Forwarded-For` and `X-Real-Ip` are only trusted when the direct socket peer matches
 * `TRUSTED_PROXY_CIDRS`; an unauthenticated caller connecting directly (or through an untrusted
 * hop) is keyed by their socket address so rotating `X-Forwarded-For` cannot bypass the limit.
 */
export function resolveClaimClientKey(input: {
  socketAddress?: string | null;
  forwardedFor?: string | null;
  realIp?: string | null;
  trustedProxies: TrustedProxies;
}): string {
  const forwarded =
    input.forwardedFor && input.forwardedFor.trim().length > 0
      ? input.forwardedFor
      : (input.realIp ?? null);
  return clientAddressForLimits({
    socketAddress: input.socketAddress,
    forwardedFor: forwarded,
    trustedProxies: input.trustedProxies,
  });
}

/**
 * Per-client sliding-window limiter for `POST /api/servers/claim` (#404, M-03).
 *
 * When the map exceeds `maxEntries`, expired windows are swept first and only the oldest keys are
 * evicted — never `attempts.clear()`, which previously allowed an attacker sending `maxEntries + 1`
 * keys to wipe active rate-limit state for every client.
 */
export function createClaimRateLimiter(options?: {
  windowMs?: number;
  maxAttempts?: number;
  maxEntries?: number;
  trustedProxyCidrs?: string;
}) {
  const windowMs = options?.windowMs ?? CLAIM_RATE_WINDOW_MS;
  const maxAttempts = options?.maxAttempts ?? CLAIM_RATE_MAX_ATTEMPTS;
  const maxEntries = options?.maxEntries ?? CLAIM_RATE_MAX_ENTRIES;
  const trustedProxies = parseTrustedProxyCidrs(options?.trustedProxyCidrs);
  const attempts = new Map<string, number[]>();

  const sweepExpired = (now: number) => {
    for (const [candidateKey, timestamps] of attempts) {
      const alive = timestamps.filter((at) => now - at < windowMs);
      if (alive.length === 0) {
        attempts.delete(candidateKey);
      } else if (alive.length !== timestamps.length) {
        attempts.set(candidateKey, alive);
      }
    }
  };

  return {
    trustedProxies,
    size: () => attempts.size,
    keyFor: (input: {
      socketAddress?: string | null;
      forwardedFor?: string | null;
      realIp?: string | null;
    }) =>
      resolveClaimClientKey({
        ...input,
        trustedProxies,
      }),
    limited: (key: string, now: number): boolean => {
      const recent = (attempts.get(key) ?? []).filter(
        (at) => now - at < windowMs,
      );
      recent.push(now);
      // Re-insert so Map iteration order stays oldest-first (LRU).
      attempts.delete(key);
      attempts.set(key, recent);

      if (attempts.size > maxEntries) {
        sweepExpired(now);
        while (attempts.size > maxEntries) {
          const oldestKey = attempts.keys().next().value;
          if (oldestKey === undefined) break;
          attempts.delete(oldestKey);
        }
      }

      return recent.length > maxAttempts;
    },
  };
}
