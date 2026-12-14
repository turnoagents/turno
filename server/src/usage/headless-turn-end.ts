import type { TokenUsage } from "@ag-ui/core";

/** What a headless turn's end reports; see `onRunEnd` in `@openbot/toolkit/run-turn`. */
export type HeadlessTurnEnd = {
  runId: string;
  ownerUserId: string;
  agentId: string;
  threadId: string;
  budgetRunId?: string;
  usage?: unknown[];
  outcome: "ok" | "error";
};

/**
 * The end of a headless turn (routine, subagent, check-in): record what it used, then revoke its run
 * token. The terminal event's usage first; when it carried none (a subagent's, #348 r5), what the
 * guard saw the run's own calls use. Recorded first and on its own, so a failed revocation never
 * costs the ledger a paid call, and the revocation still runs when recording fails.
 */
export function createHeadlessTurnEnd(deps: {
  record: (input: {
    actorId: string;
    agentId: string;
    threadId: string | null;
    runId: string | null;
    usage: TokenUsage[];
    outcome: "ok" | "error";
  }) => Promise<void>;
  endRunToken: (end: HeadlessTurnEnd) => Promise<void>;
  takeRunUsage: (runId: string) => TokenUsage[];
}) {
  return async (end: HeadlessTurnEnd): Promise<void> => {
    const seen = deps.takeRunUsage(end.runId);
    const usage =
      end.usage && end.usage.length > 0 ? (end.usage as TokenUsage[]) : seen;
    try {
      if (usage.length > 0)
        await deps.record({
          actorId: end.ownerUserId,
          agentId: end.agentId,
          threadId: end.threadId,
          runId: end.budgetRunId ?? end.runId,
          usage,
          outcome: end.outcome,
        });
    } finally {
      await deps.endRunToken(end);
    }
  };
}
