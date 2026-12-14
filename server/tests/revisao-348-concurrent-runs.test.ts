/**
 * #348 r2 adversarial review — two runs of the same Bot share one global "active run".
 *
 * `runAdmissionRefusal` calls `activateRunBudget(agentId, runId)`, which stores ONE run id per
 * agent in a Map. `withRunBudget` looks that Map up on every model call. Two concurrent runs of the
 * same Bot (two conversations, a routine and a chat) therefore overwrite each other: run A's next
 * step is charged to run B's guard, and A can spend B's fresh ceiling.
 *
 * The fix is to bind the run to the wrapper (or to async-local storage), not to the agent.
 *
 * Severity: P1 — cross-talk between two ordinary runs of the same Bot; the cap of one can be spent
 * by the other, and the person sees the wrong run refused.
 */
import { expect, test } from "bun:test";
import type { ModelPrice } from "../src/usage/prices";
import { activateRunBudget, withRunBudget } from "../src/usage/run-budget";

const PRICE: ModelPrice = {
  id: "review",
  provider: "test",
  model: "m",
  inputMicroUsdPerMillion: 1_000_000,
  outputMicroUsdPerMillion: 0,
  cacheReadMicroUsdPerMillion: null,
  cacheWriteMicroUsdPerMillion: null,
  source: "admin",
  effectiveFrom: new Date(0),
};

const usage = {
  inputTokens: { total: 60, noCache: 60, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};

function fakeModel() {
  const calls: unknown[] = [];
  return {
    calls,
    model: {
      provider: "test",
      modelId: "m",
      specificationVersion: "v2",
      doStream: async (params: unknown) => {
        calls.push(params);
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "finish", usage });
              controller.close();
            },
          }),
        };
      },
    },
  };
}

async function drain(stream: ReadableStream<unknown>) {
  const reader = stream.getReader();
  for (;;) {
    const { done } = await reader.read();
    if (done) break;
  }
}

test("duas execuções do mesmo agente não podem trocar de teto", async () => {
  const { model, calls } = fakeModel();
  const guardA = withRunBudget(model, {
    agentId: "review-agent",
    runId: "run-a",
    limitMicroUsd: async () => 100,
    priceFor: async () => PRICE,
  });

  activateRunBudget("review-agent", "run-a", "run-a");
  const firstA = await guardA.doStream({});
  await drain(firstA.stream as ReadableStream<unknown>);

  // Run B starts in another conversation while A is still going.
  activateRunBudget("review-agent", "run-b", "run-b");

  // A's second step must be held against run A (60 + 60 > 100) and refused. With the global map,
  // it reads run B's empty guard and leaves.
  let refused = false;
  try {
    const secondA = await guardA.doStream({});
    await drain(secondA.stream as ReadableStream<unknown>);
  } catch {
    refused = true;
  }
  if (!refused) throw new Error("run A spent from run B's fresh ceiling");
  expect(calls).toHaveLength(1);
});
