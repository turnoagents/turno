import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import {
  createProfileProxySupervisor,
  type ProxyProcess,
} from "../src/model-accounts/profile-proxy";
import {
  createProxyRunGuard,
  guardedTurnRunner,
  PROXY_RUN_FAILED_SENTENCE,
  proxyRunGuard,
} from "../src/model-accounts/proxy-runs";

const owner = { kind: "person" as const, userId: "alice" };

/**
 * A background turn (routine, subagent, handoff) uses the same guarded runner. The runTurn here
 * stands in for the model call: the point is that it is not reached until the proxy gate has
 * restarted the proxy.
 */
function harness(home: string) {
  let clock = 1_000_000;
  let nextPort = 42000;
  const spawn = async (): Promise<ProxyProcess> => ({
    port: nextPort++,
    kill: () => {},
    exited: new Promise<number>(() => {}),
  });
  const supervisor = createProfileProxySupervisor({
    python: "python3",
    source: "/src",
    script: "/s.py",
    spawn,
    idleMs: 15 * 60_000,
    now: () => clock,
  });
  const guard = createProxyRunGuard({
    routeOf: (botId) => (botId === "bot-1" ? { ownerScope: owner } : undefined),
    healthy: async (scope) =>
      supervisor.isRunning(
        scope.kind === "company" ? "company" : `person:${scope.userId}`,
      ),
    restart: async (scope) => {
      await supervisor.restart(
        scope.kind === "company" ? "company" : `person:${scope.userId}`,
        home,
      );
    },
    audit: async () => {},
  });
  return {
    supervisor,
    guard,
    advance: (ms: number) => {
      clock += ms;
    },
    sweep: () => supervisor.sweep(),
  };
}

describe("background turns go through the proxy gate", () => {
  test("a routine after the idle sweep restarts the proxy before the model", async () => {
    const dir = await mkdtemp(join(tmpdir(), "a7b-routine-"));
    const h = harness(dir);
    try {
      await h.supervisor.ensure("person:alice", dir);
      h.advance(15 * 60_000 + 1);
      expect(h.sweep()).toEqual(["person:alice"]);
      expect(h.supervisor.isRunning("person:alice")).toBe(false);

      const calls: string[] = [];
      const previous = proxyRunGuard.current;
      proxyRunGuard.current = h.guard;
      try {
        const runTurn = guardedTurnRunner(async (input) => {
          calls.push(`model:${input.agentId}`);
          return { replyText: "ok" };
        });
        await runTurn({ agentId: "bot-1" } as never);
      } finally {
        proxyRunGuard.current = previous;
      }
      expect(calls).toEqual(["model:bot-1"]);
      expect(h.supervisor.isRunning("person:alice")).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the same wrapper used by a subagent does not reach the model on a refusal", async () => {
    const previous = proxyRunGuard.current;
    let called = false;
    try {
      const runTurn = guardedTurnRunner(async () => {
        called = true;
        return { replyText: "ok" };
      });
      // No proxy is running, and the guard's restart cannot be reached because no home exists;
      // the test only needs the refusal path, so use a guard that refuses directly.
      const refusing = createProxyRunGuard({
        routeOf: () => ({ ownerScope: owner }),
        healthy: async () => false,
        restart: async () => {
          throw new Error("unavailable");
        },
        audit: async () => {},
      });
      proxyRunGuard.current = refusing;
      await expect(runTurn({ agentId: "bot-1" } as never)).rejects.toThrow(
        PROXY_RUN_FAILED_SENTENCE,
      );
      expect(called).toBe(false);
    } finally {
      proxyRunGuard.current = previous;
    }
  });

  test("an irrecoverable routine ends with the sentence and no model call", async () => {
    const previous = proxyRunGuard.current;
    proxyRunGuard.current = createProxyRunGuard({
      routeOf: () => ({ ownerScope: owner }),
      healthy: async () => false,
      restart: async () => {
        throw new Error("unavailable");
      },
      audit: async () => {},
    });
    let called = false;
    try {
      const runTurn: TurnRunner = guardedTurnRunner(async () => {
        called = true;
        return { replyText: "ok" };
      });
      await expect(runTurn({ agentId: "bot-1" } as never)).rejects.toThrow(
        PROXY_RUN_FAILED_SENTENCE,
      );
      expect(called).toBe(false);
    } finally {
      proxyRunGuard.current = previous;
    }
  });
});
