import { describe, expect, test } from "bun:test";
import { AbstractAgent } from "@ag-ui/client";
import { EventType, type Message, type RunAgentInput } from "@ag-ui/core";
import { ROLE_SCOPE_GUIDANCE } from "@openbot/shared/bot-prompt";
import { lastValueFrom, of, toArray } from "rxjs";
import {
  DEFAULT_CONVERSATION_LIMIT_TOKENS,
  defaultConversationWindow,
} from "../../shared/conversation-logic";
import type { RegisteredBuiltInAgent } from "../src/agents/registry";
import { fitHistoryForModel } from "../src/conversation/context-fit";
import {
  computeConversationContextUsage,
  createConversationContextService,
  PROVIDER_MANAGED_ENGINES,
  parseContextChatCommand,
} from "../src/conversation/context-state";
import { createConversationLogicRoutes } from "../src/conversation/routes";
import { builtInAgentConfiguration } from "../src/copilot";
import { PersonalMemoryMiddleware } from "../src/memory/tools";
import type { RuntimeModel } from "../src/models";
import { UNTRUSTED_GUIDANCE } from "../src/untrusted-content";

class CaptureAgent extends AbstractAgent {
  requests: RunAgentInput[] = [];
  run(input: RunAgentInput) {
    this.requests.push(input);
    return of({
      type: EventType.MESSAGES_SNAPSHOT,
      messages: input.messages,
    });
  }
}

const sampleAgent: RegisteredBuiltInAgent = {
  id: "bot-817",
  name: "Analyst",
  title: "Operations Analyst",
  type: "built_in",
  framework: "OpenBot",
  systemPrompt: "You help the team review daily operations.",
};

const sampleModel: RuntimeModel = {
  provider: "anthropic",
  defaultModel: "claude-opus-4-6",
  label: "Claude Opus 4.6",
};

