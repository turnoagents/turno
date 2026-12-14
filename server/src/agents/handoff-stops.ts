/**
 * The hops this replica is delivering right now, for a person's Stop.
 *
 * A hop is a turn nobody is watching: the asking Bot has already said it handed the work over, and
 * the addressed Bot runs in a scratch thread. The person's Stop reaches the asking run and nothing
 * else, so without this registry the helper keeps "Trabalhando…" and its answer lands after the
 * person asked for silence (#602).
 *
 * The queue row is the shared truth: another replica's Stop marks it finished, and that replica's
 * delivery sees the claim lapse. This map only makes the common case immediate, on the replica that
 * is running the delivery. Keyed by the queue key, the same id the person's Stop carries.
 */
const active = new Map<string, AbortController>();

/** A delivery about to run. The controller aborts the addressed Bot's turn on a Stop. */
export function registerHandoffStop(
  key: string,
  controller: AbortController,
): void {
  active.set(key, controller);
}

/** The delivery is over, however it ended. */
export function forgetHandoffStop(key: string): void {
  active.delete(key);
}

/**
 * Stop the delivery for this hop, if this replica has it. False means the row is not being
 * delivered here (it is queued, finished, or on another replica); the row's own state still stops
 * it from being claimed, and the other replica's renewal ends it.
 */
export function abortHandoffDelivery(key: string): boolean {
  const controller = active.get(key);
  if (!controller) return false;
  controller.abort();
  return true;
}

/** Tests only: whether a key is being delivered on this replica. */
export function isHandoffDeliveryActive(key: string): boolean {
  return active.has(key);
}
