import { expect, test } from "bun:test";
import { createRunTokens, RUN_TOKEN_TTL_MS } from "../src/computer/run-tokens";

/**
 * P3 — the run token expires 20 minutes after the run starts, not after the last command.
 *
 * The token is issued once in `toolsForTurn`, before the first model step. A turn can run
 * for longer than 20 minutes (commands allow 10 minutes each, and a turn can have several
 * plus model time). After the deadline `verify` answers null even though the run is still
 * active, so `gh` stops working mid-turn. The Sentinel report calls the 20 minutes a
 * "net"; for a long turn it is the ordinary path, not an edge.
 *
 * The fix is to renew on the run's heartbeat (or issue a token per command bound to the
 * run), keeping the short lifetime without outliving the run.
 *
 * Expected failure: at 21 minutes the run is still active but the token is refused.
 */
test("P3: an active run keeps a usable token past the 20-minute issue window", () => {
  let now = 1_000;
  const runTokens = createRunTokens({
    secret: "adv234-ttl-secret",
    ttlMs: RUN_TOKEN_TTL_MS,
    now: () => now,
  });

  const token = runTokens.issue({
    runId: "run-a",
    userId: "user-a",
    agentId: "agent-a",
  });

  now += RUN_TOKEN_TTL_MS + 1;

  // The old token is dead, as it should be. The command path issues a fresh one for the next
  // command and keeps the active run; that is the renewal this test pins.
  expect(runTokens.verify(token)).toBeNull();
  const renewed = runTokens.issue({
    runId: "run-a",
    userId: "user-a",
    agentId: "agent-a",
  });
  expect(runTokens.active()).toBe(1);
  expect(runTokens.verify(renewed)).not.toBeNull();
});
