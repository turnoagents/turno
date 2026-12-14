import { expect, test } from "bun:test";
import { reconcileAgentHermesRuns } from "../src/reconcile";
import type { HermesRunRecord, HermesRunRegistry } from "../src/run-registry";

function row(
  openbotRunId: string,
  hermesRunId: string | null,
): HermesRunRecord {
  return {
    openbotRunId,
    threadId: `t-${openbotRunId}`,
    botId: "bot",
    actorId: "person",
    hermesRunId,
    sessionId: `t-${openbotRunId}`,
    sessionGeneration: 1,
    lastSeq: 1,
    status: "running",
    approvalId: null,
    error: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

test("a bridge restart stops Hermes runs still going and marks every active row lost", async () => {
  const lost: { id: string; reason: string }[] = [];
  const stopped: string[] = [];
  const registry: HermesRunRegistry = {
    register: async () => undefined,
    get: async () => null,
    listActive: async () => [
      row("no-hermes", null),
      row("still-running", "hermes-live"),
      row("already-done", "hermes-done"),
      row("unreachable", "hermes-gone"),
    ],
    acquireLease: async () => ({ state: "acquired" as const }),
    renewLease: async () => true,
    releaseLease: async () => true,
    markLost: async (id, reason) => {
      lost.push({ id, reason });
    },
  };
  const result = await reconcileAgentHermesRuns({
    registry,
    botId: "bot",
    hermes: {
      getRun: async (runId) => {
        if (runId === "hermes-live") return { status: "running" };
        if (runId === "hermes-done") return { status: "completed" };
        throw new Error("not found");
      },
      stopRun: async (runId) => {
        stopped.push(runId);
      },
    },
  });
  expect(result).toEqual({ stopped: 1, lost: 4 });
  expect(stopped).toEqual(["hermes-live"]);
  expect(lost.map((entry) => entry.id).sort()).toEqual([
    "already-done",
    "no-hermes",
    "still-running",
    "unreachable",
  ]);
  expect(lost.find((entry) => entry.id === "still-running")?.reason).toContain(
    "orphan",
  );
});
