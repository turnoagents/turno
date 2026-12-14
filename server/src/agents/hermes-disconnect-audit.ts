import { type AuditStore, recordAuditEvent } from "../audit";

export type DisconnectOutcome = "disconnected" | "failed";

/**
 * One row per disconnect attempt that started, in the same table and shape as other credential
 * changes: `credential.revoked`, with the action and the result in the payload. No new event type.
 * The actor is the administrator who asked; the target is this company's account for the provider.
 *
 * `outcome` rather than `result`: `result` is a sensitive key in `redactAuditPayload`, so a payload
 * that used it would be stored as `[REDACTED]` and the trail would lose the only field that says
 * whether the account was disconnected. Boot recovery adds `recovered` and the owner id of the
 * interrupted attempt so a retried recovery can be deduplicated.
 */
export function createHermesDisconnectAudit(options: {
  store: AuditStore;
  installation: string;
  provider: string;
  /** Default actor; a request-time actor overrides it in `record`. */
  actorUserId?: string | null;
}) {
  return {
    async record(
      outcome: DisconnectOutcome,
      extra: {
        actorUserId?: string | null;
        recovered?: boolean;
        recoveryOwner?: string;
      } = {},
    ): Promise<void> {
      const actor = extra.actorUserId ?? options.actorUserId ?? undefined;
      await recordAuditEvent(options.store, {
        eventType: "credential.revoked",
        targetType: "model_account",
        targetId: `${options.installation}:${options.provider}`,
        ...(actor ? { actorUserId: actor } : {}),
        payload: {
          action: "model_account.disconnect",
          installation: options.installation,
          provider: options.provider,
          outcome,
          ...(extra.recovered ? { recovered: true } : {}),
          ...(extra.recoveryOwner
            ? { recoveryOwner: extra.recoveryOwner }
            : {}),
        },
      });
    },
  };
}
