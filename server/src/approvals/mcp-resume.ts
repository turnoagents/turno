import type { ApprovalService } from "./service";
import type { ApprovalAction } from "./types";

/**
 * Carry out an approval that came from the Platform MCP server.
 *
 * The parked `tools/call` normally re-enters the action's own gate and does this itself. This is the
 * fallback for when it cannot: the bridge died, the server restarted, or the wait ended with
 * `approval_pending`. The approval is still in PostgreSQL, so the decision is still the authority.
 *
 * No conversation is continued here — a remote AG-UI run that lost its stream cannot be resumed by
 * this process. The action is carried out once, its result is saved on the approval, and the parked
 * call, if it is still alive, reads the same result rather than executing again. `validate` is the
 * stored action itself: the decision is what authorises it now, and re-running the live policy would
 * let a rule changed after the decision silently turn an approved action into a refusal.
 */
export async function resumeMcpApproval(
  service: ApprovalService,
  ownerUserId: string,
  approvalId: string,
  execute: (action: ApprovalAction) => Promise<unknown>,
  refusal?: (action: ApprovalAction) => Promise<string | null>,
): Promise<void> {
  await service.resume(ownerUserId, approvalId, {
    ...(refusal ? { refusal } : {}),
    validate: async (action) => action,
    execute,
    continue: async () => undefined,
  });
}
