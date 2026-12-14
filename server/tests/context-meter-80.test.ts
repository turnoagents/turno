import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  estimateMessagesTokens,
  fitHistoryForModel,
  resolveContextBudget,
} from "../src/conversation/context-fit";
import { createConversationContextService } from "../src/conversation/context-state";
import { createConversationLogicRoutes } from "../src/conversation/routes";

function makeMessage(
  id: string,
  role: "user" | "assistant",
  content: string,
): Message {
  return { id, role, content } as Message;
}

describe("context meter & compaction (#80)", () => {
  test("GET /api/conversations/:threadId/context-usage returns the exact model window from CONTEXT_DEFAULTS, null for unmeasured parts, and parts summing to totalTokens", async () => {
    const context = createConversationContextService();
    const messages: Message[] = [
      makeMessage("u1", "user", "Summarize our roadmap for Q4."),
      makeMessage(
        "a1",
        "assistant",
        "Here are the three milestones we agreed on.",
      ),
    ];

    const routes = createConversationLogicRoutes({
      context,
      resolveConversationMessages: async () => ({
        botId: "bot-1",
        messages,
      }),
    });

    const deepseekWindow = resolveContextBudget(
      "opencode-go",
      "deepseek-v3.2",
    ).contextWindow;
    expect(deepseekWindow).toBe(128_000);
    const response = await routes.fetch(
      new Request(
        "http://localhost/api/conversations/thread-ds/context-usage?botId=bot-1&provider=opencode-go&model=deepseek-v3.2",
      ),
      { id: "owner-1", role: "owner" },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      windowTokens: number;
      modelWindowTokens: number;
      totalTokens: number;
      usageByType: {
        instructions: number | null;
        tools: number | null;
        memory: number | null;
        messages: number;
        files: number | null;
      };
    };

    expect(body.windowTokens).toBe(deepseekWindow);
    expect(body.modelWindowTokens).toBe(deepseekWindow);
    expect(body.usageByType.instructions).toBeNull();
    expect(body.usageByType.tools).toBeNull();
    expect(body.usageByType.memory).toBeNull();
    expect(body.usageByType.files).toBeNull();
    expect(body.usageByType.messages).toBeGreaterThan(0);

    const sum =
      (body.usageByType.instructions ?? 0) +
      (body.usageByType.tools ?? 0) +
      (body.usageByType.memory ?? 0) +
      body.usageByType.messages +
      (body.usageByType.files ?? 0);
    expect(sum).toBe(body.totalTokens);

    // After a real turn records instructions + tools, the endpoint reflects measured parts
    // and still keeps unmeasured categories (memory, files) as null.
    context.recordTurnContextUsage({
      threadId: "thread-ds",
      agentId: "bot-1",
      provider: "opencode-go",
      model: "deepseek-v3.2",
      instructionsText: "You are a helpful engineering assistant.",
      toolsText: JSON.stringify([
        { name: "search_docs", description: "Search internal docs" },
      ]),
      messages,
    });

    const measuredResponse = await routes.fetch(
      new Request(
        "http://localhost/api/conversations/thread-ds/context-usage?botId=bot-1&provider=opencode-go&model=deepseek-v3.2",
      ),
      { id: "owner-1", role: "owner" },
    );
    expect(measuredResponse.status).toBe(200);
    const measured = (await measuredResponse.json()) as typeof body;
    expect(measured.windowTokens).toBe(deepseekWindow);
    expect(measured.usageByType.instructions).toBeGreaterThan(0);
    expect(measured.usageByType.tools).toBeGreaterThan(0);
    expect(measured.usageByType.memory).toBeNull();
    expect(measured.usageByType.files).toBeNull();
    expect(measured.usageByType.messages).toBeGreaterThan(0);

    const measuredSum =
      (measured.usageByType.instructions ?? 0) +
      (measured.usageByType.tools ?? 0) +
      (measured.usageByType.memory ?? 0) +
      measured.usageByType.messages +
      (measured.usageByType.files ?? 0);
    expect(measuredSum).toBe(measured.totalTokens);
  });

  test("conversation above the DeepSeek via OpenCode Go limit compacts on the next turn and updates context-usage", () => {
    const context = createConversationContextService();
    const budget = resolveContextBudget("opencode-go", "deepseek-v3.2");
    expect(budget.contextWindow).toBe(128_000);

    // Build a conversation well over the 128k DeepSeek window (~160k tokens).
    const chunk = "lorem ipsum dolor sit amet ".repeat(1_200);
    const messages: Message[] = [];
    for (let i = 0; i < 24; i += 1) {
      messages.push(
        makeMessage(`u-${i}`, "user", `Turn ${i}: ${chunk}`),
        makeMessage(`a-${i}`, "assistant", `Reply ${i}: ${chunk}`),
      );
    }

    const beforeTokens = estimateMessagesTokens(messages);
    expect(beforeTokens).toBeGreaterThan(budget.contextWindow);

    // Next turn on DeepSeek via OpenCode Go compacts below the window.
    const fitted = context.fitHistoryInTurn({
      threadId: "thread-over",
      agentId: "bot-ds",
      messages,
      provider: "opencode-go",
      model: "deepseek-v3.2",
      reservedTokens: 4_000,
    });
    expect(fitted.length).toBeLessThan(messages.length);
    expect(estimateMessagesTokens(fitted)).toBeLessThan(budget.contextWindow);

    // Direct fitHistoryForModel fallback also compacts for opencode-go / deepseek-v3.2.
    const directFit = fitHistoryForModel({
      messages,
      provider: "opencode-go",
      model: "deepseek-v3.2",
      reservedTokens: 4_000,
    });
    expect(directFit.compacted).toBe(true);
    expect(estimateMessagesTokens(directFit.messages)).toBeLessThan(
      budget.contextWindow,
    );

    // context-usage reflects the active compaction anchor instead of raw uncompacted history.
    const usage = context.getContextUsage({
      threadId: "thread-over",
      agentId: "bot-ds",
      provider: "opencode-go",
      model: "deepseek-v3.2",
      messages,
    });
    expect(usage.windowTokens).toBe(budget.contextWindow);
    expect(usage.totalTokens).toBeLessThan(budget.contextWindow);
  });
});
