import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { fitHistoryForModel } from "../src/conversation/context-fit";
import { pruneOldToolOutputs } from "../src/conversation/hermes-compaction";

function toolTurn(index: number, payloadChars: number): Message[] {
  const callId = `call-${index}`;
  const assistant = {
    id: `asst-call-${index}`,
    role: "assistant",
    content: `Checking file ${index}.`,
    toolCalls: [
      {
        id: callId,
        type: "function",
        function: {
          name: "read_file",
          arguments: JSON.stringify({ file_path: `src/file-${index}.ts` }),
        },
      },
    ],
  } as unknown as Message;
  const tool = {
    id: `tool-res-${index}`,
    role: "tool",
    toolCallId: callId,
    content: `exitCode=0\n${`line ${index}: data payload segment `.repeat(Math.ceil(payloadChars / 30)).slice(0, payloadChars)}`,
  } as unknown as Message;
  return [assistant, tool];
}

describe("#799 cache-stable anchored tool output pruning", () => {
  test("below high watermark: 3 consecutive turns with 10 large tool outputs keep prefix byte-for-byte identical", () => {
    const system: Message = {
      id: "sys-1",
      role: "system",
      content: "You are a helpful coding assistant.",
    };

    // Turn 1: 4 large tool outputs (~1,200 chars each, well below 200k high watermark).
    const historyTurn1: Message[] = [
      system,
      { id: "u-1", role: "user", content: "Inspect the first four files." },
      ...toolTurn(1, 1_200),
      ...toolTurn(2, 1_200),
      ...toolTurn(3, 1_200),
      ...toolTurn(4, 1_200),
      { id: "a-1", role: "assistant", content: "Inspected files 1 through 4." },
    ];
    const fit1 = fitHistoryForModel({
      messages: historyTurn1,
      contextWindow: 200_000,
      maxOutputTokens: 16_384,
      reservedTokens: 4_000,
      previousPruneBoundaryId: null,
    });
    expect(fit1.compacted).toBe(false);
    expect(fit1.prunedToolOutputs).toBe(0);
    expect(fit1.pruneBoundaryId).toBeNull();
    expect(JSON.stringify(fit1.messages)).toBe(JSON.stringify(historyTurn1));

    // Turn 2: append 3 more large tool outputs (7 total) — still well below high watermark.
    const turn2Delta: Message[] = [
      { id: "u-2", role: "user", content: "Now check files 5 to 7." },
      ...toolTurn(5, 1_200),
      ...toolTurn(6, 1_200),
      ...toolTurn(7, 1_200),
      { id: "a-2", role: "assistant", content: "Inspected files 5 through 7." },
    ];
    const historyTurn2: Message[] = [...historyTurn1, ...turn2Delta];
    const fit2 = fitHistoryForModel({
      messages: historyTurn2,
      contextWindow: 200_000,
      maxOutputTokens: 16_384,
      reservedTokens: 4_000,
      previousPruneBoundaryId: fit1.pruneBoundaryId,
    });
    expect(fit2.compacted).toBe(false);
    expect(fit2.prunedToolOutputs).toBe(0);
    expect(fit2.pruneBoundaryId).toBeNull();
    expect(JSON.stringify(fit2.messages.slice(0, fit1.messages.length))).toBe(
      JSON.stringify(fit1.messages),
    );
    expect(JSON.stringify(fit2.messages)).toBe(
      JSON.stringify([...fit1.messages, ...turn2Delta]),
    );

    // Turn 3: append 3 more large tool outputs (10 total) — still below high watermark.
    const turn3Delta: Message[] = [
      { id: "u-3", role: "user", content: "Now check files 8 to 10." },
      ...toolTurn(8, 1_200),
      ...toolTurn(9, 1_200),
      ...toolTurn(10, 1_200),
      {
        id: "a-3",
        role: "assistant",
        content: "Inspected files 8 through 10.",
      },
    ];
    const historyTurn3: Message[] = [...historyTurn2, ...turn3Delta];
    const fit3 = fitHistoryForModel({
      messages: historyTurn3,
      contextWindow: 200_000,
      maxOutputTokens: 16_384,
      reservedTokens: 4_000,
      previousPruneBoundaryId: fit2.pruneBoundaryId,
    });
    expect(fit3.compacted).toBe(false);
    expect(fit3.prunedToolOutputs).toBe(0);
    expect(fit3.pruneBoundaryId).toBeNull();
    expect(JSON.stringify(fit3.messages.slice(0, fit2.messages.length))).toBe(
      JSON.stringify(fit2.messages),
    );
    expect(JSON.stringify(fit3.messages)).toBe(
      JSON.stringify([...fit2.messages, ...turn3Delta]),
    );
  });

  test("above high watermark: prunes old tool outputs and keeps prune boundary anchored until the next cut", () => {
    const system: Message = {
      id: "sys-1",
      role: "system",
      content: "System rules.",
    };
    // Context window 12,000, maxOutput 2,000 -> usable 10,000 -> highWatermark 7,000.
    // 10 large tool outputs of ~4,000 chars each measure ~9,700 tokens and cross 7,000 on the
    // first cut, then pruning tool-res-1..6 drops the measured history well below 7,000 so the
    // next turn stays anchored at tool-res-6.
    const history: Message[] = [
      system,
      { id: "u-1", role: "user", content: "Run diagnostics." },
    ];
    for (let i = 1; i <= 10; i += 1) {
      history.push(...toolTurn(i, 4_000));
    }
    const originalSnapshot = JSON.stringify(history);

    // First crossing: prunes tool-res-1..tool-res-6 (keeping last 4: 7..10).
    // After pruning 6 outputs, history fits comfortably below 12,600!
    const cut1 = fitHistoryForModel({
      messages: history,
      contextWindow: 12_000,
      maxOutputTokens: 2_000,
      reservedTokens: 200,
      previousPruneBoundaryId: null,
    });
    expect(cut1.pruneBoundaryId).toBe("tool-res-6");
    expect(cut1.prunedToolOutputs).toBe(6);
    expect(cut1.compacted).toBe(false);

    // Stored history must remain completely untouched.
    expect(JSON.stringify(history)).toBe(originalSnapshot);

    // Next turn adds 2 more large tool outputs (tool-res-11, tool-res-12) while remaining below highWatermark.
    // The prune boundary MUST stay anchored at tool-res-6 (NOT move to tool-res-8!).
    const delta1: Message[] = [
      { id: "u-2", role: "user", content: "Check two more." },
      ...toolTurn(11, 1_500),
      ...toolTurn(12, 1_500),
    ];
    const historyNext = [...history, ...delta1];
    const turnAfterCut = fitHistoryForModel({
      messages: historyNext,
      contextWindow: 12_000,
      maxOutputTokens: 2_000,
      reservedTokens: 200,
      previousPruneBoundaryId: cut1.pruneBoundaryId,
    });
    expect(turnAfterCut.pruneBoundaryId).toBe("tool-res-6");
    expect(turnAfterCut.prunedToolOutputs).toBe(6);
    expect(
      JSON.stringify(turnAfterCut.messages.slice(0, cut1.messages.length)),
    ).toBe(JSON.stringify(cut1.messages));
    // tool-res-7 and tool-res-8 must still be unpruned (anchor did not slide).
    const tool7 = turnAfterCut.messages.find((m) => m.id === "tool-res-7");
    expect(String(tool7?.content)).not.toContain("[tool output pruned:");

    // Now push past high watermark a second time: boundary advances past tool-res-6.
    const delta2: Message[] = [
      ...toolTurn(13, 4_000),
      ...toolTurn(14, 4_000),
      ...toolTurn(15, 4_000),
      ...toolTurn(16, 4_000),
    ];
    const historySecondCross = [...historyNext, ...delta2];
    const cut2 = fitHistoryForModel({
      messages: historySecondCross,
      contextWindow: 12_000,
      maxOutputTokens: 2_000,
      reservedTokens: 200,
      previousPruneBoundaryId: turnAfterCut.pruneBoundaryId,
    });
    expect(cut2.pruneBoundaryId).toBe("tool-res-12");
    expect(cut2.prunedToolOutputs).toBe(12);
    expect(JSON.stringify(history)).toBe(originalSnapshot);
  });

  test("pruneOldToolOutputs with pruneUpToId=null skips pruning and returns input by identity", () => {
    const messages = [
      ...toolTurn(1, 2_000),
      ...toolTurn(2, 2_000),
      ...toolTurn(3, 2_000),
      ...toolTurn(4, 2_000),
      ...toolTurn(5, 2_000),
    ];
    const result = pruneOldToolOutputs(messages, { pruneUpToId: null });
    expect(result.messages).toBe(messages);
    expect(result.prunedCount).toBe(0);
    expect(result.pruneBoundaryId).toBeNull();
  });
});
