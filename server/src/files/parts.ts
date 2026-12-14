import type { DeliveredFilePart } from "@openbot/shared/delivered-file";
import type { DeliveredFile } from "./deliver";

/*
 * How long an abandoned thread may hold its parts. The cap below is what bounds memory; this only
 * clears a thread whose turn never wrote, and it has to outlive a legitimate turn by a wide margin:
 * the inactivity limit counts silence, so a turn that keeps producing events can stay active for
 * hours, and a file delivered early must still be on the message when it finally writes (#766).
 */
export const DELIVERED_PARTS_TTL_MS = 24 * 60 * 60_000;
export const MAX_DELIVERED_PARTS_THREADS = 500;

/**
 * The `file` parts a run delivered, waiting for the turn that carries them to be written.
 *
 * WHY THIS EXISTS AT ALL. `share_file` and the Hermes bridge both store a file and call
 * `onDelivered`, and the screen draws the card from a `file` part on the assistant message — not from
 * the attachment row. Nothing put that part on the message, so the file was saved, readable through
 * `/api/channels/:channelId/files/:fileId`, and never announced: the card never lit up.
 *
 * WHY THE MESSAGE AND NOT AN EVENT. The transcript is `agent.messages` while a turn runs and the
 * stored thread once it is over, and a reload reads only the latter. An event would light the card
 * for whoever was watching that run and lose it for everybody else, including the same person one
 * refresh later. A part on the message is the one shape both paths already read.
 *
 * WHY A PROCESS-LOCAL MAP. The part is a fact about a turn that is still running, and the turn is
 * written by the same process — the runtime's own journal keeps the events in memory too. A delivery
 * whose process dies before its turn ends leaves the file readable and the card unannounced, which is
 * the same trade the run journal already makes. Nothing here is a second conversation store.
 */
export class DeliveredParts {
  readonly #byThread = new Map<
    string,
    { parts: DeliveredFilePart[]; updatedAt: number }
  >();
  readonly #ttlMs: number;
  readonly #maxThreads: number;

  constructor(options?: { ttlMs?: number; maxThreads?: number }) {
    this.#ttlMs = options?.ttlMs ?? DELIVERED_PARTS_TTL_MS;
    this.#maxThreads = options?.maxThreads ?? MAX_DELIVERED_PARTS_THREADS;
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

  /** Record one file for the turn this thread is running. Idempotent by file id. */
  add(threadId: string, file: DeliveredFile, now: number = Date.now()): void {
    if (!threadId) return;
    this.#prune(now);
    const existing = this.#byThread.get(threadId);
    const parts = existing?.parts ?? [];
    if (parts.some((part) => part.fileId === file.id)) {
      // The turn delivered it again: still in use, so the deadline moves with it.
      if (existing) existing.updatedAt = now;
      return;
    }
    parts.push(toDeliveredFilePart(file));
    this.#byThread.delete(threadId);
    this.#byThread.set(threadId, { parts, updatedAt: now });
    this.#prune(now);
  }

  /** What this thread's turn delivered so far, in delivery order. */
  of(threadId: string, now: number = Date.now()): readonly DeliveredFilePart[] {
    const entry = this.#byThread.get(threadId);
    if (!entry) return [];
    // Reading is the turn still using what it delivered (it reads once, when it writes the turn),
    // so the deadline moves here too: a long turn never loses a file before its own write (#766).
    entry.updatedAt = now;
    this.#prune(now);
    return entry.parts;
  }

  /** Drop them once the turn that carries them has been written. */
  clear(threadId: string): void {
    this.#byThread.delete(threadId);
  }

  size(): number {
    return this.#byThread.size;
  }
}

/** The contract's part, from the row `deliverFile` answered. */
export function toDeliveredFilePart(file: DeliveredFile): DeliveredFilePart {
  return {
    type: "file",
    fileId: file.id,
    name: file.name,
    size: file.size,
    mimeType: file.mimeType,
    kind: file.kind,
  };
}

type Message = {
  id?: unknown;
  role?: unknown;
  content?: unknown;
};

/**
 * The same turn with every delivered file put on the message that carries its words.
 *
 * THE PARTS ARE APPENDED TO THE LAST ASSISTANT MESSAGE, because that is the answer the files were
 * delivered while producing: the tool ran inside it and the bridge's run is it. A turn with no
 * assistant message yet — a run that delivered and then failed before saying anything — gets one,
 * since a stored file with nowhere to point is exactly the bug this module exists to close.
 *
 * CONTENT BECOMES AN ARRAY, which is the shape the screen already reads for a message that carries a
 * `file` part (`chat-messages.ts`): its text parts are joined for the words, so the sentence the Bot
 * wrote is kept and the card sits above it.
 */
export function withDeliveredParts(
  messages: readonly Message[],
  parts: readonly DeliveredFilePart[],
): Message[] {
  if (parts.length === 0) return [...messages];
  const at = messages.map((message) => message.role).lastIndexOf("assistant");
  if (at === -1) return [...messages];

  return messages.map((message, index) => {
    if (index !== at) return message;
    const existing = Array.isArray(message.content)
      ? message.content
      : typeof message.content === "string" && message.content !== ""
        ? [{ type: "text", text: message.content }]
        : [];
    // Only the parts this turn has not already carried, so a second persist of the same run does
    // not double the cards.
    const known = new Set(
      existing
        .filter(
          (part): part is { type: string; fileId: string } =>
            typeof part === "object" &&
            part !== null &&
            (part as { type?: unknown }).type === "file",
        )
        .map((part) => part.fileId),
    );
    const added = parts.filter((part) => !known.has(part.fileId));
    if (added.length === 0) return message;
    return { ...message, content: [...existing, ...added] };
  });
}
