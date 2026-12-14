import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { sanitizeProviderError } from "../agents/reserve-lifecycle";

/**
 * Reading a Hermes credential pool in TypeScript, without starting Python (#415, round 3).
 *
 * Rate-limit classification and reset-hint parsing adapted from NousResearch/hermes-agent
 * (MIT, PR #163439: `agent/credential_pool.py`, `agent/credential_pool_errors.py`,
 * `agent/error_classifier.py`, `agent/provider_error_resets.py`, `agent/retry_utils.py`).
 *
 * WHY THIS EXISTS. `GET /api/me/model-accounts` spent ~2.7 s on a CAX11 to answer with one account.
 * The time is not our code: measured inside that container, `from agent.credential_pool import
 * load_pool` alone is **1189 ms**, and the rest of the helper's import and work complete the 2.7 s.
 * Nothing done with the call structure removes it — the pool is a small JSON file, and the only
 * reason Python was involved is that Hermes owns the format.
 *
 * WHAT IT READS. `$HERMES_HOME/auth.json` → `credential_pool.<provider>` is a list of entries, and
 * `$HERMES_HOME/config.yaml` → `credential_pool_strategies.<provider>` is the selection strategy.
 * The shape of the ANSWER is `PoolResult`, the same one the helper prints, so the route cannot tell
 * the two apart.
 *
 * WHAT IT REFUSES. Anything it does not recognise — a missing file, a pool that is not a list, an
 * entry without an id, a strategy outside the known set — is `null`, and the caller falls back to
 * the Python helper for that request. A format drift must cost a slower screen, never a wrong one
 * or an empty one. `test/hermes-pool-contract.test.ts` holds the two readers together against
 * fixtures produced BY Hermes, which is what turns a silent drift into a failing test.
 *
 * WHAT IT DOES NOT DO. It never writes. Login, removal, strategy changes and everything that
 * mutates a pool stay on the helper. Reading a file somebody else owns is a much smaller promise
 * than writing one.
 */

/**
 * Classification of why an exhausted account is paused (#690):
 * - `transient`: short burst/throttle with no declared reset (30 s → 2 min → 5 min)
 * - `window`: provider declared an explicit reset time (header, field, or error text)
 * - `quota`: spent allowance / billing / quota exhaustion with no declared reset (1 h)
 */
export type PauseReason = "transient" | "window" | "quota";

export type HeaderBag =
  | Record<string, string | number | null | undefined>
  | Headers;

/** One account, as `PoolResult.accounts` carries it. */
export type PooledAccount = {
  id: string;
  provider: string;
  label: string;
  type: string;
  priority: number;
  status: string;
  pausedUntil: number | null;
  pauseReason: PauseReason | null;
  lastErrorCode: number | null;
  lastErrorMessage: string | null;
  enabled: boolean;
  modelCooldowns: Record<string, number>;
};

/** The answer `list` prints, and the shape the route consumes. */
export type PoolSnapshot = {
  accounts: PooledAccount[];
  strategy: string;
  createdId: string | null;
};

const STRATEGIES = new Set(["fill_first", "round_robin", "least_used"]);
const STRATEGY_FILL_FIRST = "fill_first";

/* The cooldown clock, matching Hermes' `agent/credential_pool.py` and
 * `agent/credential_pool_errors.py` (PR #163439): `_exhausted_until`, `_exhausted_ttl` and
 * `bench_kind`. */
const STATUS_EXHAUSTED = "exhausted";
const EXHAUSTED_TTL_401_SECONDS = 5 * 60;
const EXHAUSTED_TTL_QUOTA_SECONDS = 60 * 60;
const EXHAUSTED_TTL_DEFAULT_SECONDS = 60 * 60;
const EXHAUSTED_TTL_SOLE_CREDENTIAL_SECONDS = 60;
const FAILURE_REASON_BILLING = "billing";
const FAILURE_REASON_BILLING_UNVERIFIED = "billing_unverified";
const FAILURE_REASON_USAGE_WINDOW = "usage_window";
const THROTTLE_FAILURE_REASONS = new Set(["rate_limit", "overloaded"]);

