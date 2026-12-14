/**
 * Reserve account state and the readable rotation record (#609).
 *
 * Adapted from eduwxyz/tucano PR #781 (Apache-2.0) and NousResearch/hermes-agent
 * #163439 / #164077 / #163953 (MIT).
 *
 * When an agent's primary account hits a rate/quota limit before emitting any output or tool call,
 * the run switches to an eligible reserve and stays on it until the reset instant declared by the
 * provider (`until`). The actual selection lives in `channels/model-choice.ts`; this module builds
 * the persisted marker and the rotation record, and scrubs provider errors before they are stored,
 * logged or shown.
 */

import {
  formatReserveSwitchNotice,
  isAccountEligibleForRouting,
  isProviderRestrictionError,
  MAX_RESERVES,
  pickAccountByPace,
  type RoutableAccountCandidate,
  validateReserveList,
} from "../../../shared/model-accounts-rotation";
import type { AgentReserveState } from "../db/schema/model-settings";
import { quotaReset } from "../model-accounts/quota";

export {
  formatReserveSwitchNotice,
  isAccountEligibleForRouting,
  isProviderRestrictionError,
  MAX_RESERVES,
  pickAccountByPace,
  validateReserveList,
};

/** Default reserve hold duration when a rate limit declares no reset time (5 hours). */
export const DEFAULT_RATE_LIMIT_RESERVE_MS = 5 * 60 * 60_000;

/** Default reserve hold duration for non-rate-limit fallbacks without a declared reset (24 hours). */
export const DEFAULT_FALLBACK_RESERVE_MS = 24 * 60 * 60_000;

export type ReserveCandidate = {
  provider: string;
  model: string;
  accountId: string | null;
  effort?: string | null;
  label?: string;
  accountLabel?: string;
  /** Whether the account is a subscription or an API key (#8226: subscription can back up a key). */
  kind?: "api_key" | "subscription";
};

export type RotationRecord = {
  provider: string;
  fromAccountId: string | null;
  fromAccountLabel: string | null;
  toAccountId: string | null;
  toAccountLabel: string | null;
  fromModel: string | null;
  toModel: string;
  effort: string | null;
  switchedAt: string;
  until: string;
  reason: string;
  providerError: string | null;
  window: string | null;
};

/**
 * Strips any raw token or secret from a provider error string before storing it on a rotation
 * record or showing it on the accounts screen.
 */
export function sanitizeProviderError(
  raw: string | null | undefined,
): string | null {
  if (!raw?.trim()) return null;
  return raw
    .trim()
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{12,}|sk_(?:live|test)_[A-Za-z0-9]{10,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|Bearer\s+[A-Za-z0-9._~+/-]+)\b/gi,
      "[REDACTED]",
    )
    .slice(0, 500);
}

/**
 * Builds the persisted `AgentReserveState` and rotation record when an agent switches from its
 * primary account/model to a reserve.
 *
 * Precedence for `until`:
 * 1. `refusal.resetsAtMs` (declared by the provider in headers or error message)
 * 2. `quotaReset(primaryQuotaSnapshot, nowMs)` (from the primary account's quota windows)
 * 3. `quotaReset(reserveQuotaSnapshot, nowMs)` (fallback if only the reserve snapshot is present)
 * 4. Default window (`5h` for `provider_rate_limited`, `24h` otherwise)
 */
