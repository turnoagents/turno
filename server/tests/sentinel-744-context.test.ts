/**
 * Sentinel — #760 hysteresis, STATE.md lifecycle and event order.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "@ag-ui/core";
import {
  CONVERSATION_STATE_MESSAGE_ID,
  OMITTED_HISTORY_MESSAGE_ID,
} from "../src/conversation/context-fit";
import { createConversationContextService } from "../src/conversation/context-state";

function longMessages(count: number, chars = 800): Message[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `m-${i}`,
    role: i % 2 === 0 ? "user" : "assistant",
    content: `${i} `.padEnd(chars, "lorem ipsum"),
  })) as Message[];
}

describe("#760 — the automatic cut must not loop at a small window", () => {
  test("a 5k conversation limit compacts and rewrites STATE.md on every turn", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "sentinel-760-hyst-"));
    const service = createConversationContextService({
      workspaceRoot: workspace,
    });
    await service.setCustomLimit({
      threadId: "t-small",
      agentId: "bot",
      customLimitTokens: 16_384,
    });

    const first = service.fitHistoryInTurn({
      threadId: "t-small",
      agentId: "bot",
      messages: longMessages(24, 1800),
      provider: "anthropic",
      model: "claude-sonnet-4",
      reservedTokens: 4_000,
    });
    expect(
      service.events().filter((e) => e.phase === "saving_state"),
    ).toHaveLength(1);
    const afterFirst = service.events().length;

    // One new short message, exactly what the next turn carries.
    const next = [
      ...first.filter(
        (m) => m.role !== "system" || m.id === CONVERSATION_STATE_MESSAGE_ID,
      ),
      { id: "m-new", role: "user", content: "next" } as Message,
    ];
    service.fitHistoryInTurn({
      threadId: "t-small",
      agentId: "bot",
      messages: next,
      provider: "anthropic",
      model: "claude-sonnet-4",
      reservedTokens: 4_000,
    });
    // Hysteresis: no second compaction while the cut still fits.
    expect(service.events().length).toBe(afterFirst);
  });

  test("a 4k window compacts even a one-line conversation", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "sentinel-760-small-"));
    const service = createConversationContextService({
      workspaceRoot: workspace,
    });
    await expect(
      service.setCustomLimit({
        threadId: "t-4k",
        agentId: "bot",
        customLimitTokens: 4_096,
      }),
    ).rejects.toThrow(/16\.384/);
    await service.setCustomLimit({
      threadId: "t-4k",
      agentId: "bot",
      customLimitTokens: 16_384,
    });
    service.fitHistoryInTurn({
      threadId: "t-4k",
      agentId: "bot",
      messages: [{ id: "m1", role: "user", content: "hello" } as Message],
      provider: "anthropic",
      model: "claude-sonnet-4",
      reservedTokens: 4_000,
    });
    expect(
      service.events().filter((e) => e.phase === "saving_state"),
    ).toHaveLength(0);
  });
});

describe("#760 — STATE.md content and order", () => {
  test("automatic compaction overwrites the previous STATE.md instead of updating it", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "sentinel-760-state-"));
    const service = createConversationContextService({
      workspaceRoot: workspace,
    });
    await service.saveState({
      threadId: "t-state",
      botId: "bot",
      sections: {
        objetivo: "DECISÃO ANTIGA QUE IMPORTA",
        decisoes: ["- não usar Redis"],
        falta: ["- revisar"],
        arquivosEmUso: ["server/src/index.ts"],
      },
    });
    await service.setCustomLimit({
      threadId: "t-state",
      agentId: "bot",
      customLimitTokens: 16_384,
    });
    service.fitHistoryInTurn({
      threadId: "t-state",
      agentId: "bot",
      messages: longMessages(30, 1800),
      provider: "anthropic",
      model: "claude-sonnet-4",
      reservedTokens: 4_000,
    });
    const state = service.readState("t-state", "bot");
    expect(state?.markdown).toContain("DECISÃO ANTIGA QUE IMPORTA");
  });

  test("STATE.md goes right after openbot:history-omitted, and events keep their order", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "sentinel-760-order-"));
    const delivered: Array<{ phase: string; memberIds: string[] }> = [];
    const hub = {
      deliver(event: { compaction?: { phase: string }; memberIds: string[] }) {
        if (event.compaction)
          delivered.push({
            phase: event.compaction.phase,
            memberIds: event.memberIds,
          });
      },
    } as never;
    const service = createConversationContextService({
      workspaceRoot: workspace,
      channelEvents: hub,
      resolveChannelForThread: () => ({
        channelId: "ch",
        memberIds: ["u1", "u2"],
      }),
    });
    await service.setCustomLimit({
      threadId: "t-order",
      agentId: "bot",
      customLimitTokens: 16_384,
    });
    const fitted = service.fitHistoryInTurn({
      threadId: "t-order",
      agentId: "bot",
      messages: longMessages(30, 1800),
      provider: "anthropic",
      model: "claude-sonnet-4",
      reservedTokens: 4_000,
    });
    await new Promise((r) => setTimeout(r, 20));
    const marker = fitted.findIndex((m) => m.id === OMITTED_HISTORY_MESSAGE_ID);
    const state = fitted.findIndex(
      (m) => m.id === CONVERSATION_STATE_MESSAGE_ID,
    );
    expect(marker).toBeGreaterThanOrEqual(0);
    expect(state).toBe(marker + 1);
    expect(delivered.map((d) => d.phase)).toEqual([
      "saving_state",
      "compacting",
      "compacted",
    ]);
    expect(delivered[0]?.memberIds).toEqual(["u1", "u2"]);
  });

  test("a failed manual save aborts before compacting; a failed automatic save does not", async () => {
    const failing = {
      async execute({ text }: { text: string }) {
        if (text.includes("INSERT INTO conversation_context_settings"))
          throw new Error("db down");
        return [];
      },
    };
    const service = createConversationContextService({
      database: failing,
      workspaceRoot: mkdtempSync(join(tmpdir(), "sentinel-760-fail-")),
    });
    await expect(
      service.saveState({
        threadId: "t-fail",
        botId: "bot",
        sections: { objetivo: "x", decisoes: [], falta: [], arquivosEmUso: [] },
      }),
    ).rejects.toThrow();
    expect(service.events().some((e) => e.phase === "compacting")).toBe(false);

    service.fitHistoryInTurn({
      threadId: "t-fail-auto",
      agentId: "bot",
      messages: longMessages(30, 1800),
      provider: "anthropic",
      model: "claude-sonnet-4",
      reservedTokens: 4_000,
      contextWindow: 16_384,
    });
    expect(service.events().some((e) => e.phase === "compacted")).toBe(true);
  });
});
