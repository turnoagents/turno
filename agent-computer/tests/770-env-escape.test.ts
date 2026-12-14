/**
 * Sentinel's attack from the #770 r2 review: a child that clears the environment must not escape
 * the stop. Kept verbatim apart from the input typing; the r3 subreaper handles it.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSandboxBackgroundJobRunner,
  isProcessAlive,
} from "../src/background-jobs";

/** Zombies are not running processes: the same rule the product uses (#770 r4, P3). */
function alive(pid: number): boolean {
  return isProcessAlive(pid);
}

describe("Sentinel attack on #770 r2 env marker", () => {
  test.skipIf(process.platform !== "linux")(
    "a child that clears the environment cannot escape stop",
    async () => {
      const workspaceDir = mkdtempSync(join(tmpdir(), "770-env-"));
      const runner = createSandboxBackgroundJobRunner({ workspaceDir });
      const started = await runner.exec({
        threadId: "thread",
        agentId: "agent",
        command: "env -i setsid sh -c 'sleep 300' & echo $!",
        background: true,
        timeoutMs: 5_000,
      });
      expect(started.jobId).toBeDefined();
      await new Promise((resolve) => setTimeout(resolve, 400));
      const status = await runner.status({
        threadId: "thread",
        agentId: "agent",
        jobId: started.jobId!,
      });
      const pid = Number((status.stdout ?? "").trim().split("\n")[0]);
      expect(pid).toBeGreaterThan(0);
      await runner.stop({
        threadId: "thread",
        agentId: "agent",
        jobId: started.jobId!,
      });
      await new Promise((resolve) => setTimeout(resolve, 900));
      expect(alive(pid)).toBe(false);
    },
    10_000,
  );
});
