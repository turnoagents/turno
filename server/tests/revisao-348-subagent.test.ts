/**
 * #348 adversarial review — a subagent's spend does not count against the parent run.
 *
 * `agents/subagent.ts` starts every subagent with `agentId: parent.botId` and a brand-new
 * `runId: crypto.randomUUID()`. The per-run ceiling is summed by `(agentId, runId)`, so the
 * parent's ceiling sees none of it, and the subagent gets a fresh ceiling of its own. A run that
 * starts four subagents (the tool description invites several in one step) can spend five times the
 * configured limit.
 *
 * Severity: P1 — the multiplication is built into a normal feature and needs no exploit.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { agents, modelCalls, modelCostDaily, users } from "../src/db/schema";
import { createUsageStore } from "../src/usage/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const usage = createUsageStore({ database });
const suite = `rev348-subagent-${crypto.randomUUID()}`;
const userId = `${suite}-user`;
const agentId = `${suite}-agent`;
const parentRun = `${suite}-parent`;
const childRun = `${suite}-child`;

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: userId, email: `${userId}@test.local` });
  await database.insert(agents).values({
    id: agentId,
    name: "Review Subagent Bot",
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
  for (const runId of [parentRun, childRun]) {
    await usage.record({
      userId,
      agentId,
      runId,
      ...(runId === childRun ? { budgetRunId: parentRun } : {}),
      fxE4: null,
      fxDay: null,
      entries: [
        {
          provider: "test",
          model: "m",
          source: "company_key",
          inputTokens: 60,
          outputTokens: 0,
          costMicroUsd: 60,
          priceId: null,
          priced: true,
          outcome: "ok",
        },
      ],
    });
  }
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

test("o gasto do subagente conta no teto do run que o iniciou", async () => {
  // The subagent's calls land under its own run id but the same agent; together they are 120 micro
  // against a 100 ceiling. The parent's admission must refuse the next step.
  const refusal = await usage.budgetRefusal(agentId, "company_key", parentRun);
  expect(refusal).not.toBeNull();
  expect(refusal?.scope).toBe("run");
});
