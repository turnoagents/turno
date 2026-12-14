/**
 * The form action a browser sends after an A2UI component is used.
 *
 * The action arrives as `forwardedProps.a2uiAction` on the next run. It is untrusted input, so the
 * server caps its size, checks its shape, strips prototype-pollution keys (`__proto__`,
 * `constructor`, `prototype`), and masks/removes secret or sensitive fields before the Hermes
 * bridge turns it into a user message. The bridge never gets the raw object.
 *
 * Idempotency (`sendId`) and settled-state semantics adapted from milind-soni/OpenMausBot
 * `server/chat-widgets.ts` (Apache-2.0, commit 8d0fccd92171fd50f734a5d6fd78faf05265dd1f).
 */
export const A2UI_ACTION_MAX_BYTES = 16_384;
const A2UI_ACTION_MAX_DEPTH = 8;
const A2UI_ACTION_MAX_ARRAY = 500;
const A2UI_SEND_ID_MAX_LEN = 128;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const SECRET_KEY =
  /(?:password|passwd|senha|contrase[nñ]a|mot[_-]?de[_-]?passe|passcode|pwd|secret|token|authorization|credential|api[_-]?key|cvv|pin|cpf|cnpj|card(?:[_-]?number)?|cartao|pan|iban|ssn|bank[_-]?account|conta[_-]?bancaria|conta)/i;

export const REDACTED_VALUE = "[oculto]";

type Validation =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; reason: string };

function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validate a candidate credit-card digit sequence with the Luhn algorithm. */
function passesLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let doubleNext = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (doubleNext) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleNext = !doubleNext;
  }
  return sum % 10 === 0;
}

/** Detect CPF (11 digits with optional punctuation) or Luhn-valid payment card numbers inside a string. */
function isSensitiveValue(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  // Match formatted or unformatted Brazilian CPF (11 digits, e.g. 123.456.789-09 or 12345678909)
  // either standalone or embedded in free text.
  const cpfMatches = trimmed.match(
    /(?<!\d)\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?!\d)/g,
  );
  if (cpfMatches) {
    for (const m of cpfMatches) {
      const digits = m.replace(/\D/g, "");
      if (digits.length === 11 && !/^(\d)\1{10}$/.test(digits)) {
        return true;
      }
    }
  }
  // Match payment card numbers (13-19 digits separated by optional spaces or hyphens) that pass Luhn.
  const cardMatches = trimmed.match(/(?<!\d)(?:\d[\s-]?){12,18}\d(?!\d)/g);
  if (cardMatches) {
    for (const m of cardMatches) {
      const digits = m.replace(/\D/g, "");
      if (passesLuhn(digits)) {
        return true;
      }
    }
  }
  return false;
}

