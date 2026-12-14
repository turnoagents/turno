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

describe("Sentinel attack on #770 process-group death", () => {
  test("a setsid child cannot escape stop", async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), "770-setsid-"));
    const runner = createSandboxBackgroundJobRunner({ workspaceDir });
    const started = await runner.exec({
      threadId: "thread",
      agentId: "agent",
      command: "setsid sh -c 'sleep 300' & echo $!",
      background: true,
      timeoutMs: 5_000,
    });
    expect(started.jobId).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 300));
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
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(alive(pid)).toBe(false);
  }, 10_000);
});

test.skipIf(process.platform !== "linux")(
  "a setsid child cannot escape cleanup after a runner restart",
  async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), "770-setsid-restart-"));
    const first = createSandboxBackgroundJobRunner({ workspaceDir });
    const started = await first.exec({
      threadId: "thread-restart",
      agentId: "agent",
      command: "setsid sh -c 'sleep 300' & echo $!; sleep 300",
      background: true,
      timeoutMs: 5_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const status = await first.status({
      threadId: "thread-restart",
      agentId: "agent",
      jobId: started.jobId!,
    });
    const pid = Number((status.stdout ?? "").trim().split("\n")[0]);
    expect(pid).toBeGreaterThan(0);

    // A new agent-computer process reads the job from disk and cleans the conversation.
    const restarted = createSandboxBackgroundJobRunner({ workspaceDir });
    const cleaned = await restarted.cleanupConversation({
      threadId: "thread-restart",
      agentId: "agent",
    });
    expect(cleaned.count).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(alive(pid)).toBe(false);
    await first.killAll();
    await restarted.killAll();
  },
  15_000,
);

test.skipIf(process.platform !== "linux")(
  "a marked child whose job died is swept when a new runner starts",
  async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), "770-setsid-sweep-"));
    const first = createSandboxBackgroundJobRunner({ workspaceDir });
    const started = await first.exec({
      threadId: "thread-sweep",
      agentId: "agent",
      command: "setsid sh -c 'sleep 300' & echo $!; sleep 300",
      background: true,
      timeoutMs: 5_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const status = await first.status({
      threadId: "thread-sweep",
      agentId: "agent",
      jobId: started.jobId!,
    });
    const pid = Number((status.stdout ?? "").trim().split("\n")[0]);
    expect(pid).toBeGreaterThan(0);

    // The job shell dies without recording an exit; the marked setsid child stays alive.
    process.kill(started.pid as number, "SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(alive(pid)).toBe(true);

    // A fresh runner over the same workspace sweeps the marked orphan. `isProcessAlive` treats a
    // zombie as dead; the container's PID 1 is Bun, while production's s6 reaps it.
    createSandboxBackgroundJobRunner({ workspaceDir });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(isProcessAlive(pid)).toBe(false);
    await first.killAll();
  },
  15_000,
);
