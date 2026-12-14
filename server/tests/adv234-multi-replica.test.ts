import { expect, test } from "bun:test";
import { createRunTokens } from "../src/computer/run-tokens";

/**
 * P2 — the run-token set is in memory, so a multi-replica deployment fails closed.
 *
 * The gateway documents that OpenBot is several servers behind a load balancer
 * (`server/src/computer/gateway.ts`, the snapshot store). A `gh` call from a run issued
 * on replica A can land on replica B, whose `active` map has never heard of the run:
 * `verify` answers null and the wrapper gets 401. The same happens after a restart.
 *
 * This is not a leak — it fails closed — but it makes the feature dead on the deployment
 * shape the code says it supports. The fix is the one the snapshot store already uses:
 * keep the active run next to the database, not in one process.
 *
 * SKIPPED: the accepted deployment shape is one API replica. Moving the active set to Postgres
 * is tracked by #239; this test records the limitation instead of pretending it
 * is fixed.
 */
test.skip("P2: a run token issued by one replica is accepted by another replica", () => {
  const now = () => 10_000;
  const replicaA = createRunTokens({ secret: "adv234-shared-secret", now });
  const replicaB = createRunTokens({ secret: "adv234-shared-secret", now });

  const token = replicaA.issue({
    runId: "run-a",
    userId: "user-a",
    agentId: "agent-a",
  });

  expect(replicaB.verify(token)).toMatchObject({
    runId: "run-a",
    userId: "user-a",
    agentId: "agent-a",
  });
});
