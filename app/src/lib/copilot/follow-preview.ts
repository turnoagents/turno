import type { Message } from "@ag-ui/core";

/** The plain text of a message, enough to match a roster preview with its stored/full line. */
function textOf(message: Message): string {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .filter(
      (part): part is { type: "text"; text: string } => part.type === "text",
    )
    .map((part) => part.text)
    .join(" ");
}

function lineOf(message: Message): string {
  return textOf(message).replace(/\s+/g, " ").trim();
}

function isCarried(message: Message): boolean {
  return message.role === "user" && message.id.startsWith("following-");
}

/**
 * THE DRAWN LIST NEVER HAS A CARRIED LINE BESIDE ITS REAL COPY (#489 P2).
 *
 * `deliver` promotes the roster preview (`following-…`) to `agent.messages` so the run's input
 * carries the person's line; the store or the socket then adds the real row. Every earlier
 * reconciliation lived in an effect or one caller, and one render could still draw the two. This
 * filter is applied to the list that is actually about to be drawn, and only here: if the real row
 * is not in that same list — hidden by the visibility filter, or gone in a replay — the carried row
 * stays, so the person's line is never missing.
 */
export function dropCarriedDuplicates(
  messages: readonly Message[],
): readonly Message[] {
  if (!messages.some(isCarried)) return messages;
  const real = new Set(
    messages
      .filter(
        (message) =>
          message.role === "user" && !message.id.startsWith("following-"),
      )
      .map(lineOf),
  );
  if (real.size === 0) return messages;
  return messages.filter(
    (message) => !(isCarried(message) && real.has(lineOf(message))),
  );
}

/**
 * THE LINE AN ATTEMPT ADDED, TAKEN BACK WHEN THE RUN NEVER LEFT (#489).
 *
 * A refused run did nothing, so the person's line must go back to the box instead of staying in the
 * transcript as if it had been sent. Only that line goes: the attempt took a few hundred
 * milliseconds, and in that time the join can hand this screen the other device's message under a
 * new id — the row that replaced the preview the attempt opened with. Filtering by a snapshot of the
 * ids drawn before the run removed that row too, and the other person's line vanished from this
 * screen for the rest of the turn.
 */
export function takeBackAttemptLine(
  messages: readonly Message[],
  attemptId: string,
): readonly Message[] {
  const kept = messages.filter((message) => message.id !== attemptId);
  return kept.length === messages.length ? messages : kept;
}

/**
 * WHETHER A CARRIED PREVIEW IS THE MESSAGE THIS SEND IS ABOUT TO ADD (#489, the double write).
 *
 * A refused send restores itself to the queue and retries. The roster echoes the person's words
 * back on each attempt; when the attempt's own row has already been taken back, that echo can open
 * a `following-…` preview of the very message the retry is sending. `deliver` then carried the
 * preview into the run's input next to the real row, and the server — which journals the run's
 * input as the thread — stored the same line twice. The screen showed one, because the last visible
 * list drops the carried row beside the real one; only a read of the thread exposed the second row.
 *
 * The preview exists for the OTHER device's line. When its words are the ones this send adds, the
 * run already carries them: the copy earns nothing and costs a duplicate in the thread.
 */
export function carriesOwnWords(preview: string, sending: string): boolean {
  const line = (text: string) => text.replace(/\s+/g, " ").trim();
  const wanted = line(preview);
  return wanted.length > 0 && wanted === line(sending);
}

/**
 * The transcript to draw while a local preview of a person's new message exists (#489).
 *
 * THE PREVIEW IS NEVER REMOVED HERE. Removing it against `agent.messages` was the v5 bug: the real
 * row could be filtered out of the drawn list (or leave in a replay) and the line disappeared. The
 * carried row stays in the list as the fallback; the last visible list drops it only when the real
 * row is drawn beside it, and the next replay brings it back if the real goes.
 */
export function withFollowingPreview(
  base: readonly Message[],
  local: Message | null,
  _existedBefore: ReadonlySet<string>,
): readonly Message[] {
  if (!local) return [...base];
  if (base.some((message) => message.id === local.id)) return [...base];
  return [...base, local];
}
