/**
 * #775 — Global background jobs ceiling per computer (`MAX_JOBS_PER_COMPUTER`).
 *
 * Tests:
 * 1. Global computer cap across multiple conversations throws typed `BackgroundJobBusyError` (`code: "busy"`).
 * 2. Per-conversation cap (`MAX_JOBS_PER_CONVERSATION`) remains enforced.
 * 3. Slots are freed as soon as a job finishes or is stopped.
 * 4. `MAX_JOBS_PER_COMPUTER` is configurable via environment variable (defaults to 24).
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BackgroundJobBusyError,
  BackgroundJobLimitError,
  createSandboxBackgroundJobRunner,
  MAX_JOBS_PER_COMPUTER,
  maxJobsPerComputerFromEnv,
} from "../src/background-jobs";

const dirs: string[] = [];

function tempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "turno-jobs-775-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors.
    }
  }
});

describe("#775 Global background jobs ceiling per computer", () => {
  test("reads MAX_JOBS_PER_COMPUTER from env with default 24", () => {
    expect(MAX_JOBS_PER_COMPUTER).toBe(24);
    expect(maxJobsPerComputerFromEnv({})).toBe(24);
    expect(maxJobsPerComputerFromEnv({ MAX_JOBS_PER_COMPUTER: "12" })).toBe(12);
    expect(maxJobsPerComputerFromEnv({ MAX_JOBS_PER_COMPUTER: "0" })).toBe(24);
    expect(maxJobsPerComputerFromEnv({ MAX_JOBS_PER_COMPUTER: "abc" })).toBe(
      24,
    );
  });

  test("enforces global computer cap across conversations, keeps per-conversation cap, and frees slots on stop/finish", async () => {
    const workspaceDir = tempWorkspace();
    const runner = createSandboxBackgroundJobRunner({
      workspaceDir,
      seatId: "seat-775",
      maxJobsPerConversation: 2,
      maxJobsPerComputer: 3,
      locale: "pt-BR",
    });

    const jobIds: Array<{ jobId: string; threadId: string }> = [];
    try {
      // Conversation A: 2 jobs allowed, 3rd hits per-conversation cap
      const a1 = await runner.exec({
        command: "sleep 30",
        background: true,
        threadId: "thread-A",
        agentId: "bot-1",
      });
      jobIds.push({ jobId: a1.jobId!, threadId: "thread-A" });

      const a2 = await runner.exec({
        command: "sleep 30",
        background: true,
        threadId: "thread-A",
        agentId: "bot-1",
      });
      jobIds.push({ jobId: a2.jobId!, threadId: "thread-A" });

      let convErr: unknown;
      try {
        await runner.exec({
          command: "sleep 30",
          background: true,
          threadId: "thread-A",
          agentId: "bot-1",
        });
      } catch (error) {
        convErr = error;
      }
      expect(convErr).toBeInstanceOf(BackgroundJobLimitError);
      expect(convErr).not.toBeInstanceOf(BackgroundJobBusyError);

      // Conversation B: 1 job allowed (total = 3 = global cap)
      const b1 = await runner.exec({
        command: "sleep 30",
        background: true,
        threadId: "thread-B",
        agentId: "bot-1",
      });
      jobIds.push({ jobId: b1.jobId!, threadId: "thread-B" });

      // Conversation C: hits global computer cap (3) -> BackgroundJobBusyError ("busy")
      let globalErr: unknown;
      try {
        await runner.exec({
          command: "sleep 30",
          background: true,
          threadId: "thread-C",
          agentId: "bot-1",
        });
      } catch (error) {
        globalErr = error;
      }
      expect(globalErr).toBeInstanceOf(BackgroundJobBusyError);
      expect((globalErr as BackgroundJobBusyError).code).toBe("busy");
      expect((globalErr as BackgroundJobBusyError).status).toBe(429);

      // Stop 1 job -> frees a slot -> Conversation C succeeds
      await runner.stop({
        jobId: b1.jobId!,
        threadId: "thread-B",
        agentId: "bot-1",
      });

      const c1 = await runner.exec({
        command: "sleep 30",
        background: true,
        threadId: "thread-C",
        agentId: "bot-1",
      });
      expect(c1.jobId).toBeDefined();
      jobIds.push({ jobId: c1.jobId!, threadId: "thread-C" });

      // Stop c1 and start a job that fails quickly (non-zero exit) -> failing job also frees its slot
      await runner.stop({
        jobId: c1.jobId!,
        threadId: "thread-C",
        agentId: "bot-1",
      });
      const failing = await runner.exec({
        command: "exit 1",
        background: true,
        threadId: "thread-D",
        agentId: "bot-1",
      });
      expect(failing.jobId).toBeDefined();
      // Wait for the failing job to exit and leave "running" state
      await runner.status({
        jobId: failing.jobId!,
        threadId: "thread-D",
        agentId: "bot-1",
        waitMs: 3_000,
      });

      const afterFailure = await runner.exec({
        command: "sleep 30",
        background: true,
        threadId: "thread-E",
        agentId: "bot-1",
      });
      expect(afterFailure.jobId).toBeDefined();
    } finally {
      await runner.killAll();
    }
  });
});
