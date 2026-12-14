import { describe, expect, test } from "bun:test";
import {
  ANTHROPIC_AUTOMATIC_CACHE_CONTROL,
  runProviderOptions,
} from "../src/agents/provider-options";
import { googleRequest, googleResponse } from "../src/google-oauth-transport";

describe("139 server Thinking provider options (#836)", () => {
  test("OpenAI Codex on Responses API keeps store: false, reasoningSummary: auto, and encrypted_content include", () => {
    const options = runProviderOptions({
      provider: "openai",
      defaultModel: "gpt-5.3-codex",
      effort: "high",
      route: { api: "responses", poolProvider: "openai-codex" },
    });

    expect(options).toEqual({
      openai: {
        reasoningEffort: "high",
        store: false,
        reasoningSummary: "auto",
        include: ["reasoning.encrypted_content"],
      },
    });
  });

  test("OpenAI API key on Responses API adds reasoningSummary: auto only when effort is active and model supports reasoning", () => {
    // Routed openai-api on responses with reasoning-capable model and active effort
    expect(
      runProviderOptions({
        provider: "openai",
        defaultModel: "gpt-5.4",
        effort: "medium",
        route: { api: "responses", poolProvider: "openai-api" },
      }),
    ).toEqual({
      openai: {
        reasoningEffort: "medium",
        reasoningSummary: "auto",
      },
    });

    // Direct OpenAI API key with o3 and active effort (must NOT force store: false)
    const directO3 = runProviderOptions({
      provider: "openai",
      defaultModel: "o3-mini",
      effort: "high",
    });
    expect(directO3).toEqual({
      openai: {
        reasoningEffort: "high",
        reasoningSummary: "auto",
      },
    });
    expect(directO3?.openai).not.toHaveProperty("store");

    // Effort absent or 'none'/'off' -> omits reasoningSummary
    expect(
      runProviderOptions({
        provider: "openai",
        defaultModel: "gpt-5.4",
        route: { api: "responses", poolProvider: "openai-api" },
      }),
    ).toBeUndefined();
    expect(
      runProviderOptions({
        provider: "openai",
        defaultModel: "gpt-5.4",
        effort: "none",
        route: { api: "responses", poolProvider: "openai-api" },
      }),
    ).toEqual({
      openai: { reasoningEffort: "none" },
    });

    // Non-reasoning model (gpt-4o) -> omits reasoningSummary even with effort
    expect(
      runProviderOptions({
        provider: "openai",
        defaultModel: "gpt-4o",
        effort: "high",
        route: { api: "responses", poolProvider: "openai-api" },
      }),
    ).toEqual({
      openai: { reasoningEffort: "high" },
    });

    // Explicit supportsReasoning: false overrides model name
    expect(
      runProviderOptions({
        provider: "openai",
        defaultModel: "gpt-5.4",
        effort: "high",
        supportsReasoning: false,
        route: { api: "responses", poolProvider: "openai-api" },
      }),
    ).toEqual({
      openai: { reasoningEffort: "high" },
    });
  });

  test("Anthropic preserves cacheControl (#799) and emits adaptive or enabled thinking only when effort is active and supported", () => {
    // Claude 4.6 adaptive thinking
    expect(
      runProviderOptions({
        provider: "anthropic",
        defaultModel: "claude-opus-4-6",
        effort: "high",
      }),
    ).toEqual({
      anthropic: {
        effort: "high",
        cacheControl: ANTHROPIC_AUTOMATIC_CACHE_CONTROL,
        thinking: { type: "adaptive" },
      },
    });

    expect(
      runProviderOptions({
        provider: "openai",
        defaultModel: "claude-sonnet-4.6",
        effort: "medium",
        route: { api: "messages", poolProvider: "anthropic-api" },
      }),
    ).toEqual({
      anthropic: {
        effort: "medium",
        cacheControl: ANTHROPIC_AUTOMATIC_CACHE_CONTROL,
        thinking: { type: "adaptive" },
      },
    });

    // Claude 3.7 / 4 / 4.5 classic extended thinking with effort-scaled budgets
    expect(
      runProviderOptions({
        provider: "anthropic",
        defaultModel: "claude-3-7-sonnet-20250219",
        effort: "low",
      }),
    ).toEqual({
      anthropic: {
        effort: "low",
        cacheControl: ANTHROPIC_AUTOMATIC_CACHE_CONTROL,
        thinking: { type: "enabled", budgetTokens: 2048 },
      },
    });

    expect(
      runProviderOptions({
        provider: "anthropic",
        defaultModel: "claude-sonnet-4-5-20250929",
        effort: "medium",
      }),
    ).toEqual({
      anthropic: {
        effort: "medium",
        cacheControl: ANTHROPIC_AUTOMATIC_CACHE_CONTROL,
        thinking: { type: "enabled", budgetTokens: 8192 },
      },
    });

    expect(
      runProviderOptions({
        provider: "anthropic",
        defaultModel: "claude-opus-4-20250514",
        effort: "high",
      }),
    ).toEqual({
      anthropic: {
        effort: "high",
        cacheControl: ANTHROPIC_AUTOMATIC_CACHE_CONTROL,
        thinking: { type: "enabled", budgetTokens: 16384 },
      },
    });

    expect(
      runProviderOptions({
        provider: "anthropic",
        defaultModel: "claude-sonnet-4-20250514",
        effort: "max",
      }),
    ).toEqual({
      anthropic: {
        effort: "max",
        cacheControl: ANTHROPIC_AUTOMATIC_CACHE_CONTROL,
        thinking: { type: "enabled", budgetTokens: 32768 },
      },
    });

    // Without effort -> cacheControl preserved, NO thinking
    expect(
      runProviderOptions({
        provider: "anthropic",
        defaultModel: "claude-opus-4-6",
      }),
    ).toEqual({
      anthropic: {
        cacheControl: ANTHROPIC_AUTOMATIC_CACHE_CONTROL,
      },
    });

    // effort: "none" -> cacheControl preserved, NO thinking
    expect(
      runProviderOptions({
        provider: "anthropic",
        defaultModel: "claude-opus-4-6",
        effort: "none",
      }),
    ).toEqual({
      anthropic: {
        effort: "none",
        cacheControl: ANTHROPIC_AUTOMATIC_CACHE_CONTROL,
      },
    });

    // Unsupported model (Claude 3.5 Haiku / Sonnet) -> cacheControl preserved, NO thinking
    expect(
      runProviderOptions({
        provider: "anthropic",
        defaultModel: "claude-3-5-haiku-20241022",
        effort: "high",
      }),
    ).toEqual({
      anthropic: {
        effort: "high",
        cacheControl: ANTHROPIC_AUTOMATIC_CACHE_CONTROL,
      },
    });
  });

  test("DeepSeek, OpenCode Go, and direct Google routes behave as expected", () => {
    expect(
      runProviderOptions({
        provider: "openai",
        defaultModel: "deepseek-reasoner",
        effort: "high",
        route: { api: "chat", poolProvider: "deepseek" },
      }),
    ).toEqual({
      deepseek: { reasoningEffort: "high" },
    });

    expect(
      runProviderOptions({
        provider: "openai",
        defaultModel: "minimax-m2",
        effort: "medium",
        route: { api: "chat", poolProvider: "opencode-go" },
      }),
    ).toEqual({
      "opencode-go": { reasoningEffort: "medium" },
    });

    expect(
      runProviderOptions({
        provider: "google",
        defaultModel: "gemini-2.5-pro",
        effort: "high",
      }),
    ).toEqual({
      openai: { reasoningEffort: "high" },
      google: { thinkingConfig: { includeThoughts: true } },
    });

    expect(
      runProviderOptions({
        provider: "google",
        defaultModel: "gemini-2.0-flash",
        effort: "high",
      }),
    ).toEqual({
      openai: { reasoningEffort: "high" },
    });
  });
});

