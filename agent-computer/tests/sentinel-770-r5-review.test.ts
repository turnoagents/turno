import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BackgroundJobNotFoundError,
  BackgroundJobSubreaperUnavailableError,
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

function readPid(path: string): number {
  return Number(readFileSync(path, "utf8").trim());
}

function writeOldMeta(
  workspaceDir: string,
  jobId: string,
  input: {
    pid: number;
    agentId: string;
    threadId?: string;
    status?: "running" | "finished";
    startTime?: number;
  },
) {
  const now = Date.now();
  const dir = join(workspaceDir, ".turno-jobs", jobId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "meta.json"),
    JSON.stringify(
      {
        jobId,
        processId: jobId,
        pid: input.pid,
        ...(typeof input.startTime === "number"
          ? { launcherStartTimeTicks: input.startTime }
          : {}),
        command: "sleep 300",
        threadId: input.threadId ?? "thread-old",
        agentId: input.agentId,
        workspaceDir,
        status: input.status ?? "running",
        exitCode: null,
        startedAt: now,
        updatedAt: now,
        endedAt: null,
      },
      null,
      2,
    ),
  );
}

function markedChild(jobId: string, scope?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, TURNO_JOB_ID: jobId };
  if (scope) env.TURNO_JOB_SCOPE = scope;
  return spawn("sleep", ["300"], { env, stdio: "ignore" });
}