/** Backoff steps for consecutive transient 429s on the same credential: 30 s, 2 min, 5 min. */
export const TRANSIENT_BACKOFF_SECONDS = [30, 2 * 60, 5 * 60] as const;

/** A credential quiet for 15 minutes restarts the transient backoff at 30 s. */
export const TRANSIENT_STREAK_RESET_SECONDS = 15 * 60;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A timestamp Hermes stores as epoch seconds, epoch milliseconds or an ISO string. */
function absoluteTime(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    // Seconds vs milliseconds: Hermes writes epoch seconds, but a millisecond value is ~1000x.
    return value > 1e12 ? Math.floor(value / 1000) : value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const trimmed = value.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const numeric = Number(trimmed);
      if (Number.isFinite(numeric)) {
        return numeric > 1e12 ? Math.floor(numeric / 1000) : numeric;
      }
    }
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : Math.floor(parsed / 1000);
  }
  return null;
}

/** Bench length in seconds for the 1-based `strikes`-th consecutive transient throttle. */
export function transientCooldownSeconds(strikes: unknown): number {
  const step =
    typeof strikes === "number" && Number.isInteger(strikes) && strikes > 0
      ? strikes
      : 1;
  return (
    TRANSIENT_BACKOFF_SECONDS[
      Math.min(step, TRANSIENT_BACKOFF_SECONDS.length) - 1
    ] ?? TRANSIENT_BACKOFF_SECONDS[0]
  );
}

/** Next 1-based strike count for a transient throttle, resetting after 15 quiet minutes. */
export function nextTransientStrike(
  lastAt: number | null | undefined,
  strikes: number | null | undefined,
  nowSeconds: number,
): number {
  if (
    typeof lastAt !== "number" ||
    !Number.isFinite(lastAt) ||
    typeof strikes !== "number" ||
    !Number.isInteger(strikes) ||
    strikes <= 0 ||
    nowSeconds - lastAt > TRANSIENT_STREAK_RESET_SECONDS
  ) {
    return 1;
  }
  return strikes + 1;
}

const OVERLOADED_PATTERNS = [
  "overloaded",
  "overloaded_error",
  "service unavailable",
  "temporarily overloaded",
  "high demand",
  "at capacity",
  "1305",
];

const ACCOUNT_WALL_PATTERNS = [
  "usage_limit_reached",
  "insufficient_quota",
  "insufficient credits",
  "insufficient balance",
  "credit balance",
  "out of credits",
  "billing_not_active",
  "spending limit",
  "spend limit",
  "hard limit",
  "monthly limit",
  "budget exceeded",
  "exceeded your current quota",
  "plan limit",
  "plan sharing limit",
  "drip mode",
  "1 request every",
];

const USAGE_LIMIT_PATTERNS = [
  "usage limit",
  "quota",
  "allowance",
  "limit reached",
  "limit exceeded",
  "daily limit",
  "weekly limit",
  "credits",
];

const RATE_LIMIT_PATTERNS = [
  "rate limit",
  "rate_limit",
  "too many requests",
  "requests per",
  "per minute",
  "per min",
  "per second",
  "tokens per min",
  "tokens per minute",
  "throttl",
  "resource has been exhausted",
  "resource_exhausted",
];

const RATE_WORD_RE = /\brate\b/;

/**
 * Whether provider error text names a spent allowance (usage, credits, quota, spend) rather than
 * a momentary burst throttle. An overload or explicit rate-limit / per-minute wording (including
 * Google's "Quota exceeded for quota metric '... requests per minute'") is treated as transient,
 * while hard billing / insufficient_quota walls remain quota.
 */
export function namesQuotaExhaustion(text: string): boolean {
  const msg = (text || "").toLowerCase();
  if (!msg || OVERLOADED_PATTERNS.some((pattern) => msg.includes(pattern))) {
    return false;
  }
  if (ACCOUNT_WALL_PATTERNS.some((pattern) => msg.includes(pattern))) {
    return true;
  }
  if (
    RATE_WORD_RE.test(msg) ||
    RATE_LIMIT_PATTERNS.some((pattern) => msg.includes(pattern))
  ) {
    return false;
  }
  return USAGE_LIMIT_PATTERNS.some((pattern) => msg.includes(pattern));
}

