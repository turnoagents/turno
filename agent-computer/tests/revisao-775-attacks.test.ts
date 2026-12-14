/**
 * Sentinel review of #775 (task 29): the computer-wide background job ceiling.
 *
 * The delivery test fills the cap one request at a time. A real burst from several conversations
 * arrives at once, which is the case the ceiling exists for.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BackgroundJobBusyError,
  createSandboxBackgroundJobRunner,
} from "../src/background-jobs";

const dirs: string[] = [];

function tempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "turno-jobs-775-sentinel-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort.
    }
  }
});

describe("#775 attacks", () => {
  test("two seats on one computer share the computer-wide cap", async () => {
    const first = createSandboxBackgroundJobRunner({
      workspaceDir: tempWorkspace(),
      seatId: "seat-a",
      maxJobsPerConversation: 8,
      maxJobsPerComputer: 2,
      locale: "pt-BR",
    });
    const second = createSandboxBackgroundJobRunner({
      workspaceDir: tempWorkspace(),
      seatId: "seat-b",
      maxJobsPerConversation: 8,
      maxJobsPerComputer: 2,
      locale: "pt-BR",
    });
    try {
      const started = await Promise.allSettled([
        first.exec({
          command: "sleep 30",
          background: true,
          threadId: "a-1",
          agentId: "bot-a",
        }),
        first.exec({
          command: "sleep 30",
          background: true,
          threadId: "a-2",
          agentId: "bot-a",
        }),
        second.exec({
          command: "sleep 30",
          background: true,
          threadId: "b-1",
          agentId: "bot-b",
        }),
        second.exec({
          command: "sleep 30",
          background: true,
          threadId: "b-2",
          agentId: "bot-b",
        }),
        second.exec({
          command: "sleep 30",
          background: true,
          threadId: "b-3",
          agentId: "bot-b",
        }),
      ]);
      const running = started.filter(
        (result) => result.status === "fulfilled" && result.value.jobId,
      ).length;
      // A computer with two Bots must not run 4 jobs when its ceiling is 2.
      expect(running).toBeLessThanOrEqual(2);
    } finally {
      await Promise.all([first.killAll(), second.killAll()]);
    }
  });

  test("a parallel burst from different conversations cannot pass the computer cap", async () => {
    const runner = createSandboxBackgroundJobRunner({
      workspaceDir: tempWorkspace(),
      seatId: "seat-775-sentinel",
      maxJobsPerConversation: 8,
      maxJobsPerComputer: 2,
      locale: "pt-BR",
    });
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, (_, index) =>
          runner.exec({
            command: "sleep 30",
            background: true,
            threadId: `thread-${index}`,
            agentId: `bot-${index}`,
          }),
        ),
      );
      const running = results.filter(
        (result) => result.status === "fulfilled" && result.value.jobId,
      ).length;
      const busy = results.filter(
        (result) =>
          result.status === "rejected" &&
          result.reason instanceof BackgroundJobBusyError,
      ).length;
      // At most two may run; the other six must be told the computer is busy.
      expect(running).toBeLessThanOrEqual(2);
      expect(busy).toBeGreaterThanOrEqual(6);
    } finally {
      await runner.killAll();
    }
  });

  test("a job that reaches its lifetime limit frees its slot", async () => {
    const runner = createSandboxBackgroundJobRunner({
      workspaceDir: tempWorkspace(),
      seatId: "seat-775-sentinel-timeout",
      maxJobsPerConversation: 8,
      maxJobsPerComputer: 1,
      maxJobLifetimeMs: 250,
      locale: "pt-BR",
    });
    try {
      const first = await runner.exec({
        command: "sleep 30",
        background: true,
        threadId: "thread-timeout-1",
        agentId: "bot",
      });
      expect(first.jobId).toBeDefined();
      const finished = await runner.status({
        jobId: first.jobId!,
        threadId: "thread-timeout-1",
        agentId: "bot",
        waitMs: 3_000,
      });
      expect(finished.status).not.toBe("running");

      const second = await runner.exec({
        command: "sleep 30",
        background: true,
        threadId: "thread-timeout-2",
        agentId: "bot",
      });
      expect(second.jobId).toBeDefined();
    } finally {
      await runner.killAll();
    }
  });
});
