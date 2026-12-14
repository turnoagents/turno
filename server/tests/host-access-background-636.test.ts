import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostBackgroundProcessRegistry } from "../src/host-access/background-processes";
import { createHostAccessBroker } from "../src/host-access/broker";
import { hostAccessTools } from "../src/host-access/tools";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleepProcess(): { pid: number; kill: () => void } {
  const child = spawn("/bin/sleep", ["30"], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  if (!child.pid) throw new Error("sleep did not start");
  return {
    pid: child.pid,
    kill: () => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {}
      try {
        process.kill(child.pid!, "SIGKILL");
      } catch {}
    },
  };
}

describe("host access background processes (#636)", () => {
  const tempDirs: string[] = [];
  const cleanup: (() => void)[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const fn of cleanup.splice(0)) fn();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("persists process ownership across turns and server restarts", () => {
    const jobsDir = makeTempDir("turno-636-broker-");
    const first = createHostBackgroundProcessRegistry({
      jobsDir,
      now: () => 1_000,
    });
    first.enrichRunCommandResult(
      {
        botId: "bot-1",
        actorId: "user-1",
        grantId: "grant-1",
        command: "bun install",
      },
      {
        movedToBackground: true,
        processId: "proc-99",
        output: "Resolving dependencies...\n",
      } as {
        movedToBackground: boolean;
        processId: string;
        output: string;
        status?: string;
        message?: string;
      },
    );

    const restarted = createHostBackgroundProcessRegistry({
      jobsDir,
      now: () => 2_000,
    });
    const activeGrants = [
      {
        id: "grant-1",
        botId: "bot-1",
        actorId: "user-1",
        revoked: false,
      },
    ];
    expect(
      restarted.resolve(
        { processId: "proc-99", botId: "bot-1", actorId: "user-1" },
        activeGrants,
      ),
    ).toEqual({
      grantId: "grant-1",
      botId: "bot-1",
      actorId: "user-1",
    });
    expect(
      restarted
        .listFor("bot-1", "user-1", activeGrants)
        .map((r) => r.processId),
    ).toEqual(["proc-99"]);
  });

  test("forget kills the recorded process before dropping its ownership", async () => {
    const jobsDir = makeTempDir("turno-636-forget-");
    const child = sleepProcess();
    cleanup.push(child.kill);
    const registry = createHostBackgroundProcessRegistry({
      jobsDir,
      stopProcess: (pid) => process.kill(pid, "SIGTERM"),
    });
    registry.remember({
      processId: "orphan-1",
      botId: "bot-1",
      actorId: "user-1",
      grantId: "grant-1",
      pid: child.pid,
      command: "sleep 30",
    });
    expect(alive(child.pid)).toBe(true);

    registry.forget("orphan-1");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(alive(child.pid)).toBe(false);
    expect(
      registry.resolve(
        { processId: "orphan-1", botId: "bot-1", actorId: "user-1" },
        [],
      ),
    ).toBeNull();
  });

  test("a background command can be checked and is killed when the folder is revoked", async () => {
    const jobsDir = makeTempDir("turno-636-live-");
    const broker = createHostAccessBroker(Date.now, {
      jobsDir,
      localHost: true,
    });
    broker.restoreHeldGrants([
      {
        grantId: "grant-1",
        botId: "bot-1",
        actorId: "user-1",
        displayName: "Project",
        root: "/Users/me/Project",
      },
    ]);
    broker.nextDesktopOperation("user-1", [
      "run_command.background",
      "command_status",
      "command_stop",
    ]);
    const tools = hostAccessTools({
      broker,
      botId: "bot-1",
      actorId: "user-1",
    });
    const run = tools.find((tool) => tool.name === "host_run_command");
    const status = tools.find((tool) => tool.name === "host_command_status");
    if (!run || !status) throw new Error("host command tools were not offered");

    const child = sleepProcess();
    cleanup.push(child.kill);
    const answer = run.execute({
      grantId: "grant-1",
      path: ".",
      command: "sleep 30",
      background: true,
    });
    await Promise.resolve();
    const lease = broker.nextDesktopOperation("user-1");
    expect(lease?.operations[0]).toMatchObject({
      kind: "run_command",
      grantId: "grant-1",
      background: true,
    });
    broker.resolveDesktopOperation({
      operationId: lease!.operations[0]!.operationId,
      ok: true,
      result: {
        processId: "proc-live",
        pid: child.pid,
        movedToBackground: true,
        output: "still running\n",
      },
    });
    expect(await answer).toContain("ainda rodando, veja depois com proc-live");

    // The agent comes back later and reads the live output through the real tool.
    const statusAnswer = status.execute({
      processId: "proc-live",
      waitMs: 0,
    });
    await Promise.resolve();
    const statusLease = broker.nextDesktopOperation("user-1");
    expect(statusLease?.operations[0]).toMatchObject({
      kind: "command_status",
      processId: "proc-live",
    });
    broker.resolveDesktopOperation({
      operationId: statusLease!.operations[0]!.operationId,
      ok: true,
      result: {
        running: true,
        status: "running",
        output: "still running\n",
        pid: child.pid,
      },
    });
    expect(await statusAnswer).toContain("still running");

    // Revoking the folder kills the recorded process before the ownership is dropped.
    broker.revokeGrant("grant-1", "user-1");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(alive(child.pid)).toBe(false);
    expect(
      broker.backgroundProcessFor({
        processId: "proc-live",
        botId: "bot-1",
        actorId: "user-1",
      }),
    ).toBeNull();
  });
});
