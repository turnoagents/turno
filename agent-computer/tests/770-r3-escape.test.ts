import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSandboxBackgroundJobRunner,
  isProcessAlive,
} from "../src/background-jobs";
import {
  readLinuxProcStat,
  signalProcessAtStartTime,
  terminateLinuxProcessTree,
} from "../src/process-tree";

const linux = process.platform === "linux";

function alive(pid: number): boolean {
  return isProcessAlive(pid);
}

function readPid(path: string): number {
  return Number(readFileSync(path, "utf8").trim());
}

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

function ppidOf(pid: number): number {
  try {
    const raw = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
    return Number(fields[1]);
  } catch {
    return -1;
  }
}

function markedLeft(jobId: string): number {
  const marker = `TURNO_JOB_ID=${jobId}`;
  let left = 0;
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const environ = readFileSync(`/proc/${entry}/environ`).toString("utf8");
      if (environ.split("\0").includes(marker)) left += 1;
    } catch {
      // Gone.
    }
  }
  return left;
}

describe("Sentinel attack on #770 r2: env -i cannot escape stop", () => {
  test.skipIf(!linux)(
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

describe("#770 r3: the subreaper keeps the whole job in one tree", () => {
  test.skipIf(!linux)(
    "setsid plus a double fork is reparented to the wrapper and dies on stop",
    async () => {
      const workspaceDir = mkdtempSync(join(tmpdir(), "770-r3-double-"));
      const runner = createSandboxBackgroundJobRunner({ workspaceDir });
      const started = await runner.exec({
        threadId: "t-double",
        agentId: "a",
        command:
          "setsid sh -c 'sleep 300 & echo $! > grandchild.pid'; sleep 300",
        background: true,
        timeoutMs: 5_000,
      });
      const pidPath = join(workspaceDir, "grandchild.pid");
      expect(
        await waitFor(() => {
          try {
            return readPid(pidPath) > 0;
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      const grandchild = readPid(pidPath);
      // The subreaper owns the orphan: its parent is the wrapper, not PID 1.
      expect(
        await waitFor(() => ppidOf(grandchild) === started.pid, 2_000),
      ).toBe(true);
      const wrapperInfoPath = join(
        workspaceDir,
        ".turno-jobs",
        started.jobId!,
        "wrapper.json",
      );
      expect(
        await waitFor(() => {
          try {
            return JSON.parse(readFileSync(wrapperInfoPath, "utf8")).subreaper;
          } catch {
            return false;
          }
        }, 2_000),
      ).toBe(true);
      const wrapperInfo = JSON.parse(readFileSync(wrapperInfoPath, "utf8"));
      expect(wrapperInfo.pid).toBe(started.pid);
      await runner.stop({
        threadId: "t-double",
        agentId: "a",
        jobId: started.jobId!,
      });
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(alive(grandchild)).toBe(false);
      expect(isProcessAlive(started.pid as number)).toBe(false);
    },
    15_000,
  );

  test.skipIf(!linux)(
    "env -i plus setsid plus a double fork cannot escape stop",
    async () => {
      const workspaceDir = mkdtempSync(join(tmpdir(), "770-r3-env-double-"));
      const runner = createSandboxBackgroundJobRunner({ workspaceDir });
      const started = await runner.exec({
        threadId: "t-env-double",
        agentId: "a",
        command:
          "env -i setsid sh -c 'sleep 300 & echo $! > grandchild.pid'; sleep 300",
        background: true,
        timeoutMs: 5_000,
      });
      const pidPath = join(workspaceDir, "grandchild.pid");
      expect(
        await waitFor(() => {
          try {
            return readPid(pidPath) > 0;
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      const grandchild = readPid(pidPath);
      await runner.stop({
        threadId: "t-env-double",
        agentId: "a",
        jobId: started.jobId!,
      });
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(alive(grandchild)).toBe(false);
    },
    15_000,
  );

  test.skipIf(!linux)(
    "a command that keeps forking during stop leaves no process behind",
    async () => {
      const workspaceDir = mkdtempSync(join(tmpdir(), "770-r3-fork-"));
      const runner = createSandboxBackgroundJobRunner({ workspaceDir });
      const started = await runner.exec({
        threadId: "t-fork",
        agentId: "a",
        command:
          "while true; do sleep 30 & echo $! >> forked.pids; sleep 0.02; done",
        background: true,
        timeoutMs: 5_000,
      });
      const pidsPath = join(workspaceDir, "forked.pids");
      expect(
        await waitFor(() => {
          try {
            return readFileSync(pidsPath, "utf8").trim().split("\n").length > 5;
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      const pids = readFileSync(pidsPath, "utf8")
        .trim()
        .split("\n")
        .map(Number);
      await runner.stop({
        threadId: "t-fork",
        agentId: "a",
        jobId: started.jobId!,
      });
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const survivors = pids.filter((pid) => alive(pid));
      expect(survivors).toEqual([]);
      expect(markedLeft(started.jobId!)).toBe(0);
      expect(alive(started.pid as number)).toBe(false);
    },
    15_000,
  );

  test.skipIf(!linux)(
    "a restart with a dead wrapper sweeps the marked tree",
    async () => {
      const workspaceDir = mkdtempSync(join(tmpdir(), "770-r3-restart-"));
      const first = createSandboxBackgroundJobRunner({ workspaceDir });
      const started = await first.exec({
        threadId: "t-restart",
        agentId: "a",
        command:
          "setsid sh -c 'sleep 300 & echo $! > grandchild.pid'; sleep 300",
        background: true,
        timeoutMs: 5_000,
      });
      const pidPath = join(workspaceDir, "grandchild.pid");
      expect(
        await waitFor(() => {
          try {
            return readPid(pidPath) > 0;
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      const grandchild = readPid(pidPath);

      // The agent-computer process crashes: the wrapper is gone, the shell and its orphan survive.
      process.kill(started.pid as number, "SIGKILL");
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(alive(grandchild)).toBe(true);

      // A new runner reads the job from disk and sweeps the marked processes.
      createSandboxBackgroundJobRunner({ workspaceDir });
      expect(await waitFor(() => !alive(grandchild), 2_000)).toBe(true);
      expect(markedLeft(started.jobId!)).toBe(0);
      await first.killAll();
    },
    15_000,
  );

  test.skipIf(!linux)(
    "a recycled PID is never signalled when the start time does not match",
    async () => {
      const proc = Bun.spawn(["sleep", "30"], {
        stdout: "ignore",
        stderr: "ignore",
      });
      const stat = readLinuxProcStat(proc.pid);
      expect(stat).not.toBeNull();
      // The wrong start time is the PID-reuse case: the signal must be dropped.
      expect(
        signalProcessAtStartTime(proc.pid, stat!.startTime + 1, "SIGKILL"),
      ).toBe(false);
      const tree = await terminateLinuxProcessTree(proc.pid, {
        expectedStartTime: stat!.startTime + 1,
      });
      expect(tree.killed).toBe(0);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(alive(proc.pid)).toBe(true);
      // With the real start time the same PID is ours and dies.
      expect(
        signalProcessAtStartTime(proc.pid, stat!.startTime, "SIGKILL"),
      ).toBe(true);
      await proc.exited;
      expect(isProcessAlive(proc.pid)).toBe(false);
    },
    10_000,
  );
});
