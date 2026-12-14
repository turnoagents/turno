import type { TurnAdmission } from "@openbot/toolkit/ports";
import { headlessTurnRefusal } from "../admin/controls";
import { PlanRequiredError } from "../billing/gate";
import { guardBotTurn } from "./lifecycle";

/**
 * The server's admission for a headless turn: the plan gate, the pause guard, then the enterprise
 * controls.
 *
 * The plan check is the same function the HTTP run uses (`billing/gate.ts`); it is wired at boot
 * with `configurePlanGate`, so both paths share the cloud/enforce/exemption rule. Off by default.
 */
export function createServerTurnAdmission(
  deps: {
    plan?: (userId: string) => Promise<string | null>;
    guard?: typeof guardBotTurn;
    refuse?: typeof headlessTurnRefusal;
  } = {},
): TurnAdmission {
  return async ({
    ownerUserId,
    agentId,
    threadId,
    runId,
    budgetRunId,
    model,
    signal,
  }) => {
    const planRefusal = await deps.plan?.(ownerUserId);
    if (planRefusal) throw new PlanRequiredError(planRefusal);
    // Paused Bots do not start; a pause while running aborts this signal. See agents/lifecycle.ts.
    const admitted = await (deps.guard ?? guardBotTurn)({
      ownerUserId,
      agentId,
      signal,
    });
    // "Use Bots", the model allowlist and both spending ceilings, which a browser run meets at the
    // HTTP gate. No headless turn crosses that gate, so every one of them meets the same check here
    // instead, with the run id so a per-run ceiling sees what this run already spent.
    const refused = await (deps.refuse ?? headlessTurnRefusal)({
      ownerUserId,
      agentId,
      threadId,
      runId,
      budgetRunId,
      ...(model ? { model } : {}),
    });
    if (refused) {
      const error = new Error(refused);
      error.name = "CapabilityRefusedError";
      throw error;
    }
    return admitted;
  };
}

let planGate: ((userId: string) => Promise<string | null>) | undefined;

/** Set at boot with the same gate the HTTP run uses. */
export function configurePlanGate(
  gate: (userId: string) => Promise<string | null>,
): void {
  planGate = gate;
}

export const serverTurnAdmission = createServerTurnAdmission({
  plan: async (userId) => (planGate ? planGate(userId) : null),
});
