/**
 * Recoverable call IDs, and a cache of IDs this browser renamed.
 *
 * A provider can reuse a tool call id in a later run of one conversation. `@ag-ui/client` folds such
 * a call into the first assistant message that carries the id, so the later run never gets a message
 * of its own: its arguments are appended to the earlier call's, and a run that stops for a person's
 * approval leaves no line for the card to hang on. `reused-call-ids.ts` renames the later ones for
 * this browser only; this is the record that lets everything else find the original again.
 *
 * The alias is derivable: `<provider id>~r<run id>`. A page reload loses every map, so the text
 * carries the pair. The server never parses it; it keeps the pair from the run journal, which is
 * what keeps a provider id that happens to contain `~r` intact on the backend.
 *
 * Kept apart from the middleware so the screens that read it — the approval card looks a request up
 * by the id it was filed under — do not pull in the event pipeline.
 */

const MARKER = "~r";

/** The provider's id inside an alias, or undefined for an id that is not one of ours. */
function derivedOriginal(callId: string): string | undefined {
  const at = callId.lastIndexOf(MARKER);
  return at > 0 ? callId.slice(0, at) : undefined;
}

/** The part after the marker: the run, with `-2`, `-3` … when two runs produced the same base. */
function derivedSuffix(callId: string, original: string): string {
  return callId.slice(original.length + MARKER.length);
}

const MAX_CALL_ID_ALIAS_ENTRIES = 2_000;

const originalOf = new Map<string, { serverId: string; runId: string }>();

/**
 * A renamed call id, the id the server and the provider issued for it, and the run it belongs to.
 *
 * The run is kept because the rename exists to tell two runs apart: a request filed under the
 * provider's id belongs to the run that reused it, and must not answer for the run before.
 */
export function rememberCallId(
  localId: string,
  serverId: string,
  runId: string,
): void {
  originalOf.delete(localId);
  if (originalOf.size >= MAX_CALL_ID_ALIAS_ENTRIES) {
    const oldest = originalOf.keys().next().value;
    if (oldest !== undefined) originalOf.delete(oldest);
  }
  originalOf.set(localId, { serverId, runId });
}

/** The id the server knows this call by: its own, or the provider's for one this browser renamed. */
export function serverCallId(callId: string): string {
  return originalOf.get(callId)?.serverId ?? derivedOriginal(callId) ?? callId;
}

/**
 * The provider's id this renamed call is filed under, for the run that made it — and nothing for any
 * other run, which has its own row and its own request.
 */
export function filedUnderFor(
  callId: string,
  runId: string | undefined,
): string | undefined {
  const alias = originalOf.get(callId);
  if (alias) {
    return runId === undefined || runId === alias.runId
      ? alias.serverId
      : undefined;
  }
  const original = derivedOriginal(callId);
  if (original === undefined) return undefined;
  if (runId === undefined) return original;
  const suffix = derivedSuffix(callId, original);
  return suffix === runId || suffix.startsWith(`${runId}-`)
    ? original
    : undefined;
}

/** Whether this browser renamed the call, which is what makes the lookup by original necessary. */
export function renamedCall(callId: string): boolean {
  return originalOf.has(callId) || derivedOriginal(callId) !== undefined;
}

/** Test seam: the page-wide record, cleared so one file's runs do not leak into the next. */
export function forgetCallIdsForTests(): void {
  forgetAliases();
}

/** The same, for `reused-call-ids.ts`, which keeps its own record of what it renamed. */
export function forgetAliases(): void {
  originalOf.clear();
}