function readHeader(
  headers: HeaderBag | null | undefined,
  name: string,
): string | null {
  if (!headers) return null;
  const target = name.toLowerCase();
  if (headers instanceof Headers) {
    const value = headers.get(target);
    return value !== null && value.trim() !== "" ? value.trim() : null;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue;
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
  }
  return null;
}

const DURATION_COMPONENT_RE = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
const DURATION_UNIT_SECONDS: Record<string, number> = {
  h: 3600,
  m: 60,
  s: 1,
  ms: 0.001,
};

function parseDurationStringSeconds(rawText: string): number | null {
  const raw = rawText.trim().toLowerCase();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  let matched = "";
  let total = 0;
  for (const m of raw.matchAll(DURATION_COMPONENT_RE)) {
    matched += m[0];
    const unit = m[2];
    const factor = unit ? DURATION_UNIT_SECONDS[unit] : undefined;
    if (factor === undefined) return null;
    total += Number(m[1]) * factor;
  }
  if (!matched || matched !== raw || !(total > 0)) return null;
  return total;
}

const VENDOR_RESET_HEADERS = [
  "x-ratelimit-reset-requests",
  "x-ratelimit-reset-tokens",
  "anthropic-ratelimit-requests-reset",
  "anthropic-ratelimit-tokens-reset",
] as const;

const UNIFIED_STATUS_HEADER = "anthropic-ratelimit-unified-status";
const UNIFIED_RESET_HEADERS = [
  "anthropic-ratelimit-unified-5h-reset",
  "anthropic-ratelimit-unified-7d-reset",
] as const;

const QUOTA_RESET_DELAY_RE = /quotaResetDelay[:\s"]+(\d+(?:\.\d+)?)(ms|s)/gi;
const RETRY_DELAY_FIELD_RE = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)(ms|s)"/gi;
const RETRY_AFTER_SECONDS_RE =
  /retry\s+(?:after\s+)?(\d+(?:\.\d+)?)\s*(?:sec|secs|seconds|s\b)/gi;
const RESETS_IN_SECONDS_FIELD_RE =
  /['"]?resets_in_seconds['"]?\s*[:=]\s*(\d+(?:\.\d+)?)/gi;
const RESETS_IN_RE =
  /(?:resets?|try\s+again|retry|available(?:\s+again)?)\s+(?:in|after)\s+(?:(\d+(?:\.\d+)?)\s*(?:d|day|days)(?![a-z])\s*,?\s*)?(?:(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)(?![a-z])\s*,?\s*)?(?:(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)(?![a-z])\s*,?\s*)?(?:(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)(?![a-z]))?(?:(\d+(?:\.\d+)?)\s*(?:ms|msec|milliseconds)(?![a-z]))?/gi;
const RESETS_AT_RE =
  /(?:resets?|try\s+again|retry|available(?:\s+again)?)\s+(?:at|on)\s+(?:(\d{4}-\d{2}-\d{2}[t ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?)|(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?:\s*\(?(utc|gmt|z)\)?)?)(?![\d:])/gi;

function parseRetryAfterHeader(raw: string, nowSeconds: number): number | null {
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const seconds = Number(raw);
    return Number.isFinite(seconds) && seconds > 0
      ? nowSeconds + seconds
      : null;
  }
  const parsedMs = Date.parse(raw);
  if (Number.isNaN(parsedMs)) return null;
  const ts = Math.floor(parsedMs / 1000);
  return ts > nowSeconds ? ts : null;
}

function parseRateLimitResetHeader(
  raw: string,
  nowSeconds: number,
): number | null {
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    if (n > 1e12) {
      const ts = Math.floor(n / 1000);
      return ts > nowSeconds ? ts : null;
    }
    if (n >= 1e9) {
      return n > nowSeconds ? n : null;
    }
    return nowSeconds + n;
  }
  const ts = absoluteTime(raw);
  return ts !== null && ts > nowSeconds ? ts : null;
}