describe("Sentinel #770 r4: scope, old metas, orphans and fail-closed", () => {
  test.skipIf(!linux)(
    "COMPUTER_SEPARATE_WORKSPACES=off: killAll of B leaves A's job alive",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "770-r4-review-off-"));
      const workspaces = createWorkspaces(root, false, process.env);
      const a = await workspaces.for("bot-a");
      const job = await a.jobs.exec({
        command: "sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      expect(await waitFor(() => isProcessAlive(job.pid!), 1_000)).toBe(true);
      const b = await workspaces.for("bot-b");
      expect(await workspaces.existingJobs("bot-b").killAll()).toEqual({
        count: 0,
        degraded: false,
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(isProcessAlive(job.pid!)).toBe(true);
      await expect(
        b.jobs.status({
          jobId: job.jobId!,
          threadId: "thread-a",
          agentId: "bot-a",
        }),
      ).rejects.toBeInstanceOf(BackgroundJobNotFoundError);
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
      const root = mkdtempSync(join(tmpdir(), "770-r4-review-on-"));
      const workspaces = createWorkspaces(root, true, process.env);
      const a = await workspaces.for("bot-a");
      const job = await a.jobs.exec({
        command: "sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      expect(await waitFor(() => isProcessAlive(job.pid!), 1_000)).toBe(true);
      const b = await workspaces.for("bot-b");
      await new Promise((resolve) => setTimeout(resolve, 500));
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

  test.skipIf(!linux)(
    "an r3 meta without scope is discarded and no process is signalled",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-r5-review-old-"));
      const jobId = "job_r3_old";
      const child = markedChild(jobId);
      expect(await waitFor(() => isProcessAlive(child.pid!), 1_000)).toBe(true);
      writeOldMeta(ws, jobId, {
        pid: 999_999,
        agentId: "bot-a",
        startTime: 1,
      });
      const events: string[] = [];
      const original = console.error;
      console.error = (...args: unknown[]) => {
        events.push(args.map(String).join(" "));
      };
      try {
        const runner = createSandboxBackgroundJobRunner({
          workspaceDir: ws,
          seatId: "bot-a",
        });
        await expect(
          runner.status({ jobId, threadId: "thread-old", agentId: "bot-a" }),
        ).rejects.toBeInstanceOf(BackgroundJobNotFoundError);
        expect(existsSync(join(ws, ".turno-jobs", jobId))).toBe(false);
        expect(
          events.some((line) => line.includes("background-job-meta-discarded")),
        ).toBe(true);
        expect(isProcessAlive(child.pid!)).toBe(true);
        expect(await runner.killAll()).toEqual({ count: 0, degraded: false });
        expect(isProcessAlive(child.pid!)).toBe(true);
        process.kill(child.pid!, "SIGKILL");
      } finally {
        console.error = original;
      }
    },
    15_000,
  );

  test.skipIf(!linux)(
    "a meta without scope is discarded by any seat and the startless meta too",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-r5-review-wrong-seat-"));
      const jobId = "job_r3_no_start";
      const unrelated = spawn("sleep", ["300"], { stdio: "ignore" });
      expect(await waitFor(() => isProcessAlive(unrelated.pid!), 1_000)).toBe(
        true,
      );
      writeOldMeta(ws, jobId, { pid: unrelated.pid!, agentId: "bot-a" });
      const b = createSandboxBackgroundJobRunner({
        workspaceDir: ws,
        seatId: "bot-b",
      });
      await expect(
        b.status({ jobId, threadId: "thread-old", agentId: "bot-a" }),
      ).rejects.toBeInstanceOf(BackgroundJobNotFoundError);
      await expect(
        b.stop({ jobId, threadId: "thread-old", agentId: "bot-a" }),
      ).rejects.toBeInstanceOf(BackgroundJobNotFoundError);
      expect(existsSync(join(ws, ".turno-jobs", jobId))).toBe(false);
      // The recycled PID in the old meta is never signalled.
      expect(isProcessAlive(unrelated.pid!)).toBe(true);
      process.kill(unrelated.pid!, "SIGKILL");
      expect(await b.killAll()).toEqual({ count: 0, degraded: false });
    },
    15_000,
  );

  test.skipIf(!linux)(
    "a current env -i child of a dead wrapper survives a restart sweep",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-r4-review-current-env-"));
      const runner = createSandboxBackgroundJobRunner({
        workspaceDir: ws,
        seatId: "bot-a",
      });
      const started = await runner.exec({
        command:
          "env -i /usr/bin/setsid /bin/sleep 300 & echo $! > child.pid; sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      const childPath = join(ws, "child.pid");
      expect(
        await waitFor(() => {
          try {
            return readPid(childPath) > 0;
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      const child = readPid(childPath);
      process.kill(started.pid!, "SIGKILL");
      expect(await waitFor(() => !isProcessAlive(started.pid!), 2_000)).toBe(
        true,
      );
      expect(isProcessAlive(child)).toBe(true);

      // The same seat restarts. The meta has the right scope; the child has no scope at all.
      const restarted = createSandboxBackgroundJobRunner({
        workspaceDir: ws,
        seatId: "bot-a",
      });
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(isProcessAlive(child)).toBe(true);
      const status = await restarted.status({
        jobId: started.jobId!,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      expect(status.degraded).toBe(true);
      await restarted.killAll();
      process.kill(child, "SIGKILL");
    },
    20_000,
  );

  test.skipIf(!linux)(
    "cleanup after wrapper and shell death leaves a scoped marked child",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-r4-review-cleanup-"));
      const runner = createSandboxBackgroundJobRunner({
        workspaceDir: ws,
        seatId: "bot-a",
      });
      const started = await runner.exec({
        command:
          "echo $$ > main.pid; /usr/bin/setsid /bin/sleep 300 >/dev/null 2>&1 & echo $! > child.pid; exec /bin/sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      const mainPath = join(ws, "main.pid");
      const childPath = join(ws, "child.pid");
      expect(
        await waitFor(() => {
          try {
            return readPid(mainPath) > 0 && readPid(childPath) > 0;
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      const main = readPid(mainPath);
      const child = readPid(childPath);
      process.kill(started.pid!, "SIGKILL");
      process.kill(main, "SIGKILL");
      await waitFor(() => !isProcessAlive(started.pid!), 2_000);
      await new Promise((resolve) => setTimeout(resolve, 500));
      const status = await runner.status({
        jobId: started.jobId!,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      expect(status.status).not.toBe("running");
      // The job is finished, but the cleanup must still run the marker net for it.
      const cleaned = await runner.cleanupConversation({
        threadId: "thread-a",
        agentId: "bot-a",
      });
      expect(cleaned.count).toBe(1);
      expect(cleaned.degraded).toBe(true);
      expect(await waitFor(() => !isProcessAlive(child), 2_000)).toBe(true);
      await runner.killAll();
    },
    20_000,
  );

  test.skipIf(!linux)(
    "a stop by job id does not touch a forged marker from another scope",
    async () => {
      const wsA = mkdtempSync(join(tmpdir(), "770-r4-review-stop-a-"));
      const wsB = mkdtempSync(join(tmpdir(), "770-r4-review-stop-b-"));
      const a = createSandboxBackgroundJobRunner({
        workspaceDir: wsA,
        seatId: "bot-a",
      });
      const job = await a.exec({
        command: "sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      expect(await waitFor(() => isProcessAlive(job.pid!), 1_000)).toBe(true);
      const forged = markedChild(job.jobId!, `${wsB}::bot-b`);
      expect(await waitFor(() => isProcessAlive(forged.pid!), 1_000)).toBe(
        true,
      );
      await a.stop({
        jobId: job.jobId!,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      // The marker net requires jobId + scope: the forged process from another seat survives.
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(isProcessAlive(forged.pid!)).toBe(true);
      process.kill(forged.pid!, "SIGKILL");
      await a.killAll();
    },
    15_000,
  );

  test.skipIf(!linux)(
    "a forged scope is only killed in its own scope, never a live victim",
    async () => {
      const wsA = mkdtempSync(join(tmpdir(), "770-r4-review-forge-a-"));
      const wsB = mkdtempSync(join(tmpdir(), "770-r4-review-forge-b-"));
      const scopeB = `${wsB}::bot-b`;
      const forged = markedChild("job_forged", scopeB);
      const a = createSandboxBackgroundJobRunner({
        workspaceDir: wsA,
        seatId: "bot-a",
      });
      const job = await a.exec({
        command: "sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      expect(await waitFor(() => isProcessAlive(job.pid!), 1_000)).toBe(true);
      const b = createSandboxBackgroundJobRunner({
        workspaceDir: wsB,
        seatId: "bot-b",
      });
      expect(await waitFor(() => !isProcessAlive(forged.pid!), 2_000)).toBe(
        true,
      );
      expect(isProcessAlive(job.pid!)).toBe(true);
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
    "bun:ffi failure fails closed and leaves no job",
    async () => {
      const source = mkdtempSync(join(tmpdir(), "770-r4-review-ffi-src-"));
      cpSync(join(import.meta.dir, "../src"), source, { recursive: true });
      const wrapperPath = join(source, "job-wrapper.ts");
      writeFileSync(
        wrapperPath,
        readFileSync(wrapperPath, "utf8").replace(
          'dlopen("libc.so.6"',
          'dlopen("libc-sentinel-missing.so.6"',
        ),
      );
      const copied = (await import(
        `${source}/background-jobs.ts`
      )) as typeof import("../src/background-jobs");
      const ws = mkdtempSync(join(tmpdir(), "770-r4-review-ffi-ws-"));
      const events: string[] = [];
      const original = console.error;
      console.error = (...args: unknown[]) => {
        events.push(args.map(String).join(" "));
      };
      try {
        const runner = copied.createSandboxBackgroundJobRunner({
          workspaceDir: ws,
          seatId: "bot-a",
        });
        await expect(
          runner.exec({
            command: "sleep 300",
            background: true,
            threadId: "thread-a",
            agentId: "bot-a",
          }),
        ).rejects.toBeInstanceOf(copied.BackgroundJobSubreaperUnavailableError);
        expect(
          events.some((line) =>
            line.includes("background-job-subreaper-unavailable"),
          ),
        ).toBe(true);
        const jobsRoot = join(ws, ".turno-jobs");
        expect(existsSync(jobsRoot) ? readdirSync(jobsRoot) : []).toEqual([]);
        await runner.killAll();
      } finally {
        console.error = original;
      }
    },
    20_000,
  );

  test.skipIf(!linux)(
    "a normal live stop stays clean; a dead wrapper with env -i is degraded",
    async () => {
      const cleanWs = mkdtempSync(join(tmpdir(), "770-r4-review-clean-"));
      const clean = createSandboxBackgroundJobRunner({
        workspaceDir: cleanWs,
        seatId: "bot-a",
      });
      const live = await clean.exec({
        command: "sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      const cleanStop = await clean.stop({
        jobId: live.jobId!,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      expect(cleanStop.degraded).toBeUndefined();
      expect(cleanStop.message).toBeUndefined();

      const ws = mkdtempSync(join(tmpdir(), "770-r4-review-degraded-"));
      const runner = createSandboxBackgroundJobRunner({
        workspaceDir: ws,
        seatId: "bot-a",
      });
      const started = await runner.exec({
        command:
          "env -i /usr/bin/setsid /bin/sleep 300 & echo $! > child.pid; sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      const childPath = join(ws, "child.pid");
      expect(
        await waitFor(() => {
          try {
            return readPid(childPath) > 0;
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      const child = readPid(childPath);
      process.kill(started.pid!, "SIGKILL");
      await waitFor(() => !isProcessAlive(started.pid!), 2_000);
      const stopped = await runner.stop({
        jobId: started.jobId!,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      expect(stopped.degraded).toBe(true);
      expect(stopped.message).toContain("may still be running");
      const status = await runner.status({
        jobId: started.jobId!,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      expect(status.degraded).toBe(true);
      expect(status.message).toContain("may still be running");
      expect(isProcessAlive(child)).toBe(true);
      process.kill(child, "SIGKILL");
      await runner.killAll();
    },
    20_000,
  );
});

describe("Sentinel #770 r5: missing wrapper and degraded bulk cleanup", () => {
  test.skipIf(!linux)(
    "a missing job-wrapper.ts fails closed with a structured event",
    async () => {
      const source = mkdtempSync(join(tmpdir(), "770-r5-wrapper-src-"));
      for (const file of [
        "background-jobs.ts",
        "process-tree.ts",
        "shell-env.ts",
      ])
        cpSync(join(import.meta.dir, "../src", file), join(source, file));
      const copied = (await import(
        `${source}/background-jobs.ts`
      )) as typeof import("../src/background-jobs");
      const ws = mkdtempSync(join(tmpdir(), "770-r5-wrapper-ws-"));
      const events: string[] = [];
      const original = console.error;
      console.error = (...args: unknown[]) => {
        events.push(args.map(String).join(" "));
      };
      try {
        const runner = copied.createSandboxBackgroundJobRunner({
          workspaceDir: ws,
          seatId: "bot-a",
        });
        await expect(
          runner.exec({
            command: "sleep 300",
            background: true,
            threadId: "thread-a",
            agentId: "bot-a",
          }),
        ).rejects.toBeInstanceOf(copied.BackgroundJobSubreaperUnavailableError);
        expect(
          events.some((line) =>
            line.includes("background-job-wrapper-missing"),
          ),
        ).toBe(true);
        const jobsRoot = join(ws, ".turno-jobs");
        expect(existsSync(jobsRoot) ? readdirSync(jobsRoot) : []).toEqual([]);
        await runner.killAll();
      } finally {
        console.error = original;
      }
    },
    20_000,
  );

  test.skipIf(!linux)(
    "killAll reports degraded for a dead wrapper with an env-cleared child",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-r5-killall-degraded-"));
      const runner = createSandboxBackgroundJobRunner({
        workspaceDir: ws,
        seatId: "bot-a",
      });
      const started = await runner.exec({
        command:
          "env -i /usr/bin/setsid /bin/sleep 300 & echo $! > child.pid; sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      const childPath = join(ws, "child.pid");
      expect(
        await waitFor(() => {
          try {
            return readPid(childPath) > 0;
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      const child = readPid(childPath);
      process.kill(started.pid!, "SIGKILL");
      await waitFor(() => !isProcessAlive(started.pid!), 2_000);
      const killed = await runner.killAll();
      expect(killed.degraded).toBe(true);
      // The env-cleared child is not attributable; it survives and is reported as degraded.
      expect(isProcessAlive(child)).toBe(true);
      process.kill(child, "SIGKILL");
    },
    20_000,
  );
});
