import type { DelegatedRoutinePart } from "@openbot/shared/delegated-routine";
import type { SkillRevisedPart } from "@openbot/shared/skill-revised";

/*
 * How long an abandoned thread may hold its parts. The cap below is what bounds memory; this only
 * clears a thread whose turn never wrote, and it has to outlive a legitimate turn by a wide margin:
 * the inactivity limit counts silence, so a turn that keeps producing events can stay active for
 * hours, and a revision made early must still be on the message when it finally writes (#766).
 */
export const SKILL_REVISION_PARTS_TTL_MS = 24 * 60 * 60_000;
export const MAX_SKILL_REVISION_PARTS_THREADS = 500;

type ChangePart = SkillRevisedPart | DelegatedRoutinePart;
const key = (part: ChangePart) =>
  part.type === "skill_revised"
    ? `${part.slug}@${part.version}`
    : `routine@${part.routineId}`;

/**
 * The `skill_revised` parts a run wrote, waiting for the turn that carries them to be stored.
 *
 * THE SAME MECHANISM AS `F1c`'S DELIVERED FILES (`files/parts.ts`), and deliberately the same: the
 * screen draws a line from a part on the assistant message, the live screen reads `agent.messages`
 * and a reload reads the stored row, and only the stored row survives a refresh. A second registry
 * that merged differently is how one of the two ends up visible while the other disappears.
 *
 * KEYED BY THREAD, because a revision happens inside a run in a conversation, and appended in the
 * order it happened. Idempotent by `(slug, version)`: a tool the model retried must not draw the
 * same line twice, and a revision of the same skill to a different version is a different line.
 */
export class SkillRevisionParts {
  readonly #byThread = new Map<
    string,
    { parts: ChangePart[]; updatedAt: number }
  >();
  readonly #ttlMs: number;
  readonly #maxThreads: number;

  constructor(options?: { ttlMs?: number; maxThreads?: number }) {
    this.#ttlMs = options?.ttlMs ?? SKILL_REVISION_PARTS_TTL_MS;
    this.#maxThreads = options?.maxThreads ?? MAX_SKILL_REVISION_PARTS_THREADS;
  }

  #prune(now: number): void {
    for (const [threadId, entry] of this.#byThread) {
      if (now - entry.updatedAt >= this.#ttlMs) {
        this.#byThread.delete(threadId);
      }
    }
    while (this.#byThread.size > this.#maxThreads) {
      const oldest = this.#byThread.keys().next().value;
      if (oldest === undefined) break;
      this.#byThread.delete(oldest);
    }
  }

  add(threadId: string, part: ChangePart, now: number = Date.now()): void {
    if (!threadId) return;
    this.#prune(now);
    const existing = this.#byThread.get(threadId);
    const parts = existing?.parts ?? [];
    if (parts.some((recorded) => key(recorded) === key(part))) {
      // The turn recorded it again: still in use, so the deadline moves with it.
      if (existing) existing.updatedAt = now;
      return;
    }
    parts.push(part);
    this.#byThread.delete(threadId);
    this.#byThread.set(threadId, { parts, updatedAt: now });
    this.#prune(now);
  }

  of(threadId: string, now: number = Date.now()): readonly ChangePart[] {
    const entry = this.#byThread.get(threadId);
    if (!entry) return [];
    // Reading is the turn still using what it recorded, so the deadline moves here too: a long
    // turn never loses a revision before its own write (#766).
    entry.updatedAt = now;
    this.#prune(now);
    return entry.parts;
  }

  clear(threadId: string): void {
    this.#byThread.delete(threadId);
  }

  size(): number {
    return this.#byThread.size;
  }
}

type Message = {
  id?: unknown;
  role?: unknown;
  content?: unknown;
};

/**
 * The same turn with every revised skill put on the message that carries its words.
 *
 * THE LAST ASSISTANT MESSAGE, like the delivered file beside it: that is the answer the revision
 * happened while producing. Content becomes an array, which is the shape the screen already reads
 * for a message with a part, and the sentence the Bot wrote is kept as its text part.
 *
 * A TURN WITH NO ASSISTANT MESSAGE KEEPS WHAT IT HAS: there is no answer for the line to sit beside,
 * and inventing one would put the Bot's revision on the person's own message.
 */
export function withSkillRevisionParts(
  messages: readonly Message[],
  parts: readonly ChangePart[],
): Message[] {
  if (parts.length === 0) return [...messages];
  const at = messages.map((message) => message.role).lastIndexOf("assistant");
  if (at === -1) return [...messages];
  return messages.map((message, index) => {
    if (index !== at) return message;
    const routineParts = parts.filter(
      (part) => part.type === "delegated_routine_created",
    );
    const revisions = parts.filter((part) => part.type === "skill_revised");
    const priorRoutines = Array.isArray(
      (message as Message & { delegatedRoutines?: unknown }).delegatedRoutines,
    )
      ? (message as Message & { delegatedRoutines: DelegatedRoutinePart[] })
          .delegatedRoutines
      : [];
    const routines = [
      ...priorRoutines,
      ...routineParts.filter(
        (part) =>
          !priorRoutines.some((prior) => prior.routineId === part.routineId),
      ),
    ];
    const existing = Array.isArray(message.content)
      ? message.content
      : typeof message.content === "string" && message.content !== ""
        ? [{ type: "text", text: message.content }]
        : [];
    const known = new Set(
      existing
        .filter(
          (part): part is ChangePart =>
            typeof part === "object" &&
            part !== null &&
            ((part as { type?: unknown }).type === "skill_revised" ||
              (part as { type?: unknown }).type ===
                "delegated_routine_created"),
        )
        .map(key),
    );
    const added = revisions.filter((part) => !known.has(key(part)));
    if (added.length === 0 && routines.length === priorRoutines.length)
      return message;
    return {
      ...message,
      ...(added.length ? { content: [...existing, ...added] } : {}),
      ...(routines.length ? { delegatedRoutines: routines } : {}),
    };
  });
}