function parseClockReset(
  match: RegExpMatchArray,
  nowSeconds: number,
): number | null {
  const iso = match[1];
  const hourStr = match[2];
  const minuteStr = match[3];
  const meridiem = match[4];
  const utc = match[5];
  if (iso) {
    const normalized = iso.replace(" ", "T");
    const parsedMs = Date.parse(normalized);
    if (Number.isNaN(parsedMs)) return null;
    const ts = parsedMs / 1000;
    return ts > nowSeconds ? ts : null;
  }
  if (!hourStr) return null;
  // A bare number with neither minutes nor am/pm ("resets at 5 requests") is not a clock time.
  if (minuteStr === undefined && meridiem === undefined) return null;
  let hour = Number(hourStr);
  const minute = minuteStr !== undefined ? Number(minuteStr) : 0;
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem.toLowerCase().startsWith("p") ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return null;

  const nowDate = new Date(nowSeconds * 1000);
  let targetMs: number;
  if (utc) {
    targetMs = Date.UTC(
      nowDate.getUTCFullYear(),
      nowDate.getUTCMonth(),
      nowDate.getUTCDate(),
      hour,
      minute,
      0,
      0,
    );
  } else {
    targetMs = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate(),
      hour,
      minute,
      0,
      0,
    ).getTime();
  }
  let targetSeconds = targetMs / 1000;
  if (targetSeconds <= nowSeconds) {
    targetSeconds += 86_400;
  }
  return targetSeconds;
}

/**
 * Pure parser for a provider-declared rate-limit reset time (epoch seconds), from HTTP headers
 * and/or error text, with an injected clock (`nowSeconds`).
 *
 * Precedence matches Hermes PR #163439:
 * 1. `Retry-After` header
 * 2. `X-RateLimit-Reset` header
 * 3. Vendor bucket headers (`x-ratelimit-reset-*`, `anthropic-ratelimit-*-reset`)
 * 4. Anthropic unified 5h/7d reset headers (only when `anthropic-ratelimit-unified-status` is
 *    `blocked` or `rejected`; ignored when `allowed`)
 * 5. Error text (`quotaResetDelay`, `retry after Ns`, `resets_in_seconds`, `resets/try again/retry
 *    in ...`, `resets at <clock or ISO>`)
 */
export function parseDeclaredReset(
  text?: string | null,
  headers?: HeaderBag | null,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): number | null {
  if (headers) {
    const retryAfter = readHeader(headers, "retry-after");
    if (retryAfter !== null) {
      const until = parseRetryAfterHeader(retryAfter, nowSeconds);
      if (until !== null) return until;
    }

    const rateLimitReset = readHeader(headers, "x-ratelimit-reset");
    if (rateLimitReset !== null) {
      const until = parseRateLimitResetHeader(rateLimitReset, nowSeconds);
      if (until !== null) return until;
    }

    for (const name of VENDOR_RESET_HEADERS) {
      const value = readHeader(headers, name);
      if (value === null) continue;
      const seconds = parseDurationStringSeconds(value);
      if (seconds !== null) return nowSeconds + seconds;
      const abs = absoluteTime(value);
      if (abs !== null && abs > nowSeconds) return abs;
    }

    const unifiedStatus = readHeader(
      headers,
      UNIFIED_STATUS_HEADER,
    )?.toLowerCase();
    if (unifiedStatus === "blocked" || unifiedStatus === "rejected") {
      const future: number[] = [];
      for (const name of UNIFIED_RESET_HEADERS) {
        const value = readHeader(headers, name);
        if (value === null) continue;
        const abs = absoluteTime(value);
        if (abs !== null && abs > nowSeconds) future.push(abs);
      }
      if (future.length > 0) return Math.min(...future);
    }
  }

  if (!text?.trim()) return null;

  for (const m of text.matchAll(QUOTA_RESET_DELAY_RE)) {
    const amount = Number(m[1]);
    const unit = m[2]?.toLowerCase();
    if (Number.isFinite(amount) && amount > 0) {
      return nowSeconds + (unit === "ms" ? amount / 1000 : amount);
    }
  }

  for (const m of text.matchAll(RETRY_DELAY_FIELD_RE)) {
    const amount = Number(m[1]);
    const unit = m[2]?.toLowerCase();
    if (Number.isFinite(amount) && amount > 0) {
      return nowSeconds + (unit === "ms" ? amount / 1000 : amount);
    }
  }

  for (const m of text.matchAll(RETRY_AFTER_SECONDS_RE)) {
    const seconds = Number(m[1]);
    if (Number.isFinite(seconds) && seconds > 0) return nowSeconds + seconds;
  }

  for (const m of text.matchAll(RESETS_IN_SECONDS_FIELD_RE)) {
    const seconds = Number(m[1]);
    if (Number.isFinite(seconds) && seconds > 0) return nowSeconds + seconds;
  }

  for (const m of text.matchAll(RESETS_IN_RE)) {
    if (
      m[1] === undefined &&
      m[2] === undefined &&
      m[3] === undefined &&
      m[4] === undefined &&
      m[5] === undefined
    ) {
      continue;
    }
    const days = Number(m[1] ?? 0);
    const hours = Number(m[2] ?? 0);
    const minutes = Number(m[3] ?? 0);
    const seconds = Number(m[4] ?? 0);
    const millis = Number(m[5] ?? 0);
    const total =
      days * 86_400 + hours * 3600 + minutes * 60 + seconds + millis / 1000;
    if (Number.isFinite(total) && total > 0) return nowSeconds + total;
  }

  for (const m of text.matchAll(RESETS_AT_RE)) {
    const until = parseClockReset(m, nowSeconds);
    if (until !== null) return until;
  }

  return null;
}

