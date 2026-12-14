import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

/**
 * The native-tool denial and the clean child environment are the security properties of the
 * Antigravity plan. The pure policy has no Hermes or `openai` import, so this runs with the system
 * Python even where the gateway runtime is not installed.
 */
const python = process.env.M5C_POLICY_PYTHON?.trim() || "python3";
const available =
  spawnSync(python, ["--version"], { stdio: "ignore" }).status === 0;
const policyTest = available ? test : test.skip;

policyTest(
  "Antigravity native tools are denied, the Platform MCP is allowed and the child is clean",
  () => {
    const result = spawnSync(
      python,
      [
        join(
          import.meta.dir,
          "..",
          "scripts",
          "hermes-antigravity-plugin",
          "tests",
          "test_policy.py",
        ),
      ],
      { encoding: "utf8" },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("ok");
  },
);
