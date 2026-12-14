import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSandboxBackgroundJobRunner,
  isProcessAlive,
} from "../src/background-jobs";

const linux = process.platform === "linux";

/** Zombies are not running processes: the same rule the product uses (#770 r4, P3). */
function alive(pid: number): boolean {
  return isProcessAlive(pid);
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
    return Number(raw.slice(raw.lastIndexOf(")") + 2).split(" ")[1]);
  } catch {
    return -1;
  }
}

function readPid(path: string): number {
  return Number(readFileSync(path, "utf8").trim());
}

function markedLeft(jobId: string): number {
  const marker = `TURNO_JOB_ID=${jobId}`;
  let left = 0;
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const environ = readFileSync(`/proc/${name}/environ`).toString("utf8");
      if (environ.split("\0").includes(marker)) left += 1;
    } catch {
      // Gone or not ours.
    }
  }
  return left;
}

function writeScript(workspaceDir: string, name: string, body: string): string {
  const path = join(workspaceDir, name);
  writeFileSync(path, body, { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
}

const daemonScript = `#!/bin/bash
( /bin/sleep 300 & echo $! > grandchild.pid ) &
exit 0
`;

describe("Sentinel #770 r3: escape, wrong kill, fork storm and death paths", () => {
  test.skipIf(!linux)(
    "env -i + setsid + double fork is reparented to the wrapper and dies on stop",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-attack-env-"));
      writeScript(ws, "daemon.sh", daemonScript);
      const runner = createSandboxBackgroundJobRunner({ workspaceDir: ws });
      const started = await runner.exec({
        command: "env -i /usr/bin/setsid /bin/bash ./daemon.sh",
        background: true,
        threadId: "a-env",
        agentId: "bot",
      });
      expect(
        await waitFor(() => {
          try {
            return readPid(join(ws, "grandchild.pid")) > 0;
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      const child = readPid(join(ws, "grandchild.pid"));
      expect(await waitFor(() => ppidOf(child) === started.pid, 3_000)).toBe(
        true,
      );
      await runner.stop({
        jobId: started.jobId!,
        threadId: "a-env",
        agentId: "bot",
      });
      expect(await waitFor(() => !alive(child), 2_000)).toBe(true);
      expect(isProcessAlive(started.pid!)).toBe(false);
      await runner.killAll();
    },
    15_000,
  );

  test.skipIf(!linux)(
    "a child that kills the wrapper but keeps the marker is still stopped",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-attack-kill-marked-"));
      writeScript(
        ws,
        "kill-wrapper.sh",
        `#!/bin/bash
/usr/bin/setsid /bin/sleep 300 &
echo $! > child.pid
wait
`,
      );
      const runner = createSandboxBackgroundJobRunner({ workspaceDir: ws });
      const started = await runner.exec({
        command: "/bin/bash ./kill-wrapper.sh",
        background: true,
        threadId: "a-marked",
        agentId: "bot",
      });
      expect(
        await waitFor(() => {
          try {
            return readPid(join(ws, "child.pid")) > 0;
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      const child = readPid(join(ws, "child.pid"));
      process.kill(started.pid!, "SIGKILL");
      await waitFor(() => !isProcessAlive(started.pid!), 2_000);
      await runner.stop({
        jobId: started.jobId!,
        threadId: "a-marked",
        agentId: "bot",
      });
      expect(await waitFor(() => !alive(child), 2_000)).toBe(true);
      await runner.killAll();
    },
    15_000,
  );

  test.skipIf(!linux)(
    "a child that kills the wrapper and clears the environment escapes stop",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-attack-kill-env-"));
      writeScript(
        ws,
        "kill-wrapper.sh",
        `#!/bin/bash
env -i /usr/bin/setsid /bin/sleep 300 &
echo $! > child.pid
wait
`,
      );
      const runner = createSandboxBackgroundJobRunner({ workspaceDir: ws });
      const started = await runner.exec({
        command: "/bin/bash ./kill-wrapper.sh",
        background: true,
        threadId: "a-env-escape",
        agentId: "bot",
      });
      expect(
        await waitFor(() => {
          try {
            return readPid(join(ws, "child.pid")) > 0;
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      const child = readPid(join(ws, "child.pid"));
      process.kill(started.pid!, "SIGKILL");
      await waitFor(() => !isProcessAlive(started.pid!), 2_000);
      await runner.stop({
        jobId: started.jobId!,
        threadId: "a-env-escape",
        agentId: "bot",
      });
      // Documented limitation: wrapper dead + env -i means the marker is gone and the
      // tree root cannot be trusted, so the runner leaves the process alone.
      expect(await waitFor(() => alive(child), 1_000)).toBe(true);
      process.kill(child, "SIGKILL");
      await runner.killAll();
    },
    15_000,
  );

  test.skipIf(!linux)(
    "a fork storm during stop leaves no recorded child alive",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-attack-storm-"));
      writeScript(
        ws,
        "storm.sh",
        `#!/bin/bash
i=0
while [ $i -lt 150 ]; do
  env -i /usr/bin/setsid /bin/sleep 300 &
  echo $! >> pids.txt
  i=$((i+1))
done
wait
`,
      );
      const runner = createSandboxBackgroundJobRunner({ workspaceDir: ws });
      const started = await runner.exec({
        command: "/bin/bash ./storm.sh",
        background: true,
        threadId: "a-storm",
        agentId: "bot",
      });
      const pidsPath = join(ws, "pids.txt");
      expect(
        await waitFor(() => {
          try {
            return (
              readFileSync(pidsPath, "utf8").trim().split("\n").length >= 40
            );
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      await runner.stop({
        jobId: started.jobId!,
        threadId: "a-storm",
        agentId: "bot",
      });
      await new Promise((resolve) => setTimeout(resolve, 800));
      const pids = readFileSync(pidsPath, "utf8")
        .trim()
        .split("\n")
        .map(Number);
      const survivors = pids.filter((pid) => alive(pid));
      expect(survivors).toEqual([]);
      expect(markedLeft(started.jobId!)).toBe(0);
      expect(isProcessAlive(started.pid!)).toBe(false);
      await runner.killAll();
    },
    20_000,
  );

  test.skipIf(!linux)(
    "stopping one conversation leaves another conversation's job alive",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-attack-cross-"));
      const runner = createSandboxBackgroundJobRunner({ workspaceDir: ws });
      const a = await runner.exec({
        command: "sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot",
      });
      const b = await runner.exec({
        command: "sleep 300",
        background: true,
        threadId: "thread-b",
        agentId: "bot",
      });
      expect(isProcessAlive(a.pid!)).toBe(true);
      expect(isProcessAlive(b.pid!)).toBe(true);
      await runner.stop({
        jobId: a.jobId!,
        threadId: "thread-a",
        agentId: "bot",
      });
      expect(await waitFor(() => !isProcessAlive(a.pid!), 2_000)).toBe(true);
      expect(isProcessAlive(b.pid!)).toBe(true);
      const bStatus = await runner.status({
        jobId: b.jobId!,
        threadId: "thread-b",
        agentId: "bot",
      });
      expect(bStatus.status).toBe("running");
      await runner.stop({
        jobId: b.jobId!,
        threadId: "thread-b",
        agentId: "bot",
      });
      await runner.killAll();
    },
    15_000,
  );

  test.skipIf(!linux)(
    "a new runner over the same workspace adopts a live wrapper and stops it",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-attack-restart-live-"));
      const first = createSandboxBackgroundJobRunner({ workspaceDir: ws });
      const started = await first.exec({
        command: "sleep 300",
        background: true,
        threadId: "a-live",
        agentId: "bot",
      });
      await waitFor(() => isProcessAlive(started.pid!), 1_000);
      const second = createSandboxBackgroundJobRunner({ workspaceDir: ws });
      const status = await second.status({
        jobId: started.jobId!,
        threadId: "a-live",
        agentId: "bot",
      });
      expect(status.status).toBe("running");
      await second.stop({
        jobId: started.jobId!,
        threadId: "a-live",
        agentId: "bot",
      });
      expect(await waitFor(() => !isProcessAlive(started.pid!), 2_000)).toBe(
        true,
      );
      await first.killAll();
      await second.killAll();
    },
    15_000,
  );

  test.skipIf(!linux)(
    "lifetime, conversation cleanup and killAll kill an env -i child",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-attack-paths-"));
      writeScript(ws, "daemon.sh", daemonScript);
      const runner = createSandboxBackgroundJobRunner({ workspaceDir: ws });

      const lifetime = await runner.exec({
        command: "env -i /usr/bin/setsid /bin/bash ./daemon.sh",
        background: true,
        threadId: "a-lifetime",
        agentId: "bot",
        maxLifetimeMs: 500,
      });
      await waitFor(() => {
        try {
          return readPid(join(ws, "grandchild.pid")) > 0;
        } catch {
          return false;
        }
      }, 3_000);
      const lifetimeChild = readPid(join(ws, "grandchild.pid"));
      expect(await waitFor(() => !alive(lifetimeChild), 2_500)).toBe(true);
      const lifetimeStatus = await runner.status({
        jobId: lifetime.jobId!,
        threadId: "a-lifetime",
        agentId: "bot",
      });
      expect(lifetimeStatus.status).toBe("timed_out");

      const _cleaned = await runner.exec({
        command: "env -i /usr/bin/setsid /bin/bash ./daemon.sh",
        background: true,
        threadId: "a-clean",
        agentId: "bot",
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      const cleanedChild = readPid(join(ws, "grandchild.pid"));
      await runner.cleanupConversation({
        threadId: "a-clean",
        agentId: "bot",
      });
      expect(await waitFor(() => !alive(cleanedChild), 2_000)).toBe(true);

      const _wiped = await runner.exec({
        command: "env -i /usr/bin/setsid /bin/bash ./daemon.sh",
        background: true,
        threadId: "a-wipe",
        agentId: "bot",
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      const wipedChild = readPid(join(ws, "grandchild.pid"));
      await runner.killAll();
      expect(await waitFor(() => !alive(wipedChild), 2_000)).toBe(true);
      await runner.killAll();
    },
    20_000,
  );

  test.skipIf(!linux)(
    "a short command that disowns an env -i child leaves nothing behind",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-attack-short-"));
      const runner = createSandboxBackgroundJobRunner({ workspaceDir: ws });
      const result = await runner.exec({
        command:
          "env -i /usr/bin/setsid /bin/sleep 300 & echo $! > child.pid; disown",
        threadId: "a-short",
        agentId: "bot",
        timeoutMs: 5_000,
      });
      expect(result.exitCode).toBe(0);
      const child = readPid(join(ws, "child.pid"));
      expect(await waitFor(() => !alive(child), 2_000)).toBe(true);
      await runner.killAll();
    },
    15_000,
  );

  test.skipIf(!linux)(
    "a bun:ffi failure fails the job with a clear error and a structured event",
    async () => {
      const source = mkdtempSync(join(tmpdir(), "770-attack-ffi-src-"));
      // Copy only what background-jobs and the wrapper import. Copying the whole src tree hits a
      // Bun 1.4.5 EBADF in this test setup and is unnecessary for the injection.
      for (const file of [
        "background-jobs.ts",
        "job-wrapper.ts",
        "process-tree.ts",
        "shell-env.ts",
      ])
        cpSync(join(import.meta.dir, "../src", file), join(source, file));
      const wrapperPath = join(source, "job-wrapper.ts");
      const wrapper = readFileSync(wrapperPath, "utf8");
      writeFileSync(
        wrapperPath,
        wrapper.replace(
          'dlopen("libc.so.6"',
          'dlopen("libc-does-not-exist.so.6"',
        ),
      );
      const copied = (await import(
        `${source}/background-jobs.ts`
      )) as typeof import("../src/background-jobs");
      const ws = mkdtempSync(join(tmpdir(), "770-attack-ffi-ws-"));
      writeScript(ws, "daemon.sh", daemonScript);
      const runner = copied.createSandboxBackgroundJobRunner({
        workspaceDir: ws,
      });
      const logged: string[] = [];
      const originalError = console.error;
      console.error = (...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      };
      try {
        await expect(
          runner.exec({
            command: "env -i /usr/bin/setsid /bin/bash ./daemon.sh",
            background: true,
            threadId: "a-ffi",
            agentId: "bot",
          }),
        ).rejects.toBeInstanceOf(copied.BackgroundJobSubreaperUnavailableError);
      } finally {
        console.error = originalError;
      }
      expect(
        logged.some((line) =>
          line.includes("background-job-subreaper-unavailable"),
        ),
      ).toBe(true);
      // The job is refused before it is announced. A process the command managed to start without a
      // subreaper is not attributable; clean it up by pid so it does not outlive the test.
      await new Promise((resolve) => setTimeout(resolve, 300));
      try {
        const orphan = readPid(join(ws, "grandchild.pid"));
        if (isProcessAlive(orphan)) process.kill(orphan, "SIGKILL");
      } catch {
        // The command never got far enough to write the pid.
      }
      await runner.killAll();
    },
    20_000,
  );
});
