/**
 * Append-only per-message storage helpers for local conversations (#249).
 *
 * WHY A PURE MODULE. The delta algorithm, normalization, and cursor pagination are pure functions
 * over plain rows so both Postgres persistence (`local-intelligence.ts`) and property-based tests
 * exercise the exact same invariants without needing a live database.
 */
import { createHash } from "node:crypto";

export interface NormalizedThreadMessage {
  messageId: string;
  role: string;
  payload: Record<string, unknown>;
  payloadHash: string;
  createdAt: string;
}

export interface StoredThreadMessageRow {
  messageId: string;
  ordinal: number;
  runId: string;
  role: string;
  payloadHash: string;
  payload?: Record<string, unknown>;
  createdAt?: string;
}

export interface ThreadMessageInsert {
  messageId: string;
  ordinal: number;
  role: string;
  payload: Record<string, unknown>;
  payloadHash: string;
  createdAt: string;
}

export interface ThreadMessageUpdate {
  messageId: string;
  ordinal: number;
  role: string;
  payload: Record<string, unknown>;
  payloadHash: string;
}

export interface ThreadMessageDelta {
  insert: ThreadMessageInsert[];
  update: ThreadMessageUpdate[];
  remove: string[];
}

export const isInternalMessageId = (messageId: string): boolean =>
  messageId.startsWith("internal:");

/**
 * Canonical JSON serialization with sorted object keys so equivalent payloads hash identically
 * regardless of JS property insertion order.
 */
