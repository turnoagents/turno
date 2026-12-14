/**
 * #348 adversarial review — a resumed run starts its in-memory guard at zero.
 *
 * `withRunBudget` counts only the calls made after the wrapper was built. A run that is resumed
 * (an approval continuation, a reconnected browser run with the same id) has already spent part of
 * its ceiling in the ledger; admission checks that, but the fresh wrapper does not. A run that spent
 * 90 of a 100 ceiling can spend another full 100 before the guard refuses.
 *
 * Severity: P2 — needs a resumed run and a ceiling the first leg nearly reached; the overshoot is
 * one more ceiling, not unbounded.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { agents, modelCalls, modelCostDaily, users } from "../src/db/schema";
import type { ModelPrice } from "../src/usage/prices";
import { withRunBudget } from "../src/usage/run-budget";
import { createUsageStore } from "../src/usage/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const usage = createUsageStore({ database });
const suite = `rev348-resume-${crypto.randomUUID()}`;
const userId = `${suite}-user`;
const agentId = `${suite}-agent`;
const runId = `${suite}-run`;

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

const usageEntry = {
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
              controller.enqueue({ type: "finish", usage: usageEntry });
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

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: userId, email: `${userId}@test.local` });
  await database.insert(agents).values({
    id: agentId,
    name: "Review Resume Bot",
    type: "built_in",
    configuration: {},
  });
  await usage.setBudget(
    agentId,
    {
      monthlyLimitMicroUsd: null,
      enabled: false,
      limitCurrency: "usd",
      limitOriginalMicro: null,
      limitFxE4: null,
      runLimitMicroUsd: 100,
      runLimitEnabled: true,
    },
    "admin",
  );
  // The first leg of the run already cost 90 of the 100 micro ceiling.
  await usage.record({
    userId,
    agentId,
    runId,
    fxE4: null,
    fxDay: null,
    entries: [
      {
        provider: "test",
        model: "m",
        source: "company_key",
        inputTokens: 90,
        outputTokens: 0,
        costMicroUsd: 90,
        priceId: null,
        priced: true,
        outcome: "ok",
      },
    ],
  });
});

afterAll(async () => {
  await database.delete(modelCalls).where(eq(modelCalls.agentId, agentId));
  await database
    .delete(modelCostDaily)
    .where(eq(modelCostDaily.agentId, agentId));
  await database.delete(users).where(like(users.id, `${suite}%`));
  await database.delete(agents).where(eq(agents.id, agentId));
  await database.$client.close();
});

test("o run retomado parte do que já gastou, não de zero", async () => {
  // Admission allows it: 90 < 100.
  const admission = await usage.budgetRefusal(agentId, "company_key", runId);
  expect(admission).toBeNull();

  const { model, calls } = fakeModel();
  const guarded = withRunBudget(model, {
    limitMicroUsd: async () => 100,
    spentMicroUsd: async () => 90,
    priceFor: async () => PRICE,
  });

  const first = await guarded.doStream({});
  await drain(first.stream as ReadableStream<unknown>);
  // 90 in the ledger + 60 from the first step already crossed 100: no second step may leave.
  await expect(guarded.doStream({})).rejects.toThrow(/spending limit/);
  expect(calls).toHaveLength(1);
});
