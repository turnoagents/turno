/** The provider's ID and the run that emitted it; neither is parsed from the other. */
export type ToolCallIdentity = { runId: string; toolCallId: string };

/** A call the run journal records, with the ID the stored history keeps for it. */
export type JournalToolCall = ToolCallIdentity & { visibleId: string };

/**
 * The visible ID for a repeated call. Presentation only: nothing reads the pair back out of it.
 * The backend and the runtime agree on this shape so a reloaded page and the server name the same
 * row, without either of them inventing state the other cannot see.
 */
export function displayToolCallId(identity: ToolCallIdentity): string {
  return `${identity.toolCallId}~r${identity.runId}`;
}

/**
 * Every tool call the journal records, with the ID the stored history keeps for it.
 *
 * A provider may reuse a call ID in a later run. The first use keeps the provider's ID; a later
 * one is stored under a derived ID, and a base already taken gains `-2`, `-3` … in journal order.
 * The journal is the only source of that pair: an ID that merely contains the marker is an ordinary
 * provider ID here unless the journal says a run produced it.
 */
export function journalToolCalls(
  events: readonly unknown[],
): JournalToolCall[] {
  const used = new Set<string>();
  const calls: JournalToolCall[] = [];
  let runId: string | undefined;
  let seenThisRun = new Set<string>();
  for (const raw of events) {
    if (!raw || typeof raw !== "object") continue;
    const event = raw as {
      type?: string;
      runId?: string;
      toolCallId?: string;
    };
    if (event.type === "RUN_STARTED") {
      runId = event.runId;
      seenThisRun = new Set();
      continue;
    }
    if (event.type !== "TOOL_CALL_START") continue;
    const toolCallId = event.toolCallId;
    if (!toolCallId || !runId || seenThisRun.has(toolCallId)) continue;
    seenThisRun.add(toolCallId);
    let visibleId = toolCallId;
    if (used.has(toolCallId)) {
      const identity = { runId, toolCallId };
      const base = displayToolCallId(identity);
      visibleId = base;
      let n = 2;
      while (used.has(visibleId)) visibleId = `${base}-${n++}`;
    }
    used.add(toolCallId);
    used.add(visibleId);
    calls.push({ runId, toolCallId, visibleId });
  }
  return calls;
}

/**
 * Resolve only an exact alias for a known run. An arbitrary ID containing `~r` is an ordinary
 * provider ID unless the actual run journal records the pair. Conflicts fail closed.
 */
export function resolveKnownToolCallId(
  visibleId: string,
  identities: readonly ToolCallIdentity[],
): ToolCallIdentity | undefined {
  if (identities.some((identity) => identity.toolCallId === visibleId))
    return undefined;
  const matches = identities.filter(
    (identity) => displayToolCallId(identity) === visibleId,
  );
  return matches.length === 1 ? matches[0] : undefined;
}
