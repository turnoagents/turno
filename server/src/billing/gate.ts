import type { BillingProvider } from "./provider";

export const PLAN_REQUIRED_CODE = "plan_required";
export const PLAN_REQUIRED_MESSAGE =
  "Ligue um plano para os seus agentes rodarem na nuvem. / Connect a plan for your agents to run in the cloud.";

/** The turn stops before its model: the workspace is in the cloud and has no active plan. */
export class PlanRequiredError extends Error {
  readonly code = PLAN_REQUIRED_CODE;
  constructor(message = PLAN_REQUIRED_MESSAGE) {
    super(message);
    this.name = "PlanRequiredError";
  }
}

/**
 * The server-side paywall gate.
 *
 * TWO SWITCHES, NOT ONE. `cloud` says this is the hosted product; `enforce` says the checkout is
 * ready. Until #259 lands, `enforce` is off everywhere, so a cloud deployment keeps working the day
 * it ships. Only an explicit `OPENBOT_PAYWALL_ENFORCE=true` turns the gate on.
 *
 * Administrators and the installation's owners are exempt in the read path, so a mistake in billing
 * can never lock the people who run the deployment out of it.
 */
export function createPlanGate(deps: {
  cloud: boolean;
  enforce: boolean;
  provider: BillingProvider;
  exempt?: (userId: string) => Promise<boolean>;
}) {
  return async (userId: string): Promise<string | null> => {
    if (!deps.cloud || !deps.enforce) return null;
    try {
      if (await deps.exempt?.(userId)) return null;
      return (await deps.provider.status(userId)) === "active"
        ? null
        : PLAN_REQUIRED_MESSAGE;
    } catch {
      // A billing read that failed is not a reason to let a cloud run through; fail closed.
      return PLAN_REQUIRED_MESSAGE;
    }
  };
}
