import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BackgroundJobLimitError,
  BackgroundJobNotFoundError,
  createSandboxBackgroundJobRunner,
  isProcessAlive,
  MAX_JOB_OUTPUT_BYTES,
  type PersistedJobMeta,
} from "../src/background-jobs";

describe("#770 detached background commands in agent-computer sandbox", () => {
  let root: string;
  const activeRunners: Array<
    ReturnType<typeof createSandboxBackgroundJobRunner>
  > = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "turno-sandbox-jobs-770-"));
  });

  afterEach(async () => {
    for (const runner of activeRunners.splice(0)) {
      await runner.killAll();
    }
    await rm(root, { recursive: true, force: true });
  });

  function makeRunner(
    overrides: Partial<
      Parameters<typeof createSandboxBackgroundJobRunner>[0]
    > = {},
  ) {
    const runner = createSandboxBackgroundJobRunner({
      workspaceDir: root,
      sourceEnv: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        KEY_ENCRYPTION_KEY: "do-not-leak-secret",
      },
      ...overrides,
    });
    activeRunners.push(runner);
    return runner;
  }

  test("1. short command finishes synchronously inside timeoutMs and leaves no background job", async () => {
    const runner = makeRunner();
    const result = await runner.exec({
      command: 'printf "hello-%s" "$HOME"',
      timeoutMs: 5_000,
      threadId: "thread-short",
      agentId: "bot-alpha",
    });

    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.movedToBackground).toBeUndefined();
    expect(result.jobId).toBeUndefined();
    expect(result.stdout).toBe(`hello-${root}`);
    // Secret from parent environment is never inherited inside the sandbox.
    const envResult = await runner.exec({
      command: "printenv",
      timeoutMs: 5_000,
      threadId: "thread-short",
      agentId: "bot-alpha",
    });
    expect(envResult.stdout).not.toContain("do-not-leak-secret");
  });

  test("2. long command exceeding timeoutMs becomes a background job with PID and output saved on disk before responding", async () => {
    const runner = makeRunner();
    const result = await runner.exec({
      command: 'echo "started-line"; sleep 30',
      timeoutMs: 150,
      threadId: "thread-long",
      agentId: "bot-alpha",
    });

    expect(result.movedToBackground).toBe(true);
    expect(result.background).toBe(true);
    expect(result.status).toBe("running");
    expect(typeof result.jobId).toBe("string");
    expect(result.jobId?.startsWith("job_")).toBe(true);
    expect(result.message).toBe(
      `ainda rodando, veja depois com ${result.jobId}`,
    );
    expect(typeof result.pid).toBe("number");
    expect(isProcessAlive(result.pid as number)).toBe(true);

    // Proof that PID and output are persisted on disk inside the sandbox BEFORE the response returned.
    const jobDir = join(root, ".turno-jobs", result.jobId as string);
    const metaPath = join(jobDir, "meta.json");
    const stdoutPath = join(jobDir, "stdout.log");
    expect(existsSync(metaPath)).toBe(true);
    expect(existsSync(stdoutPath)).toBe(true);
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as PersistedJobMeta;
    expect(meta.jobId).toBe(result.jobId);
    expect(meta.pid).toBe(result.pid);
    expect(meta.threadId).toBe("thread-long");
    expect(meta.agentId).toBe("bot-alpha");
    expect(meta.status).toBe("running");

    await runner.stop({
      jobId: result.jobId as string,
      threadId: "thread-long",
      agentId: "bot-alpha",
    });
    expect(isProcessAlive(result.pid as number)).toBe(false);
  });

  test("3. status and output reading enforces maxBytes size ceiling and reports completion", async () => {
    const runner = makeRunner();
    const started = await runner.exec({
      command:
        'head -c 2048 /dev/zero | tr "\\0" "x"; echo "-tail-marker"; sleep 0.2',
      background: true,
      threadId: "thread-status",
      agentId: "bot-alpha",
    });

    const jobId = started.jobId as string;
    expect(started.message).toBe(`ainda rodando, veja depois com ${jobId}`);

    const finished = await runner.status({
      jobId,
      threadId: "thread-status",
      agentId: "bot-alpha",
      maxBytes: 256,
      waitMs: 3_000,
    });

    expect(finished.status).toBe("finished");
    expect(finished.running).toBe(false);
    expect(finished.exitCode).toBe(0);
    expect(finished.truncated).toBe(true);
    expect(Buffer.byteLength(finished.stdout, "utf8")).toBeLessThanOrEqual(256);
    expect(finished.stdout).toContain("-tail-marker");
  });

  test("4. stopping a job kills the process group so its PID disappears", async () => {
    const runner = makeRunner();
    const started = await runner.exec({
      command: "sleep 60",
      background: true,
      threadId: "thread-stop",
      agentId: "bot-alpha",
    });

    const pid = started.pid as number;
    const jobId = started.jobId as string;
    expect(isProcessAlive(pid)).toBe(true);

    const stopped = await runner.stop({
      jobId,
      threadId: "thread-stop",
      agentId: "bot-alpha",
    });

    expect(stopped.status).toBe("stopped");
    expect(stopped.running).toBe(false);
    expect(stopped.stopped).toBe(true);
    expect(isProcessAlive(pid)).toBe(false);
  });

  test("5. conversation ownership: another conversation (different threadId or agentId) cannot view or stop the job", async () => {
    const runner = makeRunner();
    const started = await runner.exec({
      command: "sleep 60",
      background: true,
      threadId: "thread-owner-a",
      agentId: "bot-alpha",
    });
    const jobId = started.jobId as string;
    const pid = started.pid as number;

    // Different threadId, same agentId -> refused with BackgroundJobNotFoundError
    await expect(
      runner.status({
        jobId,
        threadId: "thread-owner-b",
        agentId: "bot-alpha",
      }),
    ).rejects.toBeInstanceOf(BackgroundJobNotFoundError);

    await expect(
      runner.stop({
        jobId,
        threadId: "thread-owner-b",
        agentId: "bot-alpha",
      }),
    ).rejects.toBeInstanceOf(BackgroundJobNotFoundError);

    // Same threadId, different agentId -> refused with BackgroundJobNotFoundError
    await expect(
      runner.status({
        jobId,
        threadId: "thread-owner-a",
        agentId: "bot-beta",
      }),
    ).rejects.toBeInstanceOf(BackgroundJobNotFoundError);

    // Process is still alive and owned by (thread-owner-a, bot-alpha)
    expect(isProcessAlive(pid)).toBe(true);
    const ownerStatus = await runner.status({
      jobId,
      threadId: "thread-owner-a",
      agentId: "bot-alpha",
    });
    expect(ownerStatus.running).toBe(true);

    await runner.stop({
      jobId,
      threadId: "thread-owner-a",
      agentId: "bot-alpha",
    });
    expect(isProcessAlive(pid)).toBe(false);
  });

  test("6. ceiling is per conversation (threadId + agentId), not global per agent", async () => {
    const runner = makeRunner({ maxJobsPerConversation: 2 });

    const job1 = await runner.exec({
      command: "sleep 60",
      background: true,
      threadId: "thread-cap-1",
      agentId: "bot-alpha",
    });
    const job2 = await runner.exec({
      command: "sleep 60",
      background: true,
      threadId: "thread-cap-1",
      agentId: "bot-alpha",
    });
    expect(job1.status).toBe("running");
    expect(job2.status).toBe("running");

    // 3rd job in the same conversation (thread-cap-1, bot-alpha) is refused.
    await expect(
      runner.exec({
        command: "sleep 60",
        background: true,
        threadId: "thread-cap-1",
        agentId: "bot-alpha",
      }),
    ).rejects.toBeInstanceOf(BackgroundJobLimitError);

    // A different conversation (thread-cap-2, bot-alpha) with the SAME agent succeeds!
    const otherConvJob = await runner.exec({
      command: "sleep 60",
      background: true,
      threadId: "thread-cap-2",
      agentId: "bot-alpha",
    });
    expect(otherConvJob.status).toBe("running");
    expect(
      runner.status({
        jobId: "../meta",
        threadId: "thread-owner",
        agentId: "bot-alpha",
      }),
    ).rejects.toBeInstanceOf(BackgroundJobNotFoundError);
  });

  test("7. ending the conversation, revoking the computer, or exceeding maxLifetimeMs kills the running processes", async () => {
    const runner = makeRunner();

    // Conversation end/delete kills all jobs in that conversation and leaves other conversations untouched.
    const convAJob = await runner.exec({
      command: "sleep 60",
      background: true,
      threadId: "thread-end-a",
      agentId: "bot-alpha",
    });
    const convBJob = await runner.exec({
      command: "sleep 60",
      background: true,
      threadId: "thread-end-b",
      agentId: "bot-alpha",
    });
    expect(isProcessAlive(convAJob.pid as number)).toBe(true);
    expect(isProcessAlive(convBJob.pid as number)).toBe(true);

    const cleaned = await runner.cleanupConversation({
      threadId: "thread-end-a",
      agentId: "bot-alpha",
    });
    expect(cleaned.count).toBe(1);
    expect(cleaned.stoppedJobIds).toEqual([convAJob.jobId as string]);
    expect(isProcessAlive(convAJob.pid as number)).toBe(false);
    expect(isProcessAlive(convBJob.pid as number)).toBe(true);

    // Max lifetime kills a runaway background job automatically.
    const shortLived = await runner.exec({
      command: "sleep 60",
      background: true,
      threadId: "thread-max-life",
      agentId: "bot-alpha",
      maxLifetimeMs: 150,
    });
    const shortLivedPid = shortLived.pid as number;
    expect(isProcessAlive(shortLivedPid)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(isProcessAlive(shortLivedPid)).toBe(false);
    const timedOutStatus = await runner.status({
      jobId: shortLived.jobId as string,
      threadId: "thread-max-life",
      agentId: "bot-alpha",
    });
    expect(timedOutStatus.status).toBe("timed_out");
    expect(timedOutStatus.running).toBe(false);

    // Computer stop/reset/revocation kills all remaining jobs on the seat.
    await runner.killAll();
    expect(isProcessAlive(convBJob.pid as number)).toBe(false);
  });

  test("8. a command that prints without stopping cannot grow its output files past the cap", async () => {
    const runner = makeRunner();
    const result = await runner.exec({
      command: "head -c 2000000 /dev/zero | tr '\\0' 'a'; sleep 30",
      background: true,
      threadId: "thread-output-cap",
      agentId: "bot-alpha",
    });
    expect(result.jobId).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const jobDir = join(root, ".turno-jobs", result.jobId as string);
    expect(statSync(join(jobDir, "stdout.log")).size).toBeLessThanOrEqual(
      MAX_JOB_OUTPUT_BYTES,
    );
    expect(statSync(join(jobDir, "stderr.log")).size).toBeLessThanOrEqual(
      MAX_JOB_OUTPUT_BYTES,
    );
    const status = await runner.status({
      jobId: result.jobId as string,
      threadId: "thread-output-cap",
      agentId: "bot-alpha",
      maxBytes: 256 * 1024,
    });
    expect(status.truncated).toBe(true);
    await runner.stop({
      jobId: result.jobId as string,
      threadId: "thread-output-cap",
      agentId: "bot-alpha",
    });
  });

  test("9. a restarted runner finds and kills a detached job left on disk", async () => {
    const first = makeRunner();
    const result = await first.exec({
      command: "sleep 30",
      background: true,
      threadId: "thread-restart",
      agentId: "bot-alpha",
    });
    expect(isProcessAlive(result.pid as number)).toBe(true);

    const restarted = makeRunner();
    const cleaned = await restarted.cleanupConversation({
      threadId: "thread-restart",
      agentId: "bot-alpha",
    });
    expect(cleaned.count).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(isProcessAlive(result.pid as number)).toBe(false);
  });

  test("10. stopping the job kills the process group, including a child of the shell", async () => {
    const runner = makeRunner();
    const result = await runner.exec({
      command: "sleep 30 & echo $! > child.pid; wait",
      background: true,
      threadId: "thread-group",
      agentId: "bot-alpha",
    });
    const childPidPath = join(root, "child.pid");
    for (let wait = 0; wait < 50 && !existsSync(childPidPath); wait += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const childPid = Number(readFileSync(childPidPath, "utf8").trim());
    expect(isProcessAlive(result.pid as number)).toBe(true);
    expect(isProcessAlive(childPid)).toBe(true);
    await runner.stop({
      jobId: result.jobId as string,
      threadId: "thread-group",
      agentId: "bot-alpha",
    });
    for (
      let wait = 0;
      wait < 100 &&
      (isProcessAlive(result.pid as number) || isProcessAlive(childPid));
      wait += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(isProcessAlive(result.pid as number)).toBe(false);
    expect(isProcessAlive(childPid)).toBe(false);
  });
});