describe("#817 — 200k default compaction window and stable prompt cache", () => {
  test("without custom limit: 1M model defaults to 200k and 128k model stays at 128k", () => {
    expect(DEFAULT_CONVERSATION_LIMIT_TOKENS).toBe(200_000);
    expect(defaultConversationWindow(1_000_000)).toBe(200_000);
    expect(defaultConversationWindow(128_000)).toBe(128_000);

    const usage1M = computeConversationContextUsage({
      threadId: "t-1m",
      provider: "google",
      model: "gemini-2.5-pro",
      modelDefaultWindowTokens: 1_000_000,
      messages: [{ id: "u1", role: "user", content: "Hello" }],
    });
    expect(usage1M.windowTokens).toBe(200_000);
    expect(usage1M.modelDefaultWindowTokens).toBe(1_000_000);
    expect(usage1M.customLimitTokens).toBeNull();

    const usage128k = computeConversationContextUsage({
      threadId: "t-128k",
      provider: "openai",
      model: "gpt-4o",
      modelDefaultWindowTokens: 128_000,
      messages: [{ id: "u1", role: "user", content: "Hello" }],
    });
    expect(usage128k.windowTokens).toBe(128_000);
    expect(usage128k.modelDefaultWindowTokens).toBe(128_000);

    // fitHistoryForModel compacts a ~190k-token thread under the 200k default on a 1M model
    const chunk = "Detailed operational log entry for quarterly audit. ".repeat(
      260,
    );
    const longMessages: Message[] = Array.from({ length: 80 }, (_, idx) => ({
      id: `m-${idx + 1}`,
      role: idx % 2 === 0 ? "user" : "assistant",
      content: chunk,
    }));
    const fittedDefault = fitHistoryForModel(longMessages, {
      contextWindow: 1_000_000,
      maxOutputTokens: 64_000,
    });
    expect(fittedDefault.compacted).toBe(true);
    expect(fittedDefault.omittedMessages).toBeGreaterThan(0);

    // Explicitly opting into the full 1M window avoids compaction for the same thread
    const fittedFull = fitHistoryForModel(longMessages, {
      contextWindow: 1_000_000,
      conversationLimitTokens: 1_000_000,
      maxOutputTokens: 64_000,
    });
    expect(fittedFull.compacted).toBe(false);
    expect(fittedFull.omittedMessages).toBe(0);
  });

  test("previously chosen custom limit persists and full-window request restores 1M", async () => {
    const contextService = createConversationContextService();
    const router = createConversationLogicRoutes({
      context: contextService,
      resolveConversationMessages: async () => ({
        agentId: "bot-817",
        provider: "google",
        model: "gemini-2.5-pro",
        messages: [{ id: "u1", role: "user", content: "Status?" }],
      }),
    });

    // Set a custom 350k limit
    const setCustom = await router.fetch(
      new Request("http://localhost/api/conversations/t-custom/context-limit", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-openbot-user-id": "user-1",
        },
        body: JSON.stringify({
          customLimitTokens: 350_000,
          modelDefaultWindowTokens: 1_048_576,
        }),
      }),
    );
    expect(setCustom.status).toBe(200);
    expect(await setCustom.json()).toMatchObject({
      windowTokens: 350_000,
      customLimitTokens: 350_000,
      modelDefaultWindowTokens: 1_048_576,
    });

    // Verify usage keeps the previously chosen custom limit
    const getUsage = await router.fetch(
      new Request("http://localhost/api/conversations/t-custom/context-usage", {
        headers: { "x-openbot-user-id": "user-1" },
      }),
    );
    expect(getUsage.status).toBe(200);
    expect(await getUsage.json()).toMatchObject({
      windowTokens: 350_000,
      customLimitTokens: 350_000,
      modelDefaultWindowTokens: 1_048_576,
    });

    // Request full model window via `/context full`
    expect(parseContextChatCommand("/context full")).toEqual({ kind: "full" });
    const fullCmd = await router.fetch(
      new Request("http://localhost/api/conversations/t-custom/context-limit", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-openbot-user-id": "user-1",
        },
        body: JSON.stringify({ command: "/context full" }),
      }),
    );
    expect(fullCmd.status).toBe(200);
    expect(await fullCmd.json()).toMatchObject({
      windowTokens: 1_048_576,
      customLimitTokens: 1_048_576,
      modelDefaultWindowTokens: 1_048_576,
    });

    // Reset returns to the 200k default, then `fullWindow: true` restores 1M again
    const resetRes = await router.fetch(
      new Request("http://localhost/api/conversations/t-custom/context-limit", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-openbot-user-id": "user-1",
        },
        body: JSON.stringify({ command: "/context reset" }),
      }),
    );
    expect(resetRes.status).toBe(200);
    expect(await resetRes.json()).toMatchObject({
      windowTokens: 200_000,
      customLimitTokens: null,
      modelDefaultWindowTokens: 1_048_576,
    });

    const fullFlagRes = await router.fetch(
      new Request("http://localhost/api/conversations/t-custom/context-limit", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-openbot-user-id": "user-1",
        },
        body: JSON.stringify({ fullWindow: true }),
      }),
    );
    expect(fullFlagRes.status).toBe(200);
    expect(await fullFlagRes.json()).toMatchObject({
      windowTokens: 1_048_576,
      customLimitTokens: 1_048_576,
      modelDefaultWindowTokens: 1_048_576,
    });
  });

  test("PROVIDER_MANAGED_ENGINES remain unchanged and read-only at full model window", () => {
    for (const engine of PROVIDER_MANAGED_ENGINES) {
      expect(defaultConversationWindow(1_000_000, true)).toBe(1_000_000);
      const usage = computeConversationContextUsage({
        threadId: `t-${engine}`,
        engine,
        provider: "anthropic",
        model: "claude-opus-4-6",
        modelDefaultWindowTokens: 400_000,
        messages: [{ id: "u1", role: "user", content: "Run check" }],
      });
      expect(usage.readOnlyWindow).toBe(true);
      expect(usage.windowTokens).toBe(400_000);
      expect(usage.modelDefaultWindowTokens).toBe(400_000);
    }
  });

  test("system prompt prefix is byte-for-byte identical across consecutive turns with new memory, skill, app, and date while keeping security rules in system prompt", async () => {
    const turn1Config = builtInAgentConfiguration(
      sampleAgent,
      sampleModel,
      "sk-test",
      [],
      undefined,
      ["linear"],
      "Always write concise summaries.",
      undefined,
      {
        catalog: "- skill-a: initial skill",
        tools: [],
        execute: async () => ({}),
      },
      new Set(),
      new Date("2026-12-12T10:00:00Z"),
      "America/Sao_Paulo",
      "Picked skill A",
      undefined,
      { mode: "attended", volatileInTurn: true },
      undefined,
      "- triage: triage bugs",
      "Consider skill: triage",
    );

    const turn2Config = builtInAgentConfiguration(
      sampleAgent,
      sampleModel,
      "sk-test",
      [],
      undefined,
      ["linear", "github", "notion"],
      "Always write concise summaries.",
      undefined,
      {
        catalog: "- skill-a: initial skill\n- skill-b: newly learned skill",
        tools: [],
        execute: async () => ({}),
      },
      new Set(),
      new Date("2026-12-13T16:30:00Z"),
      "America/Sao_Paulo",
      "Picked skill B",
      undefined,
      { mode: "attended", volatileInTurn: true },
      undefined,
      "- triage: triage bugs\n- deploy: deploy checklist",
      "Consider skill: deploy",
    );

    if ("type" in turn1Config || "type" in turn2Config) {
      throw new Error("Expected built-in model configuration");
    }

    // 1. Byte-for-byte identical system prompt across turns despite changed apps, skills, date
    expect(turn1Config.prompt).toBe(turn2Config.prompt);
    expect(Buffer.from(turn1Config.prompt, "utf8")).toEqual(
      Buffer.from(turn2Config.prompt, "utf8"),
    );

    // 2. Security and permission rules MUST stay in the system prompt
    expect(turn1Config.prompt).toContain(ROLE_SCOPE_GUIDANCE);
    expect(turn1Config.prompt).toContain(UNTRUSTED_GUIDANCE);
    expect(turn1Config.prompt).toContain("<identity>");
    expect(turn1Config.prompt).toContain("<role>");

    // 3. Volatile sections are NOT in the system prompt
    expect(turn1Config.prompt).not.toContain("<apps>");
    expect(turn1Config.prompt).not.toContain("<skills_index>");
    expect(turn1Config.prompt).not.toContain("<learned_skills>");
    expect(turn1Config.prompt).not.toContain("<picked_skill>");
    expect(turn1Config.prompt).not.toContain("<skill_hints>");
    expect(turn1Config.prompt).not.toContain("2026");

    // 4. Personal memory arrives on the turn's user message (not system[0]) and restores cleanly
    let savedMemory = "Prefers bullet points.";
    const middleware = new PersonalMemoryMiddleware(
      "bot-817",
      async () => savedMemory,
    );
    const agent = new CaptureAgent({ agentId: "bot-817" });

    const baseMessages: Message[] = [
      { id: "u-1", role: "user", content: "Summarize today's tickets." },
    ];
    const events1 = await lastValueFrom(
      middleware
        .run(
          {
            threadId: "t-cache",
            runId: "r-1",
            messages: baseMessages,
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
          },
          agent,
        )
        .pipe(toArray()),
    );

    // Add a new memory between Turn 1 and Turn 2
    savedMemory =
      "Prefers bullet points.\nNew fact: escalate P0s to #incidents.";
    const turn2InputMessages: Message[] = [
      { id: "u-1", role: "user", content: "Summarize today's tickets." },
      { id: "a-1", role: "assistant", content: "Here is the summary." },
      { id: "u-2", role: "user", content: "Now check deployments." },
    ];
    await lastValueFrom(
      middleware
        .run(
          {
            threadId: "t-cache",
            runId: "r-2",
            messages: turn2InputMessages,
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
          },
          agent,
        )
        .pipe(toArray()),
    );

    // Personal memory never prepends a system message at index 0
    expect(agent.requests[0]?.messages[0]?.role).toBe("user");
    expect(agent.requests[1]?.messages[0]?.role).toBe("user");
    // Turn 1's earlier history message in Turn 2 stays untouched; new memory lands on Turn 2's user message
    expect(agent.requests[1]?.messages[0]?.content).toBe(
      "Summarize today's tickets.",
    );
    expect(agent.requests[1]?.messages[2]?.content).toContain(
      "escalate P0s to #incidents",
    );

    // Snapshot restores the user's original message without the injected memory header
    const snap1 = events1.find((e) => e.type === EventType.MESSAGES_SNAPSHOT);
    expect(snap1 && "messages" in snap1 ? snap1.messages[0]?.content : "").toBe(
      "Summarize today's tickets.",
    );

    // Slash commands remain at the start of the user message
    await lastValueFrom(
      middleware
        .run(
          {
            threadId: "t-cache",
            runId: "r-3",
            messages: [{ id: "u-cmd", role: "user", content: "/deploy prod" }],
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
          },
          agent,
        )
        .pipe(toArray()),
    );
    expect(
      String(agent.requests[2]?.messages[0]?.content).startsWith(
        "/deploy prod",
      ),
    ).toBe(true);
  });
});