export function cooldownSeconds(
  errorCode: number | null,
  soleCredential: boolean,
  failureReason: string | null,
  pauseReason: PauseReason | null = null,
  transientStrikes: unknown = null,
): number {
  if (errorCode === 401) return EXHAUSTED_TTL_401_SECONDS;
  if (pauseReason === "transient") {
    const brief = transientCooldownSeconds(transientStrikes);
    return soleCredential
      ? Math.min(brief, EXHAUSTED_TTL_SOLE_CREDENTIAL_SECONDS)
      : brief;
  }
  const base =
    errorCode === 429 || pauseReason === "quota"
      ? EXHAUSTED_TTL_QUOTA_SECONDS
      : EXHAUSTED_TTL_DEFAULT_SECONDS;
  if (
    failureReason === FAILURE_REASON_BILLING_UNVERIFIED &&
    errorCode !== 402
  ) {
    return Math.min(base, EXHAUSTED_TTL_SOLE_CREDENTIAL_SECONDS);
  }
  const billing = errorCode === 402 || failureReason === FAILURE_REASON_BILLING;
  if (soleCredential && !billing) {
    return Math.min(base, EXHAUSTED_TTL_SOLE_CREDENTIAL_SECONDS);
  }
  return base;
}

function readEntryHeaders(entry: Json): HeaderBag | null {
  if (isObject(entry.last_error_headers)) {
    return entry.last_error_headers as Record<
      string,
      string | number | null | undefined
    >;
  }
  if (isObject(entry.headers)) {
    return entry.headers as Record<string, string | number | null | undefined>;
  }
  return null;
}

function readStoredPauseReason(entry: Json): PauseReason | null {
  const kind = entry.cooldown_kind;
  if (kind === "transient" || kind === "window" || kind === "quota") {
    return kind;
  }
  return null;
}

/**
 * Classifies an exhausted entry into `(pausedUntil, pauseReason)` using Hermes' #163439 policy:
 * - `last_error_reset_at` remains the primary reset source (`window`).
 * - Without `last_error_reset_at`, declared resets in error text/headers yield `window`.
 * - Spent allowance (402, billing/usage_window, quota wording, or stored `cooldown_kind: "quota"`)
 *   without a reset stays on the 1 h `quota` cooldown.
 * - A plain 429/overload throttle without a reset gets the `transient` backoff (30 s → 2 min → 5 min).
 */
