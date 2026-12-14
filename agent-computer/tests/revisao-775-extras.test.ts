import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createComputerJobRegistry,
  createSandboxBackgroundJobRunner,
} from "../src/background-jobs";

const dirs: string[] = [];
function tempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "turno-775-extra-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("#775 extra attacks", () => {
  test("a setup failure frees the computer slot for the next job", async () => {
    const registry = createComputerJobRegistry();
    const blockingFile = join(tempWorkspace(), "not-a-directory");
    writeFileSync(blockingFile, "x");
    const bad = createSandboxBackgroundJobRunner({
      workspaceDir: blockingFile,
      seatId: "bad",
      computerRegistry: registry,
      maxJobsPerComputer: 1,
      maxJobsPerConversation: 1,
    });
    await expect(
      bad.exec({
        command: "sleep 30",
        background: true,
        threadId: "t",
        agentId: "a",
      }),
    ).rejects.toBeDefined();
    const good = createSandboxBackgroundJobRunner({
      workspaceDir: tempWorkspace(),
      seatId: "good",
      computerRegistry: registry,
      maxJobsPerComputer: 1,
      maxJobsPerConversation: 1,
    });
    try {
      const job = await good.exec({
        command: "sleep 30",
        background: true,
        threadId: "t",
        agentId: "a",
      });
      expect(job.jobId).toBeDefined();
    } finally {
      await good.killAll();
    }
  });

  test("stop and cleanupConversation both free the slot", async () => {
    const registry = createComputerJobRegistry();
    const runner = createSandboxBackgroundJobRunner({
      workspaceDir: tempWorkspace(),
      seatId: "stop",
      computerRegistry: registry,
      maxJobsPerComputer: 1,
      maxJobsPerConversation: 2,
    });
    try {
      const first = await runner.exec({
        command: "sleep 30",
        background: true,
        threadId: "t1",
        agentId: "a",
      });
      await runner.stop({ jobId: first.jobId!, threadId: "t1", agentId: "a" });
      const second = await runner.exec({
        command: "sleep 30",
        background: true,
        threadId: "t2",
        agentId: "a",
      });
      expect(second.jobId).toBeDefined();
      await runner.cleanupConversation({ threadId: "t2" });
      const third = await runner.exec({
        command: "sleep 30",
        background: true,
        threadId: "t3",
        agentId: "a",
      });
      expect(third.jobId).toBeDefined();
    } finally {
      await runner.killAll();
    }
  });
});
