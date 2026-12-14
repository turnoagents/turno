/**
 * A logout must be fenced across every bridge for the installation. The adapter owns the
 * persistent fence and must keep it closed on a failed operation or a process crash.
 * A local mutex alone is not an admission fence.
 */
export interface HermesDisconnectControl {
  /** Shared across replicas and boot recovery; released if this process dies. */
  withExclusive<T>(work: () => Promise<T>): Promise<T>;
  /** Atomically close admission, fence approval execution, and obtain the old process identity. */
  closeAdmission(): Promise<{ pid: number; generation: string }>;
  /** Best effort: address only the old gateway and abort all outstanding work on signal. */
  requestStopRuns(signal: AbortSignal): Promise<void>;
  /** Stop exactly the previously verified gateway generation; return only once it is dead. */
  stopGateway(old: { pid: number; generation: string }): Promise<void>;
  /** Cancel all affected nonterminal runs and fence pending approvals from execution. */
  cancelRunsAndApprovals(): Promise<void>;
  /** Remove the account from the Hermes pool while its gateway is confirmed stopped. */
  clearCredential(): Promise<void>;
  /** Start the same managed gateway and return its verified new process identity. */
  startGateway(): Promise<{ pid: number; generation: string }>;
  /** Verify the old generation is absent, credential missing and new run cannot resolve it. */
  verifyDisconnected(
    old: { pid: number; generation: string },
    next: { pid: number; generation: string },
  ): Promise<void>;
  /** Only called after every postcondition passed. */
  openAdmission(): Promise<void>;
  /** Persist the outcome of a disconnect that started; a failure here is not swallowed on success. */
  recordAudit(outcome: "disconnected" | "failed"): Promise<void>;
}

/** Orchestration only: no process can be killed without a concrete, ownership-checking adapter. */
export function createHermesDisconnect(
  control: HermesDisconnectControl,
  stopRequestTimeoutMs = 2_000,
) {
  if (!Number.isSafeInteger(stopRequestTimeoutMs) || stopRequestTimeoutMs < 1)
    throw new Error("The graceful stop timeout must be a positive integer.");
  let busy = false;
  return async (): Promise<void> => {
    if (busy) throw new Error("Model account is already being disconnected.");
    busy = true;
    let started = false;
    try {
      await control.withExclusive(async () => {
        started = true;
        const old = await control.closeAdmission();
        if (!Number.isSafeInteger(old.pid) || old.pid <= 1 || !old.generation)
          throw new Error("Gateway identity could not be verified.");
        await control.cancelRunsAndApprovals();
        // A failed stop request does not remove the need to terminate the verified process.
        const abort = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            control.requestStopRuns(abort.signal),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                abort.abort();
                reject(new Error("Graceful stop timed out."));
              }, stopRequestTimeoutMs);
            }),
          ]);
        } catch {
          // The managed gateway termination remains mandatory.
        } finally {
          if (timer) clearTimeout(timer);
        }
        await control.stopGateway(old);
        await control.clearCredential();
        const next = await control.startGateway();
        if (
          !Number.isSafeInteger(next.pid) ||
          next.pid <= 1 ||
          !next.generation ||
          next.pid === old.pid ||
          next.generation === old.generation
        )
          throw new Error("A new gateway process could not be verified.");
        await control.verifyDisconnected(old, next);
        await control.openAdmission();
      });
    } catch (error) {
      // A refusal to start is not a disconnect attempt, so it leaves no row. A started one does.
      if (started) await control.recordAudit("failed").catch(() => undefined);
      throw error;
    } finally {
      // This does not open the persistent fence on error.
      busy = false;
    }
    await control.recordAudit("disconnected");
  };
}
