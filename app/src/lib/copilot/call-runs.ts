/**
 * The run each tool call was made in, so a call a later run reuses is told apart from the earlier one.
 *
 * A provider can reuse a tool call id in a later run of the same conversation. Everything keyed by the
 * id alone then reads the old call's answer and the old request as the new call's. The run a call was
 * made in is what sets the two apart. It is read from the agent's own events, when the call starts,
 * and kept by the message the call belongs to, which is stable for the life of the page.
 *
 * Only the events of the run that is going are read, so a call that comes before any run is not
 * recorded, and a conversation loaded from history has no run for its calls. Those fall back to the
 * id alone, as they did before.
 */

const MAX_CALL_RUN_ENTRIES = 2_000;

let runGoing: string | undefined;
const runOfCall = new Map<string, string>();

function callKey(messageId: string, toolCallId: string): string {
  return `${messageId}\n${toolCallId}`;
}

/** A run has started: the calls that follow are its own. */
export function noteRunStarted(runId: string): void {
  runGoing = runId;
}

/** A call has started in the message it belongs to. */
export function noteToolCallStarted(
  messageId: string | undefined,
  toolCallId: string,
): void {
  if (runGoing === undefined || !messageId) return;
  const key = callKey(messageId, toolCallId);
  runOfCall.delete(key);
  if (runOfCall.size >= MAX_CALL_RUN_ENTRIES) {
    const oldest = runOfCall.keys().next().value;
    if (oldest !== undefined) runOfCall.delete(oldest);
  }
  runOfCall.set(key, runGoing);
}

/** The run a call was made in, or undefined when none was recorded for it. */
export function runOfToolCall(
  messageId: string,
  toolCallId: string,
): string | undefined {
  return runOfCall.get(callKey(messageId, toolCallId));
}
