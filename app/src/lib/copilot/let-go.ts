import type { AbstractAgent } from "@/lib/turno-chat";

/**
 * Let go of a run here without stopping it on the server: the steps this browser would take for it
 * are not taken, and no run of this browser's follows it, while the run itself goes on.
 *
 * A RUN LET GO OF IS NOT A RUN THAT ENDED. Letting go of a run's stream ends the browser's copy of
 * the run, and the SDK then takes every step the run asked of this browser that has no result yet,
 * and starts the turn's next run with them. For a run the server is still running, that is a step
 * the server is taking itself (a computer step), taken a second time here from arguments half
 * heard, and a second run started beside the server's own. The SDK's Stop would prevent it but also
 * stops the run on the server, so only its half that belongs to this browser is used: the run's
 * signal here, which the SDK checks before it takes any step.
 *
 * Ported from CopilotKit/OpenBot, #2419 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
 */
export function letGoHere(
  copilotkit: object,
  agent: Pick<AbstractAgent, "detachActiveRun">,
): void {
  const handler = (
    copilotkit as {
      runHandler?: { abortAgentRuns?: (agent: unknown) => void };
    }
  ).runHandler;
  try {
    handler?.abortAgentRuns?.(agent);
  } catch {
    // A run already over here has nothing to let go of.
  }
}
