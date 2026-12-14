import { describe, expect, test } from "bun:test";
import { AbstractAgent } from "@ag-ui/client";
import { Observable } from "rxjs";
import { createSubagents } from "../src/agents/subagent";
import type { AuditEventInput } from "../src/audit";

/**
 * The acceptance path for #674, through the real `createSubagents` tool: a subagent whose provider
 * never emits an event is stopped at the threshold, the parent receives the explicit stall result,
 * and the trail records `subagent.stalled`.
 *
 * The turn runner is the real one; only the model runner is a fake that never emits, and the
 * inactivity window is scaled down to 50 ms so the test is deterministic and fast.
 */
class SilentAgent extends AbstractAgent {
  aborts = 0;

  abortRun(): void {
    this.aborts += 1;
  }
}

describe("a silent subagent through createSubagents (#674)", () => {
  test("the parent receives answer.error and the audit gets subagent.stalled", async () => {
    const events: AuditEventInput[] = [];
    const subagents = createSubagents({
      turn: {
        admission: async ({ signal }) => signal ?? new AbortController().signal,
        intelligence: {
          getOrCreateThread: async () => undefined,
          getThreadMessages: async () => ({ messages: [] }),
          ɵacquireThreadLock: async () => undefined,
          ɵrenewThreadLock: async () => undefined,
          ɵcleanupThreadLock: async () => undefined,
        },
        runner: {
          run: () => new Observable(() => undefined),
          stop: async () => true,
        },
        inactivityMs: 50,
        abortGraceMs: 50,
      },
      buildAgentFor: async () => new SilentAgent({ agentId: "silent-child" }),
      withdrawApprovals: async () => undefined,
      inactivityMs: 50,
      auditStore: {
        insert: async (event) => {
          events.push(event);
        },
      },
    });

    const answer = await subagents
      .toolForRun({
        actorId: "owner",
        botId: "bot",
        threadId: "parent-thread",
        initiator: { kind: "person" },
      })
      .execute(
        { task: "Read the slow provider.", answer: "The answer." },
        { toolCallId: "stall-call" },
      );

    const result = JSON.parse(answer) as {
      error?: string;
      handedBack?: unknown;
    };
    expect(result.handedBack).toBeUndefined();
    expect(result.error).toContain(
      "Subagent stopped: subagente parado sem progresso",
    );
    expect(result.error).toContain("sem progresso há 1 min");

    const stall = events.find(
      (event) => event.eventType === "subagent.stalled",
    );
    expect(stall).toBeDefined();
    expect(stall?.payload).toMatchObject({
      bot: "bot",
      parentThreadId: "parent-thread",
      runId: expect.any(String),
    });
    expect(stall?.payload?.silentForMs).toBeGreaterThanOrEqual(50);
  }, 10_000);

  /**
   * #799: a provider that keeps the socket alive with bare pings, but never reasons, speaks or
   * calls a tool, is a zombie. The turn runner's own timer is pushed forward by every event, so
   * only the watchdog's own clock can catch it. The window is scaled down to 120 ms.
   */
  test("a subagent whose stream only sends RAW pings is stopped as stalled", async () => {
    const events: AuditEventInput[] = [];
    const subagents = createSubagents({
      turn: {
        admission: async ({ signal }) => signal ?? new AbortController().signal,
        intelligence: {
          getOrCreateThread: async () => undefined,
          getThreadMessages: async () => ({ messages: [] }),
          ɵacquireThreadLock: async () => undefined,
          ɵrenewThreadLock: async () => undefined,
          ɵcleanupThreadLock: async () => undefined,
        },
        runner: {
          run: () =>
            new Observable((subscriber) => {
              const timer = setInterval(
                () => subscriber.next({ type: "RAW", event: { ping: true } }),
                10,
              );
              return () => clearInterval(timer);
            }),
          stop: async () => true,
        },
        inactivityMs: 120,
        abortGraceMs: 120,
      },
      buildAgentFor: async () =>
        new SilentAgent({ agentId: "ping-only-child" }),
      withdrawApprovals: async () => undefined,
      inactivityMs: 120,
      auditStore: {
        insert: async (event) => {
          events.push(event);
        },
      },
    });

    const answer = await subagents
      .toolForRun({
        actorId: "owner",
        botId: "bot",
        threadId: "parent-thread",
        initiator: { kind: "person" },
      })
      .execute(
        { task: "Only ping, do nothing.", answer: "The answer." },
        { toolCallId: "ping-only-call" },
      );

    const result = JSON.parse(answer) as { error?: string };
    expect(result.error).toContain(
      "Subagent stopped: subagente parado sem progresso",
    );
    const stall = events.find(
      (event) => event.eventType === "subagent.stalled",
    );
    expect(stall).toBeDefined();
    expect(stall?.payload).toMatchObject({
      bot: "bot",
      parentThreadId: "parent-thread",
      runId: expect.any(String),
    });
  }, 10_000);
});