function sanitize(value: unknown, depth: number): unknown {
  if (depth > A2UI_ACTION_MAX_DEPTH) return undefined;
  if (typeof value === "string") {
    return isSensitiveValue(value) ? REDACTED_VALUE : value;
  }
  if (Array.isArray(value))
    return value
      .slice(0, A2UI_ACTION_MAX_ARRAY)
      .map((entry) => sanitize(entry, depth + 1))
      .filter((entry) => entry !== undefined);
  if (!plain(value)) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (SECRET_KEY.test(key)) continue;
    const nested = value[key];
    const cleaned = sanitize(nested, depth + 1);
    if (cleaned !== undefined) {
      Object.defineProperty(out, key, {
        value: cleaned,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return out;
}

function byteLength(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Validate and sanitize one `a2uiAction`. Returns a copy, never the caller's object. */
export function validateA2UIAction(value: unknown): Validation {
  if (!plain(value))
    return { ok: false, reason: "the form action must be a JSON object" };
  if (byteLength(value) > A2UI_ACTION_MAX_BYTES)
    return {
      ok: false,
      reason: `the form action is larger than ${A2UI_ACTION_MAX_BYTES} bytes`,
    };
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    return { ok: false, reason: "the form action is not serializable" };
  }
  if (!text) return { ok: false, reason: "the form action is empty" };
  const surfaceId = value.surfaceId;
  if (surfaceId !== undefined && typeof surfaceId !== "string")
    return { ok: false, reason: "surfaceId must be a string" };
  if (typeof surfaceId === "string" && surfaceId.length > 200)
    return { ok: false, reason: "surfaceId is too long" };
  const sendId = value.sendId;
  if (sendId !== undefined && typeof sendId !== "string")
    return { ok: false, reason: "sendId must be a string" };
  if (typeof sendId === "string" && sendId.length > A2UI_SEND_ID_MAX_LEN)
    return { ok: false, reason: "sendId is too long" };
  const userAction = value.userAction;
  if (userAction !== undefined && !plain(userAction))
    return { ok: false, reason: "userAction must be an object" };
  const data = value.data;
  if (data !== undefined && !plain(data))
    return { ok: false, reason: "data must be an object" };
  const cleaned = sanitize(value, 0);
  if (!plain(cleaned))
    return { ok: false, reason: "the form action is not an object" };
  return { ok: true, value: cleaned };
}

/** Extract the idempotency key (`sendId`) from a validated `a2uiAction`, if present. */
export function extractA2UISendId(
  action: Record<string, unknown>,
): string | undefined {
  if (typeof action.sendId === "string" && action.sendId.trim().length > 0) {
    return action.sendId.trim();
  }
  if (
    plain(action.userAction) &&
    typeof action.userAction.sendId === "string" &&
    action.userAction.sendId.trim().length > 0
  ) {
    return action.userAction.sendId.trim();
  }
  return undefined;
}

export type A2UIActionDeduplicator = {
  /** Returns `true` when `(personId, threadId, sendId)` has already been processed within the window. */
  isDuplicate: (threadId: string, sendId: string, personId?: string) => boolean;
  /** Marks `(personId, threadId, sendId)` as seen. Returns `false` if it was already seen. */
  claim: (threadId: string, sendId: string, personId?: string) => boolean;
  size: () => number;
};

/**
 * Bounded per-person, per-thread idempotency tracker for interactive actions (`sendId`).
 * Prevents double-clicks, reconnect retries, or reloaded tabs from submitting the same form/choice twice,
 * while isolating different people on the same thread.
 */
export function createA2UIActionDeduplicator(options?: {
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
}): A2UIActionDeduplicator {
  const maxEntries = options?.maxEntries ?? 2_000;
  const ttlMs = options?.ttlMs ?? 24 * 60 * 60_000;
  const now = options?.now ?? (() => Date.now());
  const seen = new Map<string, number>();

  const prune = (current: number) => {
    for (const [key, expiresAt] of seen) {
      if (expiresAt <= current) seen.delete(key);
    }
    while (seen.size > maxEntries) {
      const oldest = seen.keys().next().value;
      if (oldest === undefined) break;
      seen.delete(oldest);
    }
  };

  const makeKey = (threadId: string, sendId: string, personId = "_") =>
    `${personId}::${threadId}::${sendId}`;

  return {
    isDuplicate(threadId, sendId, personId) {
      const current = now();
      const key = makeKey(threadId, sendId, personId);
      const expiresAt = seen.get(key);
      if (expiresAt === undefined) return false;
      if (expiresAt <= current) {
        seen.delete(key);
        return false;
      }
      return true;
    },
    claim(threadId, sendId, personId) {
      const current = now();
      prune(current);
      const key = makeKey(threadId, sendId, personId);
      const expiresAt = seen.get(key);
      if (expiresAt !== undefined && expiresAt > current) {
        return false;
      }
      seen.set(key, current + ttlMs);
      return true;
    },
    size: () => seen.size,
  };
}

/**
 * Turn an interactive action (`Button`, `Form`, `Select`, `Explorer`) into a visible user message
 * so both the person and the model see the exact values chosen.
 *
 * - Only keys listed in `declaredFields` (when provided) are included.
 * - Prototype-pollution keys (`__proto__`, `constructor`, `prototype`) are dropped.
 * - Sensitive keys (CPF, CNPJ, card, PAN, CVV, PIN, password, token, secret, IBAN, bank account)
 *   and sensitive values (CPF or Luhn-valid card numbers) are masked with `[oculto]`.
 */
export function formatA2UIActionUserMessage(
  input: {
    label: string;
    values?: Record<string, unknown>;
    promptPrefix?: string;
    declaredFields?: readonly string[];
  },
  locale = "pt-BR",
): string {
  const prefix =
    input.promptPrefix ?? (locale.startsWith("pt") ? input.label : input.label);
  const allowed =
    input.declaredFields !== undefined ? new Set(input.declaredFields) : null;
  const entries: [string, string][] = [];
  for (const key of Object.keys(input.values ?? {})) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (allowed !== null && !allowed.has(key)) continue;
    const val = input.values?.[key];
    if (val === undefined || val === "") continue;
    if (SECRET_KEY.test(key) || isSensitiveValue(val)) {
      entries.push([key, REDACTED_VALUE]);
      continue;
    }
    if (typeof val === "object" && val !== null) {
      const cleaned = sanitize(val, 0);
      entries.push([key, JSON.stringify(cleaned)]);
    } else {
      entries.push([key, String(val)]);
    }
  }
  if (entries.length === 0) return prefix;
  const summary = entries.map(([key, val]) => `${key}: ${val}`).join(" · ");
  return `${prefix} — ${summary}`;
}