describe("139 Gemini google-oauth-transport Thinking (#836)", () => {
  test("googleRequest adds thinkingConfig.includeThoughts for supported Gemini models and omits it for legacy models", () => {
    const gemini25 = googleRequest({
      model: "gemini-2.5-pro",
      reasoning_effort: "high",
      messages: [{ role: "user", content: "Plan the migration" }],
    });
    expect(gemini25.body.generationConfig).toEqual({
      thinkingConfig: { includeThoughts: true, thinkingBudget: 16384 },
    });

    const gemini3 = googleRequest({
      model: "gemini-3.0-pro",
      reasoning_effort: "low",
      messages: [{ role: "user", content: "Quick check" }],
    });
    expect(gemini3.body.generationConfig).toEqual({
      thinkingConfig: { includeThoughts: true, thinkingLevel: "LOW" },
    });

    // reasoning_effort: "none" disables thinkingConfig
    const disabled = googleRequest({
      model: "gemini-2.5-pro",
      reasoning_effort: "none",
      messages: [{ role: "user", content: "No thoughts" }],
    });
    expect(disabled.body.generationConfig).toBeUndefined();

    // Legacy models without thinking support must NOT receive thinkingConfig
    const gemini15 = googleRequest({
      model: "gemini-1.5-pro",
      reasoning_effort: "high",
      messages: [{ role: "user", content: "Hello" }],
    });
    expect(gemini15.body.generationConfig).toBeUndefined();

    const gemini20 = googleRequest({
      model: "gemini-2.0-flash",
      reasoning_effort: "high",
      messages: [{ role: "user", content: "Hello" }],
    });
    expect(gemini20.body.generationConfig).toBeUndefined();
  });

  test("non-streaming JSON emits reasoning_content separate from content and preserves thoughtSignature + reasoning_tokens", async () => {
    const response = await googleResponse(
      Response.json({
        candidates: [
          {
            content: {
              parts: [
                { text: "Step 1: inspect schema. ", thought: true },
                { text: "Step 2: verify index.", thought: true },
                { text: "Here is the final answer." },
                {
                  functionCall: {
                    name: "query_db",
                    args: { table: "channels" },
                    id: "call-1",
                  },
                  thoughtSignature: "sig-xyz",
                },
              ],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 12,
          thoughtsTokenCount: 45,
          totalTokenCount: 67,
        },
      }),
      "gemini-2.5-pro",
      false,
    );

    const json = await response.json();
    expect(json.choices[0].message.reasoning_content).toBe(
      "Step 1: inspect schema. Step 2: verify index.",
    );
    expect(json.choices[0].message.content).toBe("Here is the final answer.");
    expect(json.choices[0].message.tool_calls[0].id).toBe(
      "call-1__thought__sig-xyz",
    );
    expect(json.usage.completion_tokens_details.reasoning_tokens).toBe(45);
  });

  test("streaming SSE emits reasoning_content deltas separate from content deltas and preserves thoughtSignature + reasoning_tokens", async () => {
    const frames = [
      {
        candidates: [
          {
            content: {
              parts: [{ text: "Checking constraints...", thought: true }],
            },
          },
        ],
      },
      {
        candidates: [
          {
            content: {
              parts: [
                { text: "Done thinking.", thought: true },
                { text: "Final answer." },
                {
                  functionCall: {
                    name: "run_check",
                    args: { ok: true },
                    id: "call-2",
                  },
                  thoughtSignature: "sig-stream",
                },
              ],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 5,
          candidatesTokenCount: 8,
          thoughtsTokenCount: 21,
          totalTokenCount: 34,
        },
      },
    ];
    const wire = frames
      .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
      .join("");
    const upstream = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(wire));
          controller.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );

    const response = await googleResponse(
      upstream,
      "gemini-2.5-pro",
      true,
      true,
    );
    const raw = await response.text();
    const chunks = raw
      .split("\n\n")
      .filter((line) => line.startsWith("data: {"))
      .map((line) => JSON.parse(line.slice(6)));

    const reasoning = chunks
      .flatMap((chunk) => chunk.choices)
      .map((choice) => choice.delta.reasoning_content ?? "")
      .join("");
    const content = chunks
      .flatMap((chunk) => chunk.choices)
      .map((choice) => choice.delta.content ?? "")
      .join("");

    expect(reasoning).toBe("Checking constraints...Done thinking.");
    expect(content).toBe("Final answer.");

    const toolChunk = chunks.find(
      (chunk) => chunk.choices[0]?.delta.tool_calls,
    );
    expect(toolChunk.choices[0].delta.tool_calls[0].id).toBe(
      "call-2__thought__sig-stream",
    );
    expect(chunks.at(-1).usage.completion_tokens_details.reasoning_tokens).toBe(
      21,
    );
  });
});
