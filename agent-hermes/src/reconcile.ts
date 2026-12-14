import type { HermesPort } from "./hermes-client";
import type { HermesRunRegistry } from "./run-registry";

/**
 * What a bridge owes the runs it was carrying when it died.
 *
 * It cannot resume them: the OpenBot stream that carried the events is gone, and a tool call that
 * was parked is no longer held. What it can do is stop any Hermes run still going, and mark every
 * row lost so the server and the UI stop believing it is live. A pending approval is untouched —
 * it lives in PostgreSQL and the server executes it when the person answers.
 *
 * NOTHING IS RE-EXECUTED. A lost run is a new run id when the person asks again, with the history
 * from PostgreSQL; this function only closes the old one.
 */
export async function reconcileAgentHermesRuns(input: {
  registry: HermesRunRegistry;
  hermes: Pick<HermesPort, "getRun" | "stopRun">;
  botId: string;
  log?: (line: Record<string, unknown>) => void;
}): Promise<{ stopped: number; lost: number }> {
  const log = input.log ?? (() => undefined);
  const runs = await input.registry.listActive(input.botId);
  let stopped = 0;
  let lost = 0;
  for (const run of runs) {
    if (!run.hermesRunId) {
      await input.registry.markLost(
        run.openbotRunId,
        "The bridge restarted before Hermes created the run.",
      );
      lost += 1;
      continue;
    }
    let status = "unknown";
    try {
      const answer = await input.hermes.getRun(run.hermesRunId);
      status = typeof answer.status === "string" ? answer.status : "unknown";
    } catch {
      // A Hermes that cannot answer is not proof the run is alive; it is still not ours to keep.
    }
    if (status === "running" || status === "queued") {
      try {
        await input.hermes.stopRun(run.hermesRunId);
        stopped += 1;
      } catch {
        // The run may have finished between the read and the stop. The row is lost either way.
      }
    }
    await input.registry.markLost(
      run.openbotRunId,
      status === "running" || status === "queued"
        ? "The bridge restarted and stopped the orphan run."
        : "The bridge restarted after the Hermes run ended.",
    );
    lost += 1;
  }
  if (runs.length > 0)
    log({
      type: "bridge.runs-reconciled",
      botId: input.botId,
      found: runs.length,
      stopped,
      lost,
    });
  return { stopped, lost };
}
