/** Operations must be idempotent: the process may die after any one has completed. */
export interface HermesBootRecoveryControl {
  recoverDisconnecting(
    finish: (owner: string) => Promise<void>,
  ): Promise<boolean>;
  cancelRunsAndApprovals(): Promise<void>;
  /** Stop the old gateway if it is alive and confirm its death. */
  stopGateway(): Promise<void>;
  clearCredential(): Promise<void>;
  /** Verify pool absence, start an empty gateway, and confirm no credential can resolve. */
  startAndVerify(): Promise<void>;
  /** Persist a deduplicated audit row for this specific interrupted disconnect. */
  auditRecovery(owner: string): Promise<void>;
}

/** The fence is opened by recoverDisconnecting only after every step succeeds. */
export function recoverHermesOnBoot(
  control: HermesBootRecoveryControl,
): Promise<boolean> {
  return control.recoverDisconnecting(async (owner) => {
    await control.cancelRunsAndApprovals();
    await control.stopGateway();
    await control.clearCredential();
    await control.startAndVerify();
    await control.auditRecovery(owner);
  });
}
