import { expect, test } from "bun:test";
import { runTokenSecretId } from "../src/computer/run-token-file";

/**
 * P3 — a long, client-supplied run id makes the secret id the computer refuses.
 *
 * `run-turn.ts` adopts `suppliedRunId` when the caller sends one, and the new
 * `runTokenSecretId` prefixes it with `turno-run-`. The computer's secret route only
 * accepts `[A-Za-z0-9_-]{1,64}` (`agent-computer/src/secrets.ts`, `ID`), so a run id
 * longer than 54 characters produces an id the computer rejects. `putRunTokenFile`
 * swallows the error and answers null; every `gh` in that run then says the run token is
 * missing. A caller can disable GitHub for its own run (or, with a shared run id, for
 * another run) with a long id.
 *
 * The fix is to validate or hash the run id into the secret id, so any run id the runtime
 * accepts names a file the computer can create.
 *
 * Expected failure: the id for a 60-character run id is 70 characters, over the limit.
 */
test("P3: a client-supplied run id cannot exceed the computer's 64-character secret id", () => {
  const id = runTokenSecretId("x".repeat(60));
  expect(id.length).toBeLessThanOrEqual(64);
  expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
});
