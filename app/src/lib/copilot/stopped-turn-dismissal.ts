import { useCallback, useEffect, useState } from "react";

/**
 * Whether the person put the notice under a conversation's last turn away, kept per conversation
 * and per turn in this browser.
 *
 * FROM A USER STUDY ON OPENBOT CLOUD, 2026-12-01 (CopilotKit/OpenBot #2716, MIT; see NOTICE and
 * LICENSE-MIT-COPLOTKIT). A turn was interrupted, the person tried to dismiss the notice under it,
 * and it would not go: the notice had nothing to dismiss it with. Leaving it on screen is the right
 * default, because it is the only thing that says what happened, so putting it away has to be the
 * person's own doing.
 *
 * A NOTICE HIDDEN ON SCREEN ALONE COMES BACK. Opening the conversation again replays how its last
 * run ended (`followLastRun`), and the notice is said again, so the dismissal is kept against the
 * turn it was about: the id of the person's message that started it. A reload finds the same ask
 * last and keeps it down; the next turn starts from a new message, so its notice is shown.
 *
 * What it keeps is in `localStorage`, so another tab, and the desktop window, which reads the same
 * page, keep it too. Storage that cannot be read or written (a private window, a full disk) only
 * means the notice is shown again next time.
 */
const KEY = "openbot:stopped-turn-dismissed:";

function read(conversationId: string): string | null {
  // A transcript with no conversation (a harness, `/channel/new`) keys to nothing: never shared.
  if (!conversationId) return null;
  try {
    return localStorage.getItem(KEY + conversationId);
  } catch {
    return null;
  }
}

function write(conversationId: string, turn: string): void {
  if (!conversationId) return;
  try {
    localStorage.setItem(KEY + conversationId, turn);
  } catch {
    // Kept on screen for this turn; shown again next time.
  }
}

/** The turn a conversation's notice is about, as the transcript shows it: its last ask. */
export function lastAsk(
  messages: readonly { id: string; role: string }[],
): string | null {
  return messages.findLast((message) => message.role === "user")?.id ?? null;
}

/**
 * Whether the notice under this conversation's last ask was put away, and how to put it away.
 *
 * A conversation whose turn was never asked for in this browser has nothing to key a dismissal to:
 * it can still be put down on screen, and is shown again when the conversation is opened.
 */
export function useStoppedTurnDismissal(
  conversationId: string,
  messages: readonly { id: string; role: string }[],
): { dismissed: boolean; dismiss: () => void } {
  const turn = lastAsk(messages);
  const [kept, setKept] = useState(() => read(conversationId));
  const [here, setHere] = useState<string | null>(null);
  useEffect(() => {
    setKept(read(conversationId));
    setHere(null);
  }, [conversationId]);
  const dismiss = useCallback(() => {
    // Put down on screen even when there is no ask to key it to yet; it is kept only when there is.
    setHere(turn ?? "");
    if (turn === null) return;
    write(conversationId, turn);
    setKept(turn);
  }, [conversationId, turn]);
  // A dismissal is about one turn: while that ask is still the last one, it holds.
  const at = turn ?? "";
  const dismissed = here === at || (turn !== null && kept === turn);
  return { dismissed, dismiss };
}
