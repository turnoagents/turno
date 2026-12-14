import {
  type PlanQuota,
  type PlanQuotaWindow,
  planQuotas,
  type UsageEnvelope,
} from "./model";

/**
 * Projects whether the user's connected subscription accounts have enough quota
 * to last until their next renewal, using only the quota windows already
 * returned by the server (`usedPercent`, `resetAt`, window key).
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Standard duration of each known subscription quota window. */
const WINDOW_DURATION_MS: Record<PlanQuotaWindow["key"], number | null> = {
  session: 5 * HOUR_MS,
  week: 7 * DAY_MS,
  week_model: 7 * DAY_MS,
  month: 30 * DAY_MS,
  other: null,
};

const ACCOUNT_PROVIDER_LABEL: Record<string, string> = {
  "openai-codex": "ChatGPT",
  "openai-api": "OpenAI API",
  "openai.responses": "ChatGPT",
  openai: "ChatGPT",
  anthropic: "Claude",
  "xai-oauth": "xAI",
  xai: "xAI",
  openrouter: "OpenRouter",
  deepseek: "DeepSeek",
  "opencode-go": "OpenCode Go",
  gemini: "Gemini",
};

export type QuotaForecast =
  | {
      status: "short";
      accountLabel: string;
      provider: string;
      windowKey: PlanQuotaWindow["key"];
      usedPercent: number;
      exhausted: boolean;
      projectedHitAt: string;
      resetAt: string | null;
    }
  | {
      status: "ok";
      accountLabel: string;
      provider: string;
      windowKey: PlanQuotaWindow["key"];
      usedPercent: number;
      resetAt: string;
    }
  | {
      status: "no_reset";
      accountLabel: string;
      provider: string;
    }
  | {
      status: "insufficient_history";
      accountLabel: string;
      provider: string;
    };

type QuotaSubject = {
  label: string;
  provider: string;
  windows: PlanQuotaWindow[];
};

function labelForQuota(
  quota: PlanQuota,
  fallbackLabel?: string | null,
): string {
  const explicit =
    fallbackLabel?.trim() || quota.label?.trim() || quota.account?.trim();
  if (explicit) return explicit;
  return ACCOUNT_PROVIDER_LABEL[quota.provider] ?? quota.provider;
}

function collectQuotaSubjects(envelope: UsageEnvelope): QuotaSubject[] {
  const subjects: QuotaSubject[] = [];
  const seenIds = new Set<string>();

  for (const account of envelope.accounts ?? []) {
    if (!account.quota) continue;
    const id = account.quota.accountId ?? account.accountId;
    if (id) seenIds.add(id);
    subjects.push({
      label: labelForQuota(account.quota, account.label),
      provider: account.quota.provider || account.provider,
      windows: account.quota.windows ?? [],
    });
  }

  for (const quota of planQuotas(envelope)) {
    if (quota.accountId && seenIds.has(quota.accountId)) continue;
    if (quota.accountId) seenIds.add(quota.accountId);
    subjects.push({
      label: labelForQuota(quota),
      provider: quota.provider,
      windows: quota.windows ?? [],
    });
  }

  return subjects;
}

/**
 * Computes a single honest verdict for the top of the Usage page:
 * - `"short"`: at least one account window is already full or projected to hit 100% before `resetAt`.
 * - `"ok"`: every evaluable window is on track to last until `resetAt`.
 * - `"no_reset"`: usage is known, but the provider did not inform `resetAt`.
 * - `"insufficient_history"`: too little usage or elapsed time in the window to project reliably.
 * - `null`: no subscription quota windows are present in the envelope.
 */
export function forecastQuotaDuration(
  envelope: UsageEnvelope,
  now: number = Date.now(),
): QuotaForecast | null {
  const subjects = collectQuotaSubjects(envelope);
  if (subjects.length === 0) return null;

  let soonestShort:
    | (Extract<QuotaForecast, { status: "short" }> & { hitMs: number })
    | null = null;
  let tightestOk: Extract<QuotaForecast, { status: "ok" }> | null = null;
  let missingReset: Extract<QuotaForecast, { status: "no_reset" }> | null =
    null;
  let insufficient: Extract<
    QuotaForecast,
    { status: "insufficient_history" }
  > | null = null;

  for (const subject of subjects) {
    for (const window of subject.windows) {
      const used = window.usedPercent;
      if (used === null || !Number.isFinite(used)) continue;

      const resetMs = window.resetAt ? Date.parse(window.resetAt) : Number.NaN;
      const validReset = Number.isFinite(resetMs) && resetMs > now;

      if (used >= 100) {
        if (!soonestShort || now < soonestShort.hitMs) {
          soonestShort = {
            status: "short",
            accountLabel: subject.label,
            provider: subject.provider,
            windowKey: window.key,
            usedPercent: Math.min(100, used),
            exhausted: true,
            projectedHitAt: new Date(now).toISOString(),
            resetAt: validReset ? new Date(resetMs).toISOString() : null,
            hitMs: now,
          };
        }
        continue;
      }

      if (!validReset) {
        missingReset ??= {
          status: "no_reset",
          accountLabel: subject.label,
          provider: subject.provider,
        };
        continue;
      }

      const durationMs = WINDOW_DURATION_MS[window.key];
      if (!durationMs) {
        insufficient ??= {
          status: "insufficient_history",
          accountLabel: subject.label,
          provider: subject.provider,
        };
        continue;
      }

      const remainingMs = resetMs - now;
      const elapsedMs = durationMs - remainingMs;
      const minElapsedMs = Math.min(durationMs * 0.05, 2 * HOUR_MS);

      if (used <= 0 || elapsedMs < minElapsedMs) {
        insufficient ??= {
          status: "insufficient_history",
          accountLabel: subject.label,
          provider: subject.provider,
        };
        continue;
      }

      const ratePerMs = used / elapsedMs;
      const msToFull = (100 - used) / ratePerMs;
      const projectedHitMs = now + msToFull;

      if (projectedHitMs < resetMs) {
        if (!soonestShort || projectedHitMs < soonestShort.hitMs) {
          soonestShort = {
            status: "short",
            accountLabel: subject.label,
            provider: subject.provider,
            windowKey: window.key,
            usedPercent: used,
            exhausted: false,
            projectedHitAt: new Date(projectedHitMs).toISOString(),
            resetAt: new Date(resetMs).toISOString(),
            hitMs: projectedHitMs,
          };
        }
      } else if (!tightestOk || used > tightestOk.usedPercent) {
        tightestOk = {
          status: "ok",
          accountLabel: subject.label,
          provider: subject.provider,
          windowKey: window.key,
          usedPercent: used,
          resetAt: new Date(resetMs).toISOString(),
        };
      }
    }
  }

  if (soonestShort) {
    const { hitMs: _hitMs, ...forecast } = soonestShort;
    return forecast;
  }
  if (tightestOk) return tightestOk;
  if (missingReset) return missingReset;
  if (insufficient) return insufficient;
  return null;
}

/** Formats an ISO timestamp for the verdict card (weekday + short time). */
export function formatForecastMoment(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}