const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries: string[] = [];
  for (const key of keys) {
    if (record[key] === undefined) continue;
    entries.push(`${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  }
  return `{${entries.join(",")}}`;
};

export const hashMessagePayload = (payload: Record<string, unknown>): string =>
  createHash("sha256").update(canonicalJson(payload)).digest("hex");

const extractMessageId = (
  message: Record<string, unknown>,
  index: number,
): string => {
  const raw = message.id;
  if (typeof raw === "string" && raw.trim().length > 0) return raw;
  return `anon:${index}`;
};

const parseIsoOrFallback = (raw: unknown, fallback: string): string => {
  if (typeof raw === "string" && !Number.isNaN(Date.parse(raw))) {
    return new Date(raw).toISOString();
  }
  return fallback;
};

/**
 * Normalizes a raw AG-UI message array into unique, order-preserving message records. If the same
 * message id appears more than once in a single snapshot, the last occurrence wins at its final
 * position so the `(thread_id, message_id)` primary key never collides.
 */
export const normalizeThreadMessages = (
  messages: readonly unknown[],
  fallbackCreatedAt: string | number | Date = new Date(),
): NormalizedThreadMessage[] => {
  const fallbackIso = new Date(fallbackCreatedAt).toISOString();
  const ordered: NormalizedThreadMessage[] = [];
  const indexById = new Map<string, number>();

  for (let i = 0; i < messages.length; i++) {
    const raw = messages[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const payload = raw as Record<string, unknown>;
    const messageId = extractMessageId(payload, i);
    const role = typeof payload.role === "string" ? payload.role : "unknown";
    const createdAt = parseIsoOrFallback(payload.createdAt, fallbackIso);
    const normalized: NormalizedThreadMessage = {
      messageId,
      role,
      payload,
      payloadHash: hashMessagePayload(payload),
      createdAt,
    };

    const existingIndex = indexById.get(messageId);
    if (existingIndex !== undefined) {
      ordered[existingIndex] = normalized;
    } else {
      indexById.set(messageId, ordered.length);
      ordered.push(normalized);
    }
  }
  return ordered;
};

/**
 * Computes the minimal delta to bring `stored` (ordered by `ordinal ASC`) in line with `incoming`.
 *
 * - When `allowRemoval` is `false` (e.g. a `running` turn or partial context window), existing rows
 *   absent from `incoming` are preserved; only genuinely new messages are appended after the
 *   current max ordinal and existing messages whose payload/role changed are updated in place.
 * - When `allowRemoval` is `true` (a settled authoritative snapshot), messages absent from
 *   `incoming` are removed, existing messages keep their ordinal when their relative order is
 *   unchanged, and any out-of-order or newly inserted messages receive ordinals that preserve the
 *   exact order of `incoming`.
 */
export const computeThreadMessageDelta = (
  stored: readonly StoredThreadMessageRow[],
  incoming: readonly NormalizedThreadMessage[],
  options: { allowRemoval: boolean },
): ThreadMessageDelta => {
  const sortedStored = [...stored].sort((a, b) => a.ordinal - b.ordinal);
  const storedById = new Map(sortedStored.map((row) => [row.messageId, row]));

  const insert: ThreadMessageInsert[] = [];
  const update: ThreadMessageUpdate[] = [];
  const remove: string[] = [];

  if (!options.allowRemoval) {
    let nextOrdinal =
      sortedStored.length > 0
        ? (sortedStored[sortedStored.length - 1]?.ordinal ?? -1) + 1
        : 0;
    for (const message of incoming) {
      const prev = storedById.get(message.messageId);
      if (!prev) {
        insert.push({
          messageId: message.messageId,
          ordinal: nextOrdinal++,
          role: message.role,
          payload: message.payload,
          payloadHash: message.payloadHash,
          createdAt: message.createdAt,
        });
      } else if (
        prev.payloadHash !== message.payloadHash ||
        prev.role !== message.role
      ) {
        update.push({
          messageId: message.messageId,
          ordinal: prev.ordinal,
          role: message.role,
          payload: message.payload,
          payloadHash: message.payloadHash,
        });
      }
    }
    return { insert, update, remove };
  }

  const incomingIds = new Set(incoming.map((m) => m.messageId));
  for (const row of sortedStored) {
    if (!incomingIds.has(row.messageId)) {
      remove.push(row.messageId);
    }
  }

  // Check if all surviving stored messages keep strictly increasing ordinals and no new message
  // needs to be placed *before* an existing message (the common append-only fast path).
  let prevSurvivingOrdinal = -1;
  let sawNew = false;
  let fastPathValid = true;
  for (const message of incoming) {
    const prev = storedById.get(message.messageId);
    if (prev) {
      if (sawNew || prev.ordinal <= prevSurvivingOrdinal) {
        fastPathValid = false;
        break;
      }
      prevSurvivingOrdinal = prev.ordinal;
    } else {
      sawNew = true;
    }
  }

  if (fastPathValid) {
    let nextOrdinal =
      sortedStored.length > 0
        ? (sortedStored[sortedStored.length - 1]?.ordinal ?? -1) + 1
        : 0;
    for (const message of incoming) {
      const prev = storedById.get(message.messageId);
      if (!prev) {
        insert.push({
          messageId: message.messageId,
          ordinal: nextOrdinal++,
          role: message.role,
          payload: message.payload,
          payloadHash: message.payloadHash,
          createdAt: message.createdAt,
        });
      } else if (
        prev.payloadHash !== message.payloadHash ||
        prev.role !== message.role
      ) {
        update.push({
          messageId: message.messageId,
          ordinal: prev.ordinal,
          role: message.role,
          payload: message.payload,
          payloadHash: message.payloadHash,
        });
      }
    }
    return { insert, update, remove };
  }

  // Reordering or middle insertion: assign clean sequential ordinals `0..incoming.length-1` so
  // `ORDER BY ordinal ASC` always matches `incoming` verbatim.
  for (let ordinal = 0; ordinal < incoming.length; ordinal++) {
    const message = incoming[ordinal];
    if (!message) continue;
    const prev = storedById.get(message.messageId);
    if (!prev) {
      insert.push({
        messageId: message.messageId,
        ordinal,
        role: message.role,
        payload: message.payload,
        payloadHash: message.payloadHash,
        createdAt: message.createdAt,
      });
    } else if (
      prev.ordinal !== ordinal ||
      prev.payloadHash !== message.payloadHash ||
      prev.role !== message.role
    ) {
      update.push({
        messageId: message.messageId,
        ordinal,
        role: message.role,
        payload: message.payload,
        payloadHash: message.payloadHash,
      });
    }
  }

  return { insert, update, remove };
};
