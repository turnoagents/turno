import type { ModelAccount } from "./catalogue";

/**
 * Why an account is paused, as the server classifies a rate limit (#690).
 *
 * `transient` is a burst: the provider asked for a short wait and the account returns in seconds or
 * minutes. `window` is a limit with a declared reset, such as a five-hour window. `quota` is a spent
 * allowance with no usable reset, which the pool benches for an hour.
 */
export const ACCOUNT_PAUSE_REASONS = ["transient", "window", "quota"] as const;
export type AccountPauseReason = (typeof ACCOUNT_PAUSE_REASONS)[number];

/** The pause the server sends: a reason and, when it knows one, the instant it ends. */
export type AccountPause = {
  reason: AccountPauseReason;
  until: string | null;
};

export function isAccountPauseReason(
  value: unknown,
): value is AccountPauseReason {
  return (
    typeof value === "string" &&
    (ACCOUNT_PAUSE_REASONS as readonly string[]).includes(value)
  );
}

/** A readable instant, or null when the server sent none or sent something unreadable. */
export function pauseInstant(until: string | null | undefined): number | null {
  if (!until) return null;
  const at = Date.parse(until);
  return Number.isFinite(at) ? at : null;
}

/**
 * The pause of one account, from the shape the server sends now and the older fields it sent
 * before #690. An older server that only said `pausedUntil` had a window without a name: it reads
 * as `window`, which is what the card said before this change.
 */
export function accountPause(
  account: Pick<ModelAccount, "pause" | "pauseReason" | "pausedUntil">,
): AccountPause | null {
  const detail = account.pause;
  if (detail && isAccountPauseReason(detail.reason)) {
    return {
      reason: detail.reason,
      until: pauseInstant(detail.until) === null ? null : detail.until,
    };
  }
  if (isAccountPauseReason(account.pauseReason)) {
    return {
      reason: account.pauseReason,
      until:
        pauseInstant(account.pausedUntil) === null ? null : account.pausedUntil,
    };
  }
  if (account.pausedUntil && pauseInstant(account.pausedUntil) !== null) {
    return { reason: "window", until: account.pausedUntil };
  }
  return null;
}

/** The seconds until the pause ends, rounded up, or null when it has no readable end. */
export function pauseSecondsLeft(
  pause: AccountPause | null,
  now: number,
): number | null {
  const at = pauseInstant(pause?.until);
  if (at === null) return null;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

/** Whether a paused account has already reached the instant the server gave. */
export function pauseEnded(pause: AccountPause | null, now: number): boolean {
  const at = pauseInstant(pause?.until);
  return at !== null && at <= now;
}
