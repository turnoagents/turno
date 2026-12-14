/**
 * Shared types and pure guardrails for Hermes v1.0.0 compaction fixes (#252).
 *
 * Covers:
 * 1. All summary routes failing (HTTP 500, Hermes #166401): exponential backoff, zero history loss.
 * 2. Provider `prompt_tokens` diverging far above local estimate (Hermes #166390): recalibration
 *    and stop after 1 ineffective compaction attempt (`would_grow` / `blocked:ineffective`).
 * 3. Multi-paragraph assistant replies with tool calls in the middle (Hermes #166356): no doubled
 *    lines and anchor paragraph preserved verbatim.
 * 4. Pruning old tool outputs in the model-bound context (Hermes #156455 / #157395 / #165634):
 *    compact marker preserving exit codes and `file_path` while leaving stored history untouched.
 */

export const COMPACTION_RETRY_BASE_MS = 30_000;
export const COMPACTION_RETRY_MAX_MS = 15 * 60_000;
export const COMPACTION_MAX_INEFFECTIVE_ATTEMPTS = 1;
export const DEFAULT_KEEP_RECENT_TOOL_RESULTS = 4;
export const DEFAULT_TOOL_PRUNE_MIN_CHARS = 600;

export type CompactionRetryState = {
  consecutiveFailures: number;
  nextRetryAtMs: number;
  ineffectiveAttempts: number;
  calibrationFactor: number;
  blockedReason: string | null;
};

export const INITIAL_COMPACTION_RETRY_STATE: CompactionRetryState = {
  consecutiveFailures: 0,
  nextRetryAtMs: 0,
  ineffectiveAttempts: 0,
  calibrationFactor: 1,
  blockedReason: null,
};

export function nextCompactionBackoffMs(consecutiveFailures: number): number {
  const step = Math.max(0, Math.floor(consecutiveFailures) - 1);
  return Math.min(
    COMPACTION_RETRY_MAX_MS,
    COMPACTION_RETRY_BASE_MS * 2 ** step,
  );
}

export function recalibrateContextEstimate(input: {
  localEstimate: number;
  providerPromptTokens: number;
}): {
  calibratedTokens: number;
  factor: number;
  diverged: boolean;
} {
  const provider = Number.isFinite(input.providerPromptTokens)
    ? Math.max(0, Math.round(input.providerPromptTokens))
    : 0;
  if (!Number.isFinite(input.localEstimate) || input.localEstimate <= 0) {
    return { calibratedTokens: provider, factor: 1, diverged: false };
  }
  const local = Math.max(1, Math.round(input.localEstimate));
  if (provider <= local) {
    return { calibratedTokens: local, factor: 1, diverged: false };
  }
  const factor = Number((provider / local).toFixed(3));
  return {
    calibratedTokens: provider,
    factor,
    diverged: factor >= 1.5,
  };
}

export function evaluateCompactionProgress(input: {
  beforeTokens: number;
  afterTokens: number;
  ineffectiveAttempts: number;
  minReductionRatio?: number;
}): {
  effective: boolean;
  shouldStop: boolean;
  ineffectiveAttempts: number;
  reason: "ok" | "would_grow" | "blocked:ineffective";
} {
  const minRatio = input.minReductionRatio ?? 0.05;
  const gained = input.beforeTokens - input.afterTokens;
  const ratio = input.beforeTokens > 0 ? gained / input.beforeTokens : 0;

  if (input.afterTokens >= input.beforeTokens) {
    const next = input.ineffectiveAttempts + 1;
    return {
      effective: false,
      shouldStop: next >= COMPACTION_MAX_INEFFECTIVE_ATTEMPTS,
      ineffectiveAttempts: next,
      reason: "would_grow",
    };
  }
  if (ratio < minRatio) {
    const next = input.ineffectiveAttempts + 1;
    return {
      effective: false,
      shouldStop: next >= COMPACTION_MAX_INEFFECTIVE_ATTEMPTS,
      ineffectiveAttempts: next,
      reason: "blocked:ineffective",
    };
  }
  return {
    effective: true,
    shouldStop: false,
    ineffectiveAttempts: 0,
    reason: "ok",
  };
}
