import { expect, test } from "bun:test";
import { createRunTokens } from "../src/computer/run-tokens";

/**
 * P3 — reissuing a run token for the next command does not revoke the previous one.
 *
 * `headless-tools.ts` asks `runTokens.issue()` for a fresh token on every command and writes
 * it over the same file. The active set is keyed only by run id, so every earlier token for
 * that run stays valid until its own 20-minute expiry or the run's end. A command that copies
 * the file (or a process that reads it before the overwrite) keeps a working bearer for the
 * rest of the run, even though the deployment believes it was "renewed".
 *
 * This is not a cross-person leak: the grant still names the run's person and Bot, and the
 * shared-computer company check remains. It is a theft window on the same run. Fix: key the
 * active grant by a per-command nonce (or revoke the previous token on issue), not only by
 * the run id.
 *
 * Expected failure: the first token still verifies after the second is issued.
 */
test("P3: a command reissue must revoke the previous run token", () => {
  const runTokens = createRunTokens({ secret: "adv234b-reissue" });
  const first = runTokens.issue({
    runId: "run-a",
    userId: "user-a",
    agentId: "agent-a",
  });
  runTokens.issue({
    runId: "run-a",
    userId: "user-a",
    agentId: "agent-a",
  });

  expect(runTokens.verify(first)).toBeNull();
});
