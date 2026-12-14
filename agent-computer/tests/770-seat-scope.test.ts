import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BackgroundJobNotFoundError,
  createSandboxBackgroundJobRunner,
  isProcessAlive,
} from "../src/background-jobs";
import { createWorkspaces } from "../src/workspaces";

const linux = process.platform === "linux";

async function waitFor(
  condition: () => boolean,
  timeoutMs: number,
  intervalMs = 25,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return condition();
}

function makeRunner(workspaceDir: string, seatId: string) {
  return createSandboxBackgroundJobRunner({ workspaceDir, seatId });
}

describe("#770 r4: a runner never kills another seat's job", () => {
  test.skipIf(!linux)(
    "a runner created for another workspace/seat does not sweep a live job",
    async () => {
      const wsA = mkdtempSync(join(tmpdir(), "770-r4-cross-a-"));
      const wsB = mkdtempSync(join(tmpdir(), "770-r4-cross-b-"));
      const a = makeRunner(wsA, "bot-a");
      const job = await a.exec({
        command: "sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      await waitFor(() => isProcessAlive(job.pid!), 1_000);
      const b = makeRunner(wsB, "bot-b");
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(isProcessAlive(job.pid!)).toBe(true);
      expect(
        (
          await a.status({
            jobId: job.jobId!,
            threadId: "thread-a",
            agentId: "bot-a",
          })
        ).status,
      ).toBe("running");
      await a.stop({
        jobId: job.jobId!,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      await a.killAll();
      await b.killAll();
    },
    20_000,
  );

  test.skipIf(!linux)(
    "two seats in one workspace: killAll, cleanup and status of B leave A alone",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-r4-shared-"));
      const a = makeRunner(ws, "bot-a");
      const b = makeRunner(ws, "bot-b");
      const job = await a.exec({
        command: "sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      await waitFor(() => isProcessAlive(job.pid!), 1_000);

      // What /computers/stop and /computers/reset do: existingJobs(botId).killAll().
      expect(await b.killAll()).toEqual({ count: 0, degraded: false });
      // And what ending a conversation does.
      expect(
        await b.cleanupConversation({
          threadId: "thread-a",
          agentId: "bot-a",
        }),
      ).toEqual({ stoppedJobIds: [], count: 0, degraded: false });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(isProcessAlive(job.pid!)).toBe(true);
      expect(
        (
          await a.status({
            jobId: job.jobId!,
            threadId: "thread-a",
            agentId: "bot-a",
          })
        ).status,
      ).toBe("running");

      // B cannot see or stop A's job by id either.
      await expect(
        b.status({
          jobId: job.jobId!,
          threadId: "thread-a",
          agentId: "bot-a",
        }),
      ).rejects.toBeInstanceOf(BackgroundJobNotFoundError);
      await expect(
        b.stop({
          jobId: job.jobId!,
          threadId: "thread-a",
          agentId: "bot-a",
        }),
      ).rejects.toBeInstanceOf(BackgroundJobNotFoundError);

      // The owner still can.
      await a.stop({
        jobId: job.jobId!,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      expect(await waitFor(() => !isProcessAlive(job.pid!), 2_000)).toBe(true);
      await a.killAll();
      await b.killAll();
    },
    20_000,
  );

  test.skipIf(!linux)(
    "the restart sweep ignores marked processes without this scope or from another scope",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-r4-sweep-"));
      const unscoped = spawn("sleep", ["30"], {
        env: { ...process.env, TURNO_JOB_ID: "job_unscoped" },
        stdio: "ignore",
      });
      const otherScope = spawn("sleep", ["30"], {
        env: {
          ...process.env,
          TURNO_JOB_ID: "job_other_scope",
          TURNO_JOB_SCOPE: "/somewhere/else::bot-z",
        },
        stdio: "ignore",
      });
      expect(unscoped.pid).toBeGreaterThan(0);
      expect(otherScope.pid).toBeGreaterThan(0);
      await new Promise((resolve) => setTimeout(resolve, 200));
      const runner = makeRunner(ws, "bot-a");
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(isProcessAlive(unscoped.pid!)).toBe(true);
      expect(isProcessAlive(otherScope.pid!)).toBe(true);
      process.kill(unscoped.pid!, "SIGKILL");
      process.kill(otherScope.pid!, "SIGKILL");
      await runner.killAll();
    },
    15_000,
  );

  test.skipIf(!linux)(
    "a job of this scope is still swept after the wrapper dies (no regression)",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-r4-own-sweep-"));
      const first = makeRunner(ws, "bot-a");
      const job = await first.exec({
        command:
          "setsid sh -c 'sleep 300 & echo $! > grandchild.pid'; sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      const pidPath = join(ws, "grandchild.pid");
      expect(
        await waitFor(() => {
          try {
            return Number(readFileSync(pidPath, "utf8")) > 0;
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      const grandchild = Number(readFileSync(pidPath, "utf8").trim());
      process.kill(job.pid!, "SIGKILL");
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(isProcessAlive(grandchild)).toBe(true);
      // The same seat restarts: its own scoped orphan is swept.
      makeRunner(ws, "bot-a");
      expect(await waitFor(() => !isProcessAlive(grandchild), 2_000)).toBe(
        true,
      );
      await first.killAll();
    },
    15_000,
  );
});

describe("#770 r4: the workspaces layer passes the seat (separate on and off)", () => {
  test.skipIf(!linux)(
    "COMPUTER_SEPARATE_WORKSPACES=off: stop/reset of B leaves A's job alive",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "770-r4-ws-off-"));
      const workspaces = createWorkspaces(root, false, process.env);
      const a = await workspaces.for("bot-a");
      const job = await a.jobs.exec({
        command: "sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      await waitFor(() => isProcessAlive(job.pid!), 1_000);
      const b = await workspaces.for("bot-b");
      // The exact call /computers/stop and /computers/reset make for the seat.
      expect(await workspaces.existingJobs("bot-b").killAll()).toEqual({
        count: 0,
        degraded: false,
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(isProcessAlive(job.pid!)).toBe(true);
      expect(
        (
          await workspaces.existingJobs("bot-a").status({
            jobId: job.jobId!,
            threadId: "thread-a",
            agentId: "bot-a",
          })
        ).status,
      ).toBe("running");
      await a.jobs.stop({
        jobId: job.jobId!,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      await a.jobs.killAll();
      await b.jobs.killAll();
    },
    20_000,
  );

  test.skipIf(!linux)(
    "COMPUTER_SEPARATE_WORKSPACES=on: a new seat's runner does not sweep A's job",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "770-r4-ws-on-"));
      const workspaces = createWorkspaces(root, true, process.env);
      const a = await workspaces.for("bot-a");
      const job = await a.jobs.exec({
        command: "sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      await waitFor(() => isProcessAlive(job.pid!), 1_000);
      const b = await workspaces.for("bot-b");
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(isProcessAlive(job.pid!)).toBe(true);
      await a.jobs.stop({
        jobId: job.jobId!,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      await a.jobs.killAll();
      await b.jobs.killAll();
    },
    20_000,
  );
});
