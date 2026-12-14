const CLAIM_PROGRESS_STEPS = ["received", "installing", "linking"] as const;

export type ClaimProgressStep = (typeof CLAIM_PROGRESS_STEPS)[number];

const CLAIM_PROGRESS_STEP_SET = new Set<string>(CLAIM_PROGRESS_STEPS);

export function isClaimProgressStep(
  value: unknown,
): value is ClaimProgressStep {
  return typeof value === "string" && CLAIM_PROGRESS_STEP_SET.has(value);
}

const CLAIM_STEP_ORDER: Record<ClaimProgressStep, number> = {
  received: 0,
  installing: 1,
  linking: 2,
};

/**
 * Pure monotonic claim progress transition guard (#815):
 * - Once failed, only a fresh `received` step (new retry) may clear the failure; late `installing`
 *   or `linking` updates are ignored.
 * - Steps never move backwards (`received` -> `installing` -> `linking`).
 */
export function resolveClaimProgressTransition(
  current: {
    progressStep: string | null;
    failedAt: Date | null;
    failedCode: string | null;
    failedMessage: string | null;
  },
  incomingStep: ClaimProgressStep,
):
  | { accept: true; clearFailure: boolean }
  | {
      accept: false;
      state: "failed" | "installing";
      step?: ClaimProgressStep;
      code?: string;
      message?: string;
    } {
  if (current.failedAt !== null) {
    if (incomingStep === "received") {
      return { accept: true, clearFailure: true };
    }
    return {
      accept: false,
      state: "failed",
      code: current.failedCode ?? "install_failed",
      message: current.failedMessage ?? "Installation failed on the server.",
    };
  }
  if (isClaimProgressStep(current.progressStep)) {
    if (
      CLAIM_STEP_ORDER[incomingStep] < CLAIM_STEP_ORDER[current.progressStep]
    ) {
      return {
        accept: false,
        state: "installing",
        step: current.progressStep,
      };
    }
  }
  return { accept: true, clearFailure: false };
}
