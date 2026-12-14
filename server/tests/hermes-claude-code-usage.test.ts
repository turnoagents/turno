import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

/**
 * #669: the usage helper's own rule — the provider refusing the renewal for good (`invalid_grant`)
 * is `login_expired`, and every other failure is a failed read. The Python suite drives `main()`
 * against the runtime's real behaviour (warning, fingerprint, None, no exception) with stand-ins,
 * so the system Python runs it, as the policy test beside this one already does.
 */
const python = process.env.TURNO_PYTHON?.trim() || "python3";
const available =
  spawnSync(python, ["--version"], { stdio: "ignore" }).status === 0;
const pythonTest = available ? test : test.skip;

pythonTest(
  "a refused renewal is login_expired, and a failed read is not",
  () => {
    const result = spawnSync(
      python,
      [join(import.meta.dir, "hermes-claude-code-usage.test.py")],
      { encoding: "utf8" },
    );
    // `unittest` writes its summary to stderr; the exit code and the final "OK" are the proof.
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("OK");
    expect(result.stderr).not.toContain("FAILED");
    expect(result.stdout).toBe("");
  },
);
