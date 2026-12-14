/**
 * Shared contract and pure routing/rotation helpers for AI model accounts (#715).
 *
 * Adapted from:
 * - eduwxyz/tucano PR #781 (Apache-2.0): up to 4 ordered reserves and limit-triggered switch.
 * - NousResearch/hermes-agent `credential_pool` (MIT): pace-aware account rotation.
 */

export const MAX_RESERVES = 4;

export type AccountRotationMode = "none" | "pace";

export type RoutableAccountStatus =
  | "ok"
  | "paused"
  | "no_balance"
  | "invalid"
  | "reconnect"
  | "restricted";

export type QuotaWindowPaceInput = {
  key: string;
  usedPercent: number | null;
  resetAt: string | null;
};

export type RoutableAccountCandidate = {
  id: string;
  provider: string;
  label: string;
  priority: number;
  enabled: boolean;
  status: RoutableAccountStatus;
  appealUrl?: string | null;
  windows?: readonly QuotaWindowPaceInput[];
};

const RESTRICTION_PATTERNS = [
  /\bon\s+hold\b/i,
  /\baccount\s+(?:is\s+)?restricted\b/i,
  /\baccount\s+(?:is\s+)?suspended\b/i,
  /\borganization\s+(?:is\s+)?restricted\b/i,
  /\bbilling\s+hold\b/i,
];

/**
 * True when a provider error indicates the account is restricted/on-hold rather than rate-limited.
 * Restricted accounts are removed from rotation immediately and are not retried automatically.
 */
export function isProviderRestrictionError(
  message: string | null | undefined,
): boolean {
  if (!message) return false;
  return RESTRICTION_PATTERNS.some((pattern) => pattern.test(message));
}

/**
 * True only when the account is enabled, active (`ok`), and has headroom in its known quota windows.
 */
export function isAccountEligibleForRouting(
  account: Pick<RoutableAccountCandidate, "enabled" | "status" | "windows">,
): boolean {
  if (!account.enabled) return false;
  if (account.status !== "ok") return false;
  if (account.windows && account.windows.length > 0) {
    const anyExhausted = account.windows.some(
      (w) => typeof w.usedPercent === "number" && w.usedPercent >= 100,
    );
    if (anyExhausted) return false;
  }
  return true;
}

/**
 * Validate a reserve list (max 4 ordered reserves per agent or person).
 */
export function validateReserveList<
  T extends { accountId?: string | null; model?: string },
>(
  reserves: readonly T[],
): { ok: true } | { ok: false; code: "too_many_reserves"; message: string } {
  if (reserves.length > MAX_RESERVES) {
    return {
      ok: false,
      code: "too_many_reserves",
      message: `A reserve list holds at most ${MAX_RESERVES} accounts.`,
    };
  }
  return { ok: true };
}

/**
 * Compute remaining quota per remaining day (`remainingPercent / remainingDays`) from the
 * tightest active quota window. Higher score = more headroom per day remaining.
 * Returns `null` when no future-dated window with usage percentage is available.
 */
export function computeAccountPaceScore(
  windows: readonly QuotaWindowPaceInput[] | undefined,
  nowMs = Date.now(),
): number | null {
  if (!windows || windows.length === 0) return null;
  let minScore: number | null = null;
  for (const w of windows) {
    if (typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent)) {
      continue;
    }
    const remaining = Math.max(0, 100 - w.usedPercent);
    if (remaining <= 0) return 0;
    const resetMs = w.resetAt ? Date.parse(w.resetAt) : Number.NaN;
    if (!Number.isFinite(resetMs) || resetMs <= nowMs) continue;
    const remainingDays = Math.max(1 / 24, (resetMs - nowMs) / 86_400_000);
    const score = remaining / remainingDays;
    if (minScore === null || score < minScore) {
      minScore = score;
    }
  }
  return minScore;
}

/**
 * Pick the best eligible account using pace-based rotation ("remaining per day remaining"),
 * never exceeding any account's limit and skipping disabled or restricted accounts.
 * Falls back to ascending `priority` when pace scores tie or are unavailable.
 */
export function pickAccountByPace<T extends RoutableAccountCandidate>(
  accounts: readonly T[],
  nowMs = Date.now(),
): T | null {
  const eligible = accounts.filter((a) => isAccountEligibleForRouting(a));
  if (eligible.length === 0) return null;

  const scored = eligible.map((account) => ({
    account,
    pace: computeAccountPaceScore(account.windows, nowMs),
  }));

  scored.sort((a, b) => {
    if (
      a.pace !== null &&
      b.pace !== null &&
      Math.abs(b.pace - a.pace) > 1e-6
    ) {
      return b.pace - a.pace;
    }
    if (a.pace !== null && b.pace === null) return -1;
    if (a.pace === null && b.pace !== null) return 1;
    return a.account.priority - b.account.priority;
  });

  return scored[0]?.account ?? null;
}

/**
 * Single-line conversation notice emitted when an account hits its limit and switches to a reserve.
 */
export function formatReserveSwitchNotice(params: {
  fromAccountLabel: string;
  toAccountLabel: string;
  locale?: "pt-BR" | "en";
}): string {
  const from = params.fromAccountLabel.trim() || "conta principal";
  const to = params.toAccountLabel.trim() || "conta reserva";
  if (params.locale === "en") {
    return `Switched to ${to} because ${from} reached its limit.`;
  }
  return `Mudei para ${to} porque ${from} chegou ao limite.`;
}
