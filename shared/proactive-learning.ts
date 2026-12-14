/**
 * Shared contract and pure domain rules for proactive check-in learning and inactivity pause (#793).
 *
 * - Feedback on a proactive suggestion: "useful" (keeps the item open) or "not_useful" (hides it
 *   and accepts an optional reason or short free-text note up to 280 chars).
 * - Learned note: one short note per (owner, agent), capped at 1,500 chars, rewritten from the four
 *   signals (`useful`, `not_useful`, `dismissed`, `started`) and editable by the person.
 * - Inactivity pause: after 14 days of raised suggestions without any of the four reactions,
 *   proactivity pauses for that (owner, agent), notifies once, and can be resumed (resetting the
 *   14-day clock). Quiet runs that raise nothing never count toward the 14 days.
 */

export const PROACTIVE_FEEDBACK_REASONS = [
  "already_knew",
  "not_my_job",
  "too_small",
] as const;

export type ProactiveFeedbackReason =
  (typeof PROACTIVE_FEEDBACK_REASONS)[number];

export type ProactiveFeedbackKind = "useful" | "not_useful";

export const PROACTIVE_FEEDBACK_NOTE_MAX_CHARS = 280;
export const PROACTIVE_LEARNED_NOTE_MAX_CHARS = 1500;
export const PROACTIVE_IGNORED_PAUSE_DAYS = 14;
export const PROACTIVE_IGNORED_PAUSE_MS =
  PROACTIVE_IGNORED_PAUSE_DAYS * 24 * 60 * 60 * 1000;

export type ProactiveFeedbackInput = {
  feedback: ProactiveFeedbackKind;
  reason?: ProactiveFeedbackReason | null;
  note?: string | null;
};

export type ProactiveLearningSignalKind =
  | "useful"
  | "not_useful"
  | "dismissed"
  | "started";

export type ProactiveLearningSignal = {
  kind: ProactiveLearningSignalKind;
  title: string;
  sourceApp?: string | null;
  reason?: ProactiveFeedbackReason | null;
  note?: string | null;
};

export type ProactiveBotLearningPayload = {
  agentId: string;
  note: string;
  noteEditedByUserAt: string | null;
  lastReactionAt: string | null;
  pausedForInactivityAt: string | null;
  pauseNotifiedAt: string | null;
  resumedAt: string | null;
  updatedAt: string;
};

export type ProactiveLearningListResponse = {
  learning: ProactiveBotLearningPayload[];
};

export type ProactiveLearningItemResponse = {
  learning: ProactiveBotLearningPayload;
};

const REASON_PHRASE: Record<ProactiveFeedbackReason, string> = {
  already_knew: "already knew",
  not_my_job: "not their responsibility",
  too_small: "too small",
};

const MAX_ITEMS_PER_SECTION = 8;

function sanitizeSnippet(text: string, maxLen = 120): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatSignalBullet(signal: ProactiveLearningSignal): string {
  const title = sanitizeSnippet(signal.title, 90);
  const app = signal.sourceApp
    ? ` (${sanitizeSnippet(signal.sourceApp, 30)})`
    : "";
  if (signal.kind === "not_useful") {
    const parts: string[] = [];
    if (signal.reason) parts.push(REASON_PHRASE[signal.reason]);
    if (signal.note?.trim()) parts.push(sanitizeSnippet(signal.note, 80));
    const detail = parts.length > 0 ? ` — ${parts.join("; ")}` : "";
    return `- ${title}${app}${detail}`;
  }
  return `- ${title}${app}`;
}

/**
 * Rewrites the per-(agent, person) learned note from recent proactive signals (`useful`,
 * `not_useful`, `dismissed`, `started`), strictly bounded to `maxChars` (default 1,500).
 *
 * Pure and deterministic so both the server and tests produce identical output without requiring
 * an extra LLM call on every tap.
 */
export function rewriteLearnedNote(input: {
  signals: ReadonlyArray<ProactiveLearningSignal>;
  userNotePrefix?: string | null;
  maxChars?: number;
}): string {
  const maxChars = input.maxChars ?? PROACTIVE_LEARNED_NOTE_MAX_CHARS;
  const want: string[] = [];
  const avoid: string[] = [];
  const seenWant = new Set<string>();
  const seenAvoid = new Set<string>();

  for (const signal of input.signals) {
    const key = signal.title.trim().toLowerCase();
    if (!key) continue;
    if (signal.kind === "useful" || signal.kind === "started") {
      if (seenWant.has(key) || want.length >= MAX_ITEMS_PER_SECTION) continue;
      seenWant.add(key);
      want.push(formatSignalBullet(signal));
    } else {
      if (seenAvoid.has(key) || avoid.length >= MAX_ITEMS_PER_SECTION) continue;
      seenAvoid.add(key);
      avoid.push(formatSignalBullet(signal));
    }
  }

  const sections: string[] = [];
  const prefix = input.userNotePrefix?.trim();
  if (prefix) sections.push(prefix);
  if (want.length > 0) {
    sections.push(`Worth raising:\n${want.join("\n")}`);
  }
  if (avoid.length > 0) {
    sections.push(`Avoid raising:\n${avoid.join("\n")}`);
  }

  const combined = sections.join("\n\n").trim();
  if (combined.length <= maxChars) return combined;
  return `${combined.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Server-side rule for pausing proactivity after 14 days without any reaction (#793).
 *
 * - Quiet runs that raised nothing are never passed as `oldestUnansweredRaisedAt`, so empty runs
 *   never trigger a pause.
 * - Any reaction (`useful`, `not_useful`, `dismissed`, `started`) updates `lastReactionAt`, and
 *   resuming updates `resumedAt`, resetting the 14-day clock.
 */
export function shouldPauseForInactivity(input: {
  now: Date;
  oldestUnansweredRaisedAt: Date | null;
  lastReactionAt: Date | null;
  resumedAt: Date | null;
  pauseDays?: number;
}): boolean {
  if (!input.oldestUnansweredRaisedAt) return false;
  const windowMs =
    (input.pauseDays ?? PROACTIVE_IGNORED_PAUSE_DAYS) * 24 * 60 * 60 * 1000;
  const nowMs = input.now.getTime();
  const oldestMs = input.oldestUnansweredRaisedAt.getTime();
  if (nowMs - oldestMs < windowMs) return false;
  if (
    input.lastReactionAt &&
    nowMs - input.lastReactionAt.getTime() < windowMs
  ) {
    return false;
  }
  if (input.resumedAt && nowMs - input.resumedAt.getTime() < windowMs) {
    return false;
  }
  return true;
}
