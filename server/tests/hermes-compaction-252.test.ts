import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { fitHistoryForModel } from "../src/conversation/context-fit";
import {
  applyCompactionWindow,
  INITIAL_COMPACTION_RETRY_STATE,
  normalizeMultilineAssistantText,
  pruneOldToolOutputs,
  runResilientCompaction,
} from "../src/conversation/hermes-compaction";

function makeConversation(turns: number): Message[] {
  const msgs: Message[] = [
    {
      id: "sys-1",
      role: "system",
      content: "Always follow the agent instructions.",
    },
  ];
  for (let i = 1; i <= turns; i += 1) {
    msgs.push({
      id: `u-${i}`,
      role: "user",
      content: `Turn ${i}: please check invoice batch ${i} and summarize the findings.`,
    });
    msgs.push({
      id: `a-${i}`,
      role: "assistant",
      content: `Completed analysis for batch ${i}: totals verified and ready for next step.`,
    });
  }
  return msgs;
}

describe("#252 Hermes v1.0.0 compaction defect fixes", () => {
  test("1) All summary routes return 500: never commits fallback, keeps full history, backs off and retries next turn", async () => {
    const messages = makeConversation(10);
    let routeCalls = 0;
    const failingRoutes = [
      {
        name: "primary",
        summarize: async () => {
          routeCalls += 1;
          throw new Error("HTTP 500 Internal Server Error");
        },
      },
      {
        name: "secondary",
        summarize: async () => {
          routeCalls += 1;
          throw new Error("HTTP 500 Upstream Failed");
        },
      },
    ];

    const t0 = 1_000_000;
    const first = await runResilientCompaction({
      messages,
      previousState: null,
      summarizeRoutes: failingRoutes,
      retryState: INITIAL_COMPACTION_RETRY_STATE,
      nowMs: t0,
    });
    expect(first.committed).toBe(false);
    expect(first.state).toBeNull();
    expect(first.reason).toBe("summary_routes_failed");
    expect(first.retryState.consecutiveFailures).toBe(1);
    expect(first.retryState.nextRetryAtMs).toBeGreaterThan(t0);
    expect(routeCalls).toBe(2);

    // History is completely untouched when compaction fails.
    expect(applyCompactionWindow(messages, first.state)).toHaveLength(
      messages.length,
    );

    // Immediate next turn respects backoff (does not hammer failing provider).
    const duringBackoff = await runResilientCompaction({
      messages,
      previousState: first.state,
      summarizeRoutes: failingRoutes,
      retryState: first.retryState,
      nowMs: t0 + 1_000,
    });
    expect(duringBackoff.committed).toBe(false);
    expect(duringBackoff.reason).toBe("backoff_active");
    expect(routeCalls).toBe(2);

    // After backoff expires, retries and succeeds when provider recovers.
    const recovered = await runResilientCompaction({
      messages,
      previousState: first.state,
      summarizeRoutes: [
        {
          name: "primary",
          summarize: async () =>
            "## Goal\nBatch audit.\n## Progress & Decisions\nDone 1-8.",
        },
      ],
      retryState: first.retryState,
      nowMs: first.retryState.nextRetryAtMs + 1,
    });
    expect(recovered.committed).toBe(true);
    expect(recovered.retryState.consecutiveFailures).toBe(0);
  });

  test("2) Provider prompt_tokens 3x higher than local estimate: recalibrates and stops after 1 ineffective attempt", async () => {
    const messages = makeConversation(6);
    // Summarizer returns a summary larger than the covered turns -> would_grow.
    const hugeSummary = "Verbose non-shrinking summary. ".repeat(200);
    const res = await runResilientCompaction({
      messages,
      previousState: null,
      summarizeRoutes: [
        { name: "primary", summarize: async () => hugeSummary },
      ],
      localEstimateTokens: 400,
      providerPromptTokens: 1200, // 3x divergence
      nowMs: 2_000_000,
    });
    expect(res.committed).toBe(false);
    expect(res.reason).toBe("would_grow");
    expect(res.retryState.calibrationFactor).toBe(3);
    expect(res.retryState.ineffectiveAttempts).toBe(1);
    expect(res.retryState.nextRetryAtMs).toBeGreaterThan(2_000_000);
  });

  test("3) Multi-paragraph assistant reply with tool in the middle preserves anchor text without doubling lines", () => {
    const anchor = "Paragraph 1 anchor: keep Q4 ledger balanced.";
    const p2 = "Paragraph 2: checked bank statement.";
    const p3 = "Paragraph 3: ready to close.";
    const duplicated = `${anchor}\n\n${anchor}\n\n${p2}\n\n${p2}\n\n${p3}`;
    const normalized = normalizeMultilineAssistantText(duplicated);
    expect(normalized).toBe(`${anchor}\n\n${p2}\n\n${p3}`);

    const convo: Message[] = [
      { id: "s1", role: "system", content: "Instructions" },
      { id: "u1", role: "user", content: "Close Q4" },
      {
        id: "a1",
        role: "assistant",
        content: duplicated,
        toolCalls: [
          {
            id: "tc1",
            type: "function",
            function: { name: "read_ledger", arguments: "{}" },
          },
        ],
      } as Message,
      { id: "t1", role: "tool", toolCallId: "tc1", content: "ok" } as Message,
      { id: "u2", role: "user", content: "Thanks" },
    ];
    const pruned = pruneOldToolOutputs(convo);
    const assistantMsg = pruned.messages.find((m) => m.id === "a1");
    expect(assistantMsg?.content).toBe(`${anchor}\n\n${p2}\n\n${p3}`);
  });

  test("4) Pruning old tool outputs shrinks model payload, preserves exitCode & file_path, and leaves stored history untouched", () => {
    const bigOut = "log line\n".repeat(200) + "exitCode=2";
    const skillOut = "# Skill Reference\n" + "detail ".repeat(200);
    const history: Message[] = [
      { id: "sys", role: "system", content: "Instructions" },
      {
        id: "a1",
        role: "assistant",
        content: "Running command",
        toolCalls: [
          {
            id: "tc-cmd",
            type: "function",
            function: { name: "run_command", arguments: '{"cmd":"pytest"}' },
          },
        ],
      } as Message,
      {
        id: "t1",
        role: "tool",
        toolCallId: "tc-cmd",
        content: bigOut,
      } as Message,
      {
        id: "a2",
        role: "assistant",
        content: "Reading skill ref",
        toolCalls: [
          {
            id: "tc-skill",
            type: "function",
            function: {
              name: "skill_view",
              arguments: '{"file_path":"skills/audit/references/rules.md"}',
            },
          },
        ],
      } as Message,
      {
        id: "t2",
        role: "tool",
        toolCallId: "tc-skill",
        content: skillOut,
      } as Message,
      // Recent tool result kept verbatim
      {
        id: "t3",
        role: "tool",
        toolCallId: "tc-recent",
        content: "recent ".repeat(200),
      } as Message,
    ];

    const result = pruneOldToolOutputs(history, {
      keepRecentToolResults: 1,
      minChars: 200,
    });
    expect(result.prunedCount).toBe(2);
    expect(result.savedChars).toBeGreaterThan(2000);
    expect(String(result.messages[2]?.content)).toContain("exitCode=2");
    expect(String(result.messages[4]?.content)).toContain(
      "file_path=skills/audit/references/rules.md",
    );
    // Recent tool output stays verbatim.
    expect(result.messages[5]?.content).toBe(history[5]?.content);
    // Original stored history array is untouched.
    expect(history[2]?.content).toBe(bigOut);
    expect(history[4]?.content).toBe(skillOut);
  });

  test("5) 500-turn conversation fits below the model context limit while keeping system instructions", () => {
    const convo = makeConversation(500);
    const fitted = fitHistoryForModel({
      messages: convo,
      // Small enough that 500 short turns exceed the high watermark, as a long conversation does.
      contextWindow: 8_000,
      maxOutputTokens: 1_000,
    });
    expect(fitted.compacted).toBe(true);
    expect(fitted.afterTokens).toBeLessThanOrEqual(
      fitted.effectiveWindowTokens,
    );
    expect(fitted.messages[0]?.role).toBe("system");
    expect(String(fitted.messages[0]?.content)).toContain(
      "Always follow the agent instructions.",
    );
  });

  test("6) Normalizer preserves repeated lines inside fenced code blocks (``` and ~~~) and skips assistant replies without tool calls", () => {
    const fencedBackticks = [
      "Here is the fix:",
      "",
      "```ts",
      "const a = 1;",
      "const a = 1;",
      "```",
      "",
      "Done.",
      "",
      "Done.",
    ].join("\n");
    const normalized = normalizeMultilineAssistantText(fencedBackticks);
    expect(
      normalized.split("\n").filter((line) => line === "const a = 1;").length,
    ).toBe(2);
    expect(normalized).toContain("Done.");
    expect(normalized.match(/Done\./g)?.length).toBe(1);

    const fencedTildes = ["~~~py", "x = 1", "x = 1", "~~~"].join("\n");
    expect(normalizeMultilineAssistantText(fencedTildes)).toBe(fencedTildes);

    // Assistant reply with NO tool calls in the middle is left untouched by pruneOldToolOutputs.
    const plainRepeated = "Keep this exact line.\n\nKeep this exact line.";
    const plainConvo: Message[] = [
      { id: "u1", role: "user", content: "Repeat it" },
      { id: "a1", role: "assistant", content: plainRepeated },
    ];
    const pruned = pruneOldToolOutputs(plainConvo);
    expect(pruned.messages[1]?.content).toBe(plainRepeated);
  });

  test("7) recalibrateContextEstimate with NaN localEstimate returns safe factor 1 (never NaN)", async () => {
    const { recalibrateContextEstimate } = await import(
      "../../shared/compaction-guards"
    );
    const result = recalibrateContextEstimate({
      localEstimate: Number.NaN,
      providerPromptTokens: 1_000,
    });
    expect(Number.isNaN(result.factor)).toBe(false);
    expect(result.factor).toBe(1);
    expect(result.diverged).toBe(false);
    expect(result.calibratedTokens).toBe(1_000);
  });

  test("8) compactNow wired with runResilientCompaction: 500, 500, ok -> 1 compaction; 500 always -> history intact + deferred notice", async () => {
    const { COMPACTION_DEFERRED_NOTICE, createConversationContextService } =
      await import("../src/conversation/context-state");
    const messages = makeConversation(10);

    // Case A: 500, 500, then ok -> commits exactly 1 compaction on the 3rd attempt (after backoff).
    let attempt = 0;
    const svcA = createConversationContextService();
    const flakyRoutes = [
      {
        name: "primary",
        summarize: async () => {
          attempt += 1;
          if (attempt <= 2) {
            throw new Error("HTTP 500 Upstream Error");
          }
          return "## Goal\nAudit batches.\n## Progress & Decisions\nCompleted 1-8.";
        },
      },
    ];

    const r1 = await svcA.compactNow({
      threadId: "t-flaky",
      agentId: "bot-1",
      messages,
      summarizeRoutes: flakyRoutes,
      nowMs: 1_000_000,
    });
    expect(r1.deferred).toBe(true);
    expect(r1.messages).toHaveLength(messages.length);
    expect(r1.notice).toBe(COMPACTION_DEFERRED_NOTICE);

    const r2 = await svcA.compactNow({
      threadId: "t-flaky",
      agentId: "bot-1",
      messages,
      summarizeRoutes: flakyRoutes,
      nowMs: (r1.retryState?.nextRetryAtMs ?? 1_000_000) + 1,
    });
    expect(r2.deferred).toBe(true);
    expect(r2.messages).toHaveLength(messages.length);

    const r3 = await svcA.compactNow({
      threadId: "t-flaky",
      agentId: "bot-1",
      messages,
      summarizeRoutes: flakyRoutes,
      nowMs: (r2.retryState?.nextRetryAtMs ?? 1_000_000) + 1,
    });
    expect(r3.deferred).toBe(false);
    expect(r3.omitted).toBeGreaterThan(0);
    expect(r3.routeUsed).toBe("primary");
    expect(svcA.events().filter((e) => e.phase === "compacted")).toHaveLength(
      1,
    );

    // Case B: 500 always -> history stays intact and notice says "Compactação adiada...".
    const svcB = createConversationContextService();
    const alwaysFail = [
      {
        name: "primary",
        summarize: async () => {
          throw new Error("HTTP 500 Always Down");
        },
      },
    ];
    const failRes = await svcB.compactNow({
      threadId: "t-down",
      agentId: "bot-1",
      messages,
      summarizeRoutes: alwaysFail,
      nowMs: 5_000_000,
    });
    expect(failRes.deferred).toBe(true);
    expect(failRes.omitted).toBe(0);
    expect(failRes.messages).toEqual(messages);
    expect(failRes.notice).toStartWith("Compactação adiada");
    expect(svcB.events().filter((e) => e.phase === "compacted")).toHaveLength(
      0,
    );
  });
});
