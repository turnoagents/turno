/**
 * Plan quota per account: the windows a provider reports for an account (session, week, month),
 * read from inside that account's own Hermes profile, BY ACCOUNT ID
 * (hermes-account-usage.py). The platform keeps only the last answer per account and never reads
 * the credential.
 *
 * The id matters: one person may hold two accounts with one provider, and a provider-wide read
 * answers for whichever credential the pool selects. Both rows then showed the same quota, once
 * each, for one account. See the helper's docstring.
 */

/**
 * The providers whose plan usage can be read, and the account kind each one belongs to.
 *
 * CommandCode is here twice because a key can be added under either provider name, and both are the
 * same service: the helper reads the CLI's own `/alpha/...` endpoints from inside that account's
 * profile. See `hermes-account-usage.py` and `hermes-account-usage.test.py`.
 */
export const QUOTA_PROVIDERS = [
  "openai-codex",
  "opencode-go",
  "commandcode",
  "commandcode-anthropic",
] as const;

export function supportsPlanQuota(provider: string): boolean {
  return (QUOTA_PROVIDERS as readonly string[]).includes(provider);
}

/**
 * How long a held quota answer is served without a new read (#559).
 *
 * It was five minutes while the first read waited 12–20 s. A minute is the screen's rhythm now
 * that the read happens behind the answer: the person sees the last window at once and the next
 * one replaces it when the provider answers.
 */
export const QUOTA_MIN_INTERVAL_MS = 60_000;

export const WINDOW_KEYS = [
  "session",
  "week",
  "week_model",
  "month",
  "other",
] as const;
export type WindowKey = (typeof WINDOW_KEYS)[number];

export type QuotaWindow = {
  key: WindowKey;
  usedPercent: number | null;
  resetAt: string | null;
  scope: "account" | "model";
};

export type QuotaSnapshot = {
  provider: string;
  plan: string | null;
  source: string;
  fetchedAt: string;
  windows: QuotaWindow[];
  unavailableReason: string | null;
};

const SAFE_TEXT = /^[A-Za-z0-9_.:+ -]{1,80}$/;

/**
 * Accepts one helper answer and returns a snapshot, or null when the line is not the helper's
 * protocol. Only the fields below survive; anything else the helper printed is dropped.
 */
export function parseQuotaLine(
  line: string,
  nowIso: string,
): QuotaSnapshot | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const answer = value as Record<string, unknown>;
  if (answer.ok === false) {
    const reason =
      typeof answer.unavailableReason === "string" &&
      SAFE_TEXT.test(answer.unavailableReason)
        ? answer.unavailableReason
        : "unavailable";
    return {
      provider: "",
      plan: null,
      source: "",
      fetchedAt: nowIso,
      windows: [],
      unavailableReason: reason,
    };
  }
  if (answer.ok !== true || typeof answer.provider !== "string") return null;
  const windows: QuotaWindow[] = [];
  if (Array.isArray(answer.windows)) {
    for (const item of answer.windows.slice(0, 12)) {
      if (!item || typeof item !== "object") continue;
      const window = item as Record<string, unknown>;
      const key = (WINDOW_KEYS as readonly string[]).includes(
        String(window.key),
      )
        ? (window.key as WindowKey)
        : "other";
      const used =
        typeof window.usedPercent === "number" &&
        Number.isFinite(window.usedPercent)
          ? Math.min(Math.max(window.usedPercent, 0), 1000)
          : null;
      const resetAt =
        typeof window.resetAt === "string" &&
        !Number.isNaN(Date.parse(window.resetAt))
          ? new Date(window.resetAt).toISOString()
          : null;
      windows.push({
        key,
        usedPercent: used,
        resetAt,
        scope: window.scope === "model" ? "model" : "account",
      });
    }
  }
  const fetchedAt =
    typeof answer.fetchedAt === "string" &&
    !Number.isNaN(Date.parse(answer.fetchedAt))
      ? new Date(answer.fetchedAt).toISOString()
      : nowIso;
  return {
    provider: answer.provider,
    plan:
      typeof answer.plan === "string" && SAFE_TEXT.test(answer.plan)
        ? answer.plan
        : null,
    source:
      typeof answer.source === "string" && SAFE_TEXT.test(answer.source)
        ? answer.source
        : "",
    fetchedAt,
    windows,
    unavailableReason: null,
  };
}

/** True when the stored answer is recent enough that a new read would be wasted. */
export function quotaIsFresh(
  fetchedAtIso: string | null,
  nowMs: number,
): boolean {
  if (!fetchedAtIso) return false;
  const fetched = Date.parse(fetchedAtIso);
  return !Number.isNaN(fetched) && nowMs - fetched < QUOTA_MIN_INTERVAL_MS;
}

export type PlanQuotaEntry = {
  accountId: string;
  provider: string;
  vendor: string;
  label: string;
  plan: string | null;
  windows: QuotaWindow[];
  fetchedAt: string | null;
  unavailableReason: string | null;
};

/**
 * The plan quota of each account that has one, for the usage screens. An account whose provider
 * has no plan quota is left out; an account never read says so with `unavailableReason`.
 */
export function planQuotaFor(
  rows: Array<{
    id: string;
    provider: string;
    vendor: string;
    label: string;
    quotaSnapshot: QuotaSnapshot | null;
    quotaFetchedAt: string | null;
  }>,
): PlanQuotaEntry[] {
  return rows
    .filter((row) => supportsPlanQuota(row.provider))
    .map((row) => {
      const snapshot = row.quotaSnapshot;
      return {
        accountId: row.id,
        provider: row.provider,
        vendor: row.vendor,
        label: row.label,
        plan: snapshot?.plan ?? null,
        windows: snapshot?.windows ?? [],
        fetchedAt: row.quotaFetchedAt,
        unavailableReason: snapshot
          ? snapshot.unavailableReason
          : "not_read_yet",
      };
    });
}

/** The blocking window and the instant it resets, from the last quota snapshot (#609). */
export type QuotaReset = { at: number; window: WindowKey };

/**
 * The window that refused the account, from the last quota snapshot (#609). The most-used window
 * that still has a future reset is the one that refused it; the provider's own `resetsAtMs` wins
 * when the refusal carried one, and this still names the window for the record.
 */
export function quotaReset(
  snapshot: unknown,
  nowMs = Date.now(),
): QuotaReset | undefined {
  if (!snapshot || typeof snapshot !== "object") return undefined;
  const windows = (snapshot as { windows?: unknown }).windows;
  if (!Array.isArray(windows)) return undefined;
  const future = windows
    .filter(
      (
        window,
      ): window is {
        key?: unknown;
        resetAt?: unknown;
        usedPercent?: unknown;
      } => Boolean(window && typeof window === "object"),
    )
    .map((window) => ({
      used: typeof window.usedPercent === "number" ? window.usedPercent : -1,
      at:
        typeof window.resetAt === "string"
          ? Date.parse(window.resetAt)
          : Number.NaN,
      window: window.key,
    }))
    .filter(
      (window): window is typeof window & { at: number; window: WindowKey } =>
        Number.isFinite(window.at) &&
        window.at > nowMs &&
        (window.window === "session" ||
          window.window === "week" ||
          window.window === "month"),
    )
    .sort((a, b) => b.used - a.used);
  const first = future[0];
  return first ? { at: first.at, window: first.window } : undefined;
}