export function buildReserveState(input: {
  from: {
    provider?: string;
    model?: string | null;
    accountId?: string | null;
    accountLabel?: string | null;
    effort?: string | null;
  } | null;
  to: ReserveCandidate;
  code: string;
  refusal?: {
    message?: string;
    providerName?: string;
    resetsAtMs?: number;
  };
  primaryQuotaSnapshot?: unknown;
  reserveQuotaSnapshot?: unknown;
  nowMs?: number;
}): { reserve: AgentReserveState; rotation: RotationRecord } {
  const nowMs = input.nowMs ?? Date.now();
  const primaryReset = quotaReset(input.primaryQuotaSnapshot, nowMs);
  const fallbackReset = quotaReset(input.reserveQuotaSnapshot, nowMs);
  const defaultHoldMs =
    input.code === "provider_rate_limited"
      ? DEFAULT_RATE_LIMIT_RESERVE_MS
      : DEFAULT_FALLBACK_RESERVE_MS;
  const resetsAtMs =
    input.refusal?.resetsAtMs ??
    primaryReset?.at ??
    fallbackReset?.at ??
    nowMs + defaultHoldMs;
  const window = primaryReset?.window ?? fallbackReset?.window ?? null;
  const until = new Date(resetsAtMs).toISOString();
  const switchedAt = new Date(nowMs).toISOString();
  const providerError = sanitizeProviderError(input.refusal?.message);
  const effort = input.to.effort ?? input.from?.effort ?? null;

  const reserve: AgentReserveState = {
    provider: input.to.provider,
    model: input.to.model,
    accountId: input.to.accountId,
    effort,
    ...(input.to.label ? { label: input.to.label } : {}),
    ...(input.to.accountLabel ? { accountLabel: input.to.accountLabel } : {}),
    ...(input.from?.accountId !== undefined
      ? { fromAccountId: input.from.accountId }
      : {}),
    ...(input.from?.accountLabel
      ? { fromAccountLabel: input.from.accountLabel }
      : {}),
    ...(input.from?.model ? { fromModel: input.from.model } : {}),
    switchedAt,
    until,
    reason: input.code,
    ...(providerError ? { message: providerError, providerError } : {}),
    ...(window ? { window } : {}),
  };

  const rotation: RotationRecord = {
    provider: input.to.provider,
    fromAccountId: input.from?.accountId ?? null,
    fromAccountLabel: input.from?.accountLabel ?? null,
    toAccountId: input.to.accountId,
    toAccountLabel: input.to.accountLabel ?? null,
    fromModel: input.from?.model ?? null,
    toModel: input.to.model,
    effort,
    switchedAt,
    until,
    reason: input.code,
    providerError,
    window,
  };

  return { reserve, rotation };
}

/**
 * True when the primary account's blocked window has elapsed and the agent should return to its
 * primary account (#715).
 */
export function shouldReturnToPrimary(
  reserve: Pick<AgentReserveState, "until"> | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!reserve?.until) return false;
  const untilMs = Date.parse(reserve.until);
  return Number.isFinite(untilMs) && nowMs >= untilMs;
}

/**
 * Pick the next eligible reserve (up to 4 reserves, skipping disabled/restricted/exhausted
 * accounts) and build the persisted reserve state, clean rotation record (no tokens/secrets), and
 * single-line conversation notice (#715).
 */
export function selectNextReserveAndBuildState(input: {
  from: {
    provider?: string;
    model?: string | null;
    accountId?: string | null;
    accountLabel?: string | null;
    effort?: string | null;
  } | null;
  reserves: readonly (ReserveCandidate & {
    enabled?: boolean;
    status?: RoutableAccountCandidate["status"];
    windows?: RoutableAccountCandidate["windows"];
  })[];
  code: string;
  refusal?: {
    message?: string;
    providerName?: string;
    resetsAtMs?: number;
  };
  primaryQuotaSnapshot?: unknown;
  nowMs?: number;
  locale?: "pt-BR" | "en";
}): {
  reserve: AgentReserveState;
  rotation: RotationRecord;
  notice: string;
} | null {
  const bounded = input.reserves.slice(0, MAX_RESERVES);
  const next = bounded.find((candidate) =>
    isAccountEligibleForRouting({
      enabled: candidate.enabled ?? true,
      status: candidate.status ?? "ok",
      windows: candidate.windows,
    }),
  );
  if (!next) return null;
  const built = buildReserveState({
    from: input.from,
    to: next,
    code: input.code,
    refusal: input.refusal,
    primaryQuotaSnapshot: input.primaryQuotaSnapshot,
    nowMs: input.nowMs,
  });
  const notice = formatReserveSwitchNotice({
    fromAccountLabel:
      input.from?.accountLabel ?? input.from?.provider ?? "conta principal",
    toAccountLabel: next.accountLabel ?? next.label ?? next.provider,
    locale: input.locale ?? "pt-BR",
  });
  return { ...built, notice };
}

/**
 * Choose which account should handle the next turn according to the agent's rotation mode (#715):
 * - Disabled (`enabled: false`), restricted, paused, or 100%-exhausted accounts are NEVER chosen.
 * - In `"pace"` mode, delegates to `pickAccountByPace` (most headroom per remaining day).
 * - In `"none"` / `"priority"` mode, picks the first eligible account by ascending `priority`.
 */
export function selectAccountForTurn<
  T extends RoutableAccountCandidate,
>(input: {
  rotation: "none" | "priority" | "pace" | undefined;
  candidates: readonly T[];
  nowMs?: number;
}): T | null {
  const eligible = input.candidates.filter((c) =>
    isAccountEligibleForRouting(c),
  );
  if (eligible.length === 0) return null;
  if (input.rotation === "pace") {
    return pickAccountByPace(eligible, input.nowMs ?? Date.now());
  }
  return [...eligible].sort((a, b) => a.priority - b.priority)[0] ?? null;
}
