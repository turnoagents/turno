import type { PauseReason } from "./pool-reader";

/**
 * The closed status the screen receives for every account. Hermes reports its own words
 * (ok, exhausted, dead); this maps them, so the screen never sees a value it does not know.
 *   ok          available now
 *   paused      cooling down; pausedUntil (ISO) says when it returns, or null when unknown
 *   no_balance  the provider answered 402 (no credit)
 *   invalid     the key or login was refused, or the account is no longer in the pool
 */
export const ACCOUNT_STATUSES = [
  "ok",
  "paused",
  "no_balance",
  "invalid",
  "restricted",
  /*
   * The row survived but its vault entry is gone: a container restart before the vault was a
   * volume, a profile that was never mounted. It is not "ok", and it is not a bad key either: the
   * person has to connect the plan again.
   */
  "reconnect",
] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/** What the pool's own list reports for one entry (see hermes-model-accounts.py). */
export type PoolEntryState = {
  status: string;
  /** Epoch seconds, as Hermes reports them, or null. */
  pausedUntil: number | null;
  /** Rate-limit classification when paused (#690), or null/absent. */
  pauseReason?: PauseReason | null;
  lastErrorCode: number | null;
  /**
   * Models this credential was refused for, mapped to the epoch second the bench lifts.
   *
   * A plan or entitlement refusal benches the (credential, model) pair, not the account (#371 R01):
   * every other model on the same key keeps working. The picker reads this to mark a model the
   * account cannot use, instead of offering it and failing on the first message (#379 R04). Absent
   * from a runtime older than the field, and then no model is marked.
   */
  modelCooldowns?: Record<string, number>;
};

/**
 * Whether this account was refused this model, as of `nowMs`.
 *
 * Both spellings are compared: the provider's own id (`deepseek/deepseek-v4.1-flash`) and the bare
 * one (`deepseek-v4.1-flash`), because a catalogue model id may carry the route prefix while the
 * pool's cooldown names whichever the proxy sent upstream.
 */
export function modelRefusedForAccount(
  entry: PoolEntryState | undefined,
  modelId: string,
  nowMs: number,
): boolean {
  const cooldowns = entry?.modelCooldowns;
  if (!cooldowns) return false;
  const bare = modelId.split("/").at(-1) ?? modelId;
  for (const [refused, until] of Object.entries(cooldowns)) {
    if (!(until * 1000 > nowMs)) continue;
    const refusedBare = refused.split("/").at(-1) ?? refused;
    if (refused === modelId || refusedBare === bare) return true;
  }
  return false;
}

export type PauseDetail = {
  reason: PauseReason;
  until: string | null;
};

export type AccountStatusResult = {
  status: AccountStatus;
  pausedUntil: string | null;
  pauseReason?: PauseReason;
  pause?: PauseDetail;
};

export function accountStatus(
  entry: PoolEntryState | undefined,
  nowMs: number,
): AccountStatusResult {
  if (!entry) return { status: "reconnect", pausedUntil: null };
  if (entry.status === "restricted" || entry.status === "on_hold") {
    return { status: "restricted", pausedUntil: null };
  }
  // Anything Hermes says that this file does not know is shown as needing attention, never as ok.
  if (entry.status !== "ok" && entry.status !== "exhausted") {
    return { status: "invalid", pausedUntil: null };
  }
  if (entry.status === "exhausted") {
    if (entry.lastErrorCode === 402)
      return { status: "no_balance", pausedUntil: null };
    const reason = entry.pauseReason ?? undefined;
    if (entry.pausedUntil === null) {
      return reason
        ? {
            status: "paused",
            pausedUntil: null,
            pauseReason: reason,
            pause: { reason, until: null },
          }
        : { status: "paused", pausedUntil: null };
    }
    if (entry.pausedUntil * 1000 > nowMs) {
      const pausedUntil = new Date(entry.pausedUntil * 1000).toISOString();
      return reason
        ? {
            status: "paused",
            pausedUntil,
            pauseReason: reason,
            pause: { reason, until: pausedUntil },
          }
        : { status: "paused", pausedUntil };
    }
  }
  return { status: "ok", pausedUntil: null };
}
