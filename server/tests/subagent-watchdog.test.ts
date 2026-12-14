import { describe, expect, test } from "bun:test";
import {
  classifyStreamEvent,
  DEFAULT_SUBAGENT_INACTIVITY_MS,
  SubagentInactivityWatchdog,
} from "../src/agents/subagent-watchdog";

describe("Subagent inactivity watchdog (#674)", () => {
  test("stops a subagent whose provider goes silent after the first token and reports 'subagente parado sem progresso há N min' with what it did so far", () => {
    let clock = 1_000_000;
    const stalledEvents: string[] = [];

    const watchdog = new SubagentInactivityWatchdog({
      inactivityMs: DEFAULT_SUBAGENT_INACTIVITY_MS, // 5 min
      now: () => clock,
      onStall: (event) => stalledEvents.push(event.message),
    });

    // Subagent runs a tool and emits its first token, then the fake provider goes silent.
    clock += 10_000;
    watchdog.record({ kind: "tool_start", toolName: "search_notes" });
    clock += 5_000;
    watchdog.record({
      kind: "text",
      text: "Found 3 notes on Q4 expenses; reading the second one",
    });

    // After 4 minutes of silence (< 5 min threshold), it is still alive.
    clock += 4 * 60_000;
    expect(watchdog.sweep()).toBeNull();
    expect(watchdog.signal.aborted).toBe(false);

    // At 5 minutes of silence since the last token, the watchdog fires and aborts the signal.
    clock += 60_000;
    const stall = watchdog.sweep();
    expect(stall).not.toBeNull();
    expect(watchdog.signal.aborted).toBe(true);
    expect(stall?.minutes).toBe(5);
    expect(stall?.message).toContain("subagente parado sem progresso há 5 min");
    expect(stall?.message).toContain("1 etapa concluída (search_notes)");
    expect(stall?.message).toContain(
      'último progresso: "Found 3 notes on Q4 expenses; reading the second one"',
    );
    expect(stalledEvents).toHaveLength(1);
  });

  test("does not stop a healthy 30-minute subagent turn that makes slow but continuous progress (tokens, tools, and long-running command output)", () => {
    let clock = 2_000_000;
    const watchdog = new SubagentInactivityWatchdog({
      inactivityMs: 5 * 60_000, // 5 min inactivity ceiling
      now: () => clock,
    });

    // Simulate a 30-minute run with an event every 3 minutes (10 intervals = 30 min total).
    for (let step = 1; step <= 10; step += 1) {
      clock += 3 * 60_000;
      expect(watchdog.sweep()).toBeNull();
      if (step % 3 === 1) {
        watchdog.record({
          kind: "tool_start",
          toolName: `analyze_batch_${step}`,
        });
      } else if (step % 3 === 2) {
        // Long-running command streaming stdout chunks keeps the watchdog alive.
        watchdog.record({
          kind: "command_output",
          toolName: "computer_run_command",
          output: `[batch ${step}] processed 500/1000 rows...`,
        });
      } else {
        watchdog.record({
          kind: "text",
          text: `Completed milestone ${step} of 10.`,
        });
      }
    }

    expect(watchdog.sweep()).toBeNull();
    expect(watchdog.signal.aborted).toBe(false);
    watchdog.close();
  });

  test("does not stop a subagent that is waiting on human approval, even across a 20-minute approval wait", () => {
    let clock = 3_000_000;
    const watchdog = new SubagentInactivityWatchdog({
      inactivityMs: 5 * 60_000,
      now: () => clock,
    });

    watchdog.record({ kind: "tool_start", toolName: "post_note" });
    watchdog.enterApprovalWait();
    expect(watchdog.isWaitingForApproval).toBe(true);

    // 20 minutes pass while waiting on human approval — watchdog must not trigger.
    clock += 20 * 60_000;
    expect(watchdog.sweep()).toBeNull();
    expect(watchdog.signal.aborted).toBe(false);

    // Once approval wait ends, the clock resets from `now()`.
    watchdog.exitApprovalWait();
    expect(watchdog.isWaitingForApproval).toBe(false);
    clock += 4 * 60_000;
    expect(watchdog.sweep()).toBeNull();
    expect(watchdog.signal.aborted).toBe(false);
  });

  test("does not trigger during 6 minutes of reasoning-only events (#799)", () => {
    let clock = 4_000_000;
    const watchdog = new SubagentInactivityWatchdog({
      inactivityMs: DEFAULT_SUBAGENT_INACTIVITY_MS, // stays at 5 min
      now: () => clock,
    });

    // 6 minutes total (12 intervals of 30s) emitting only reasoning/thinking events.
    const streamEvents = [
      { type: "REASONING_START" },
      { type: "REASONING_MESSAGE_CONTENT", delta: "Checking edge cases..." },
      { type: "THINKING_TEXT_MESSAGE_CONTENT", delta: "Verifying totals..." },
    ];
    for (let i = 0; i < 12; i += 1) {
      clock += 30_000;
      const classified = classifyStreamEvent(
        streamEvents[i % streamEvents.length],
      );
      expect(classified?.kind).toBe("reasoning");
      watchdog.record(classified!);
      expect(watchdog.sweep()).toBeNull();
      expect(watchdog.signal.aborted).toBe(false);
    }

    // Reasoning chunks do not pollute spoken output in the snapshot.
    expect(watchdog.progressSnapshot().said).toBeUndefined();
    expect(watchdog.signal.aborted).toBe(false);

    // Real silence after reasoning ends still triggers at 5 minutes.
    clock += 5 * 60_000;
    const stall = watchdog.sweep();
    expect(stall).not.toBeNull();
    expect(stall?.minutes).toBe(5);
    expect(watchdog.signal.aborted).toBe(true);
  });

  test("stops a subagent whose stream only sends bare pings for more than 5 minutes (#799)", () => {
    let clock = 5_000_000;
    const watchdog = new SubagentInactivityWatchdog({
      inactivityMs: DEFAULT_SUBAGENT_INACTIVITY_MS, // stays at 5 min
      now: () => clock,
    });

    const pingEvents = [
      { type: "RAW", event: { ping: true } },
      { type: "CUSTOM", name: "stream.keepalive", value: {} },
      { type: "STEP_STARTED", stepName: "model" },
      { type: "STATE_DELTA", delta: [] },
    ];

    // Four minutes of transport pings only: still under the threshold.
    for (let i = 0; i < 4; i += 1) {
      clock += 60_000;
      const classified = classifyStreamEvent(pingEvents[i % pingEvents.length]);
      expect(classified?.kind).toBe("ping");
      watchdog.record(classified!);
      expect(watchdog.sweep()).toBeNull();
      expect(watchdog.signal.aborted).toBe(false);
    }

    // At 5 minutes without any reasoning, text, tool or tool heartbeat, the zombie is stopped.
    clock += 60_000;
    const stall = watchdog.sweep();
    expect(stall).not.toBeNull();
    expect(stall?.minutes).toBe(5);
    expect(watchdog.signal.aborted).toBe(true);
  });

  test("a long server-side tool stays alive through openbot.tool.pending heartbeats (#799)", () => {
    let clock = 6_000_000;
    const watchdog = new SubagentInactivityWatchdog({
      inactivityMs: DEFAULT_SUBAGENT_INACTIVITY_MS,
      now: () => clock,
    });

    // Six minutes of tool.pending heartbeats, no text and no reasoning: the tool is still working.
    for (let i = 0; i < 12; i += 1) {
      clock += 30_000;
      const classified = classifyStreamEvent({
        type: "CUSTOM",
        name: "openbot.tool.pending",
        value: {},
      });
      expect(classified?.kind).toBe("heartbeat");
      watchdog.record(classified!);
      expect(watchdog.sweep()).toBeNull();
      expect(watchdog.signal.aborted).toBe(false);
    }

    watchdog.close();
  });

  test("classifyStreamEvent handles reasoning, pings, text, tools, and invalid inputs", () => {
    expect(classifyStreamEvent(null)).toBeNull();
    expect(classifyStreamEvent({})).toBeNull();
    expect(
      classifyStreamEvent({ type: "REASONING_MESSAGE_CONTENT", delta: "hmm" }),
    ).toEqual({ kind: "reasoning", text: "hmm" });
    expect(classifyStreamEvent({ type: "THINKING_START" })).toEqual({
      kind: "reasoning",
    });
    expect(classifyStreamEvent({ type: "RAW" })).toEqual({ kind: "ping" });
    // A bare keepalive is liveness, not progress; the harness tool heartbeat is progress.
    expect(
      classifyStreamEvent({ type: "CUSTOM", name: "stream.keepalive" }),
    ).toEqual({ kind: "ping" });
    expect(
      classifyStreamEvent({ type: "CUSTOM", name: "openbot.tool.pending" }),
    ).toEqual({ kind: "heartbeat" });
    expect(
      classifyStreamEvent({ type: "TEXT_MESSAGE_CONTENT", delta: "hi" }),
    ).toEqual({ kind: "text", text: "hi" });
    expect(
      classifyStreamEvent({ type: "TOOL_CALL_START", toolCallName: "search" }),
    ).toEqual({ kind: "tool_start", toolName: "search" });
    expect(
      classifyStreamEvent({ type: "TOOL_CALL_END", toolCallName: "search" }),
    ).toEqual({ kind: "tool_end", toolName: "search" });
  });
});