function classifyExhausted(
  entry: Json,
  soleCredential: boolean,
): { pausedUntil: number | null; pauseReason: PauseReason | null } {
  if (entry.last_status !== STATUS_EXHAUSTED) {
    return { pausedUntil: null, pauseReason: null };
  }
  const code =
    typeof entry.last_error_code === "number" ? entry.last_error_code : null;
  const failureReason =
    typeof entry.failure_reason === "string" ? entry.failure_reason : null;
  const storedKind = readStoredPauseReason(entry);
  const statusAt = absoluteTime(entry.last_status_at);
  const headers = readEntryHeaders(entry);
  const errorText = [entry.last_error_reason, entry.last_error_message]
    .filter((part): part is string => typeof part === "string" && part !== "")
    .join(" ");

  const accountWindowOpen =
    entry.account_window_open === true ||
    readHeader(headers, UNIFIED_STATUS_HEADER)?.toLowerCase() === "allowed";

  const primaryResetAt = absoluteTime(entry.last_error_reset_at);
  const declaredResetAt =
    primaryResetAt ??
    (statusAt !== null
      ? parseDeclaredReset(errorText, headers, statusAt)
      : null);

  if (code === 401) {
    return {
      pausedUntil:
        primaryResetAt ??
        (statusAt !== null ? statusAt + EXHAUSTED_TTL_401_SECONDS : null),
      pauseReason: null,
    };
  }

  // Open Claude account window or explicit transient kind: keep a declared reset only if shorter
  // than the transient backoff (matching Hermes `bench_fields`).
  if (accountWindowOpen || storedKind === "transient") {
    const transientSeconds = cooldownSeconds(
      code,
      soleCredential,
      failureReason,
      "transient",
      entry.transient_strikes,
    );
    const transientUntil =
      statusAt !== null ? statusAt + transientSeconds : null;
    if (
      declaredResetAt !== null &&
      transientUntil !== null &&
      declaredResetAt <= transientUntil
    ) {
      return { pausedUntil: declaredResetAt, pauseReason: "transient" };
    }
    return {
      pausedUntil: transientUntil ?? declaredResetAt,
      pauseReason: "transient",
    };
  }

  if (declaredResetAt !== null) {
    return { pausedUntil: declaredResetAt, pauseReason: "window" };
  }

  let reason: PauseReason | null = null;
  if (
    storedKind === "quota" ||
    code === 402 ||
    failureReason === FAILURE_REASON_BILLING ||
    failureReason === FAILURE_REASON_USAGE_WINDOW ||
    namesQuotaExhaustion(errorText)
  ) {
    reason = "quota";
  } else if (
    code === 429 ||
    code === 529 ||
    code === 503 ||
    (failureReason !== null && THROTTLE_FAILURE_REASONS.has(failureReason))
  ) {
    reason = "transient";
  }

  if (statusAt === null) {
    return { pausedUntil: null, pauseReason: reason };
  }
  return {
    pausedUntil:
      statusAt +
      cooldownSeconds(
        code,
        soleCredential,
        failureReason,
        reason,
        entry.transient_strikes,
      ),
    pauseReason: reason,
  };
}

/** `_exhausted_until`: when an exhausted account becomes usable again, in epoch seconds. */
export function exhaustedUntil(
  entry: Json,
  soleCredential: boolean,
): number | null {
  return classifyExhausted(entry, soleCredential).pausedUntil;
}

/**
 * The model cooldowns Hermes keeps per credential: model id → epoch seconds.
 *
 * A plan or entitlement refusal benches only the model, so the picker can mark it rather than offer
 * a model this account can never run. Keys and values that are not what they claim are dropped
 * individually, because one odd model must not hide the rest.
 */
function modelCooldowns(raw: unknown): Record<string, number> {
  if (!isObject(raw)) return {};
  const out: Record<string, number> = {};
  for (const [model, until] of Object.entries(raw)) {
    if (typeof until === "number" && Number.isFinite(until)) out[model] = until;
  }
  return out;
}

