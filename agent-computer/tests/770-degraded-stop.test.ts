import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSandboxBackgroundJobRunner,
  isProcessAlive,
} from "../src/background-jobs";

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

describe("#770 r4: stop tells the truth when the wrapper is already gone", () => {
  test.skipIf(!linux)(
    "a wrapper killed with an env-cleared child yields degraded, not a clean stopped",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-r4-degraded-"));
      const runner = createSandboxBackgroundJobRunner({
        workspaceDir: ws,
        seatId: "bot-a",
      });
      const started = await runner.exec({
        command:
          "echo $$ > main.pid; env -i /usr/bin/setsid sh -c 'sleep 300 & echo $! > child.pid'; sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      const childPath = join(ws, "child.pid");
      const mainPath = join(ws, "main.pid");
      expect(
        await waitFor(() => {
          try {
            return (
              Number(readFileSync(childPath, "utf8")) > 0 &&
              Number(readFileSync(mainPath, "utf8")) > 0
            );
          } catch {
            return false;
          }
        }, 3_000),
      ).toBe(true);
      const child = Number(readFileSync(childPath, "utf8").trim());
      const main = Number(readFileSync(mainPath, "utf8").trim());

      // The command kills its wrapper; the env-cleared grandchild is not attributable.
      process.kill(started.pid!, "SIGKILL");
      expect(await waitFor(() => !isProcessAlive(started.pid!), 2_000)).toBe(
        true,
      );
      expect(await waitFor(() => isProcessAlive(child), 1_000)).toBe(true);

      // The surviving bash still holds the wrapper's pipes, so `close` has not fired and the map
      // rightly keeps it running; the stop is where the contract must admit the uncertainty.
      const stopped = await runner.stop({
        jobId: started.jobId!,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      expect(stopped.stopped).toBe(true);
      expect(stopped.degraded).toBe(true);
      expect(stopped.message).toContain("may still be running");
      expect(await waitFor(() => isProcessAlive(child), 1_000)).toBe(true);

      try {
        process.kill(child, "SIGKILL");
      } catch {
        // Already gone.
      }
      try {
        process.kill(main, "SIGKILL");
      } catch {
        // The marker sweep already ended the marked shell; only the env-cleared child survived.
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      await runner.killAll();
    },
    20_000,
  );

  test.skipIf(!linux)(
    "a normal live stop stays clean and is not marked degraded",
    async () => {
      const ws = mkdtempSync(join(tmpdir(), "770-r4-clean-"));
      const runner = createSandboxBackgroundJobRunner({
        workspaceDir: ws,
        seatId: "bot-a",
      });
      const started = await runner.exec({
        command: "sleep 300",
        background: true,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      const stopped = await runner.stop({
        jobId: started.jobId!,
        threadId: "thread-a",
        agentId: "bot-a",
      });
      expect(stopped.degraded).toBeUndefined();
      expect(stopped.message).toBeUndefined();
      expect(isProcessAlive(started.pid!)).toBe(false);
      await runner.killAll();
    },
    10_000,
  );
});