/** One entry of `credential_pool.<provider>`, or null when it is not something this can vouch for. */
function account(
  provider: string,
  raw: unknown,
  soleCredential: boolean,
): PooledAccount | null {
  if (!isObject(raw)) return null;
  const id = raw.id;
  if (typeof id !== "string" || id === "") return null;
  // A label is what the screen shows; Hermes always writes one, but a pool hand-edited to drop it
  // should not make the whole list unreadable.
  const label = typeof raw.label === "string" ? raw.label : id;
  const priority = typeof raw.priority === "number" ? raw.priority : 0;
  const lastErrorCode =
    typeof raw.last_error_code === "number" ? raw.last_error_code : null;
  const rawErrorMsg =
    typeof raw.last_error_message === "string" && raw.last_error_message.trim()
      ? raw.last_error_message.trim()
      : typeof raw.last_error_reason === "string" &&
          raw.last_error_reason.trim()
        ? raw.last_error_reason.trim()
        : null;
  const enabled =
    raw.enabled !== false && raw.disabled !== true && raw.off !== true;
  const exhausted = classifyExhausted(raw, soleCredential);
  return {
    id,
    provider,
    label,
    type: typeof raw.auth_type === "string" ? raw.auth_type : "api_key",
    priority,
    status: typeof raw.last_status === "string" ? raw.last_status : "ok",
    pausedUntil: exhausted.pausedUntil,
    pauseReason: exhausted.pauseReason,
    lastErrorCode,
    lastErrorMessage: sanitizeProviderError(rawErrorMsg)?.slice(0, 240) ?? null,
    enabled,
    modelCooldowns: modelCooldowns(raw.model_cooldowns),
  };
}

/** `auth.json`, read. Null when the file is absent or is not JSON. */
export async function readAuthStore(home: string): Promise<Json | null> {
  try {
    const text = await readFile(join(home, "auth.json"), "utf8");
    const parsed: unknown = JSON.parse(text);
    return isObject(parsed) ? parsed : null;
  } catch {
    // Absent, unreadable or not JSON: all three mean "do not answer from this file".
    return null;
  }
}

/** The strategy configured for a provider, from `config.yaml`. `fill_first` is Hermes' default. */
export async function readStrategy(
  home: string,
  provider: string,
): Promise<string> {
  try {
    const text = await readFile(join(home, "config.yaml"), "utf8");
    const parsed: unknown = parseYaml(text);
    if (!isObject(parsed)) return STRATEGY_FILL_FIRST;
    const strategies = parsed.credential_pool_strategies;
    if (!isObject(strategies)) return STRATEGY_FILL_FIRST;
    const value = strategies[provider];
    if (typeof value !== "string") return STRATEGY_FILL_FIRST;
    const normalised = value.trim().toLowerCase();
    return STRATEGIES.has(normalised) ? normalised : STRATEGY_FILL_FIRST;
  } catch {
    return STRATEGY_FILL_FIRST;
  }
}

/**
 * One provider's pool, read from files. Null means "ask the helper instead".
 *
 * A provider with no entries is a legitimate EMPTY pool (the screen shows an account as needing
 * attention), and it is `{ accounts: [] }`, not null. Null is reserved for a file this cannot read
 * or a shape it does not recognise.
 */
export async function readPoolFromHome(
  home: string,
  provider: string,
): Promise<PoolSnapshot | null> {
  const store = await readAuthStore(home);
  // No auth.json at all is not a broken format: it is a fresh profile with no accounts, and the
  // helper would answer the same empty pool. Only a file that EXISTS and cannot be understood is
  // a reason to fall back.
  if (store === null) {
    const exists = await readFile(join(home, "auth.json"), "utf8").then(
      () => true,
      () => false,
    );
    if (exists) return null;
    return {
      accounts: [],
      strategy: await readStrategy(home, provider),
      createdId: null,
    };
  }
  const pool = store.credential_pool;
  if (pool !== undefined && !isObject(pool)) return null;
  const raw = isObject(pool) ? pool[provider] : undefined;
  if (raw !== undefined && !Array.isArray(raw)) return null;
  const entries = Array.isArray(raw) ? raw : [];
  const sole = entries.length === 1;
  const accounts: PooledAccount[] = [];
  for (const entry of entries) {
    const read = account(provider, entry, sole);
    // One entry this cannot read means the pool has a shape newer than this code: fall back rather
    // than quietly dropping somebody's account from the screen.
    if (read === null) return null;
    accounts.push(read);
  }
  /*
   * `load_pool(...).entries()` returns the pool in PRIORITY ORDER, not in file order — the file is
   * an append log, and a reordering writes new priorities rather than moving lines. The screen
   * shows them in the order it receives, so the reader has to sort the same way. A stable sort by
   * priority keeps two accounts that share one in the order the file has them, which is what Hermes
   * does too.
   */
  accounts.sort((a, b) => a.priority - b.priority);
  return {
    accounts,
    strategy: await readStrategy(home, provider),
    createdId: null,
  };
}
