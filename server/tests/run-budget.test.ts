import { describe, expect, test } from "bun:test";
import type { ModelPrice } from "../src/usage/prices";
import {
  activateRunBudget,
  priceProvider,
  RunBudgetExceededError,
  releaseRunBudget,
  takeRunUsage,
  withRunBudget,
} from "../src/usage/run-budget";
import { budgetMessage, prefersPortuguese } from "../src/usage/run-refusal";

const PRICE: ModelPrice = {
  id: "test",
  provider: "test",
  model: "m",
  inputMicroUsdPerMillion: 1_000_000,
  outputMicroUsdPerMillion: 0,
  cacheReadMicroUsdPerMillion: null,
  cacheWriteMicroUsdPerMillion: null,
  source: "admin",
  effectiveFrom: new Date(0),
};

/** A model that reports one usage entry per call and counts how many requests left. */
function fakeModel(usage: unknown) {
  const calls: unknown[] = [];
  const model = {
    provider: "test",
    modelId: "m",
    specificationVersion: "v2",
    doStream: async (params: unknown) => {
      calls.push(params);
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "text-delta", delta: "ok" });
            controller.enqueue({ type: "finish", usage });
            controller.close();
          },
        }),
      };
    },
    doGenerate: async (params: unknown) => {
      calls.push(params);
      return { content: [], finishReason: "stop", usage };
    },
  };
  return { model, calls };
}

async function drain(stream: ReadableStream<unknown>) {
  const reader = stream.getReader();
  const parts: unknown[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  return parts;
}

function setup(limit: number | null, price: ModelPrice | null = PRICE) {
  return {
    limitMicroUsd: async () => limit,
    priceFor: async () => price,
  };
}

describe("the per-run ceiling", () => {
  test("refuses the step after the run crossed its limit, before the request", async () => {
    const { model, calls } = fakeModel({
      inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 0, text: 0, reasoning: 0 },
    });
    const guarded = withRunBudget(model, setup(100));

    const first = await guarded.doStream({});
    await drain(first.stream);
    const second = await guarded.doStream({});
    await drain(second.stream);
    expect(calls).toHaveLength(2);

    // 2 × 50 micro-dollars reach the 100 ceiling: the third request never leaves.
    await expect(guarded.doStream({})).rejects.toBeInstanceOf(
      RunBudgetExceededError,
    );
    expect(calls).toHaveLength(2);
  });

  test("a call that lands over the ceiling is paid for; the next one is refused", async () => {
    const { model, calls } = fakeModel({
      inputTokens: { total: 150, noCache: 150, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 0, text: 0, reasoning: 0 },
    });
    const guarded = withRunBudget(model, setup(100));
    const first = await guarded.doStream({});
    await drain(first.stream);
    await expect(guarded.doStream({})).rejects.toThrow(/spending limit/);
    expect(calls).toHaveLength(1);
  });

  test("a generate call is held to the same ceiling", async () => {
    const { model, calls } = fakeModel({
      inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 0, text: 0, reasoning: 0 },
    });
    const guarded = withRunBudget(model, setup(100));
    await guarded.doGenerate({});
    await guarded.doGenerate({});
    await expect(guarded.doGenerate({})).rejects.toBeInstanceOf(
      RunBudgetExceededError,
    );
    expect(calls).toHaveLength(2);
  });

  test("no limit never asks for a price", async () => {
    const usage = {
      inputTokens: {
        total: 10_000,
        noCache: 10_000,
        cacheRead: 0,
        cacheWrite: 0,
      },
      outputTokens: { total: 0, text: 0, reasoning: 0 },
    };
    const { model, calls } = fakeModel(usage);
    const guarded = withRunBudget(model, setup(null, null));
    for (let index = 0; index < 3; index++) {
      const result = await guarded.doStream({});
      await drain(result.stream);
    }
    expect(calls).toHaveLength(3);
  });

  test("a limit with an unknown price fails closed", async () => {
    const { model, calls } = fakeModel({
      inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 0, text: 0, reasoning: 0 },
    });
    const guarded = withRunBudget(model, setup(100, null));
    await expect(guarded.doStream({})).rejects.toThrow(
      /preço do modelo|price of model/,
    );
    expect(calls).toHaveLength(0);
  });

  test("a model sent as a name is left untouched", () => {
    expect(withRunBudget("openai/gpt-test", setup(1))).toBe("openai/gpt-test");
  });

  test("the price key is the vendor, not the API surface", () => {
    expect(priceProvider("openai.chat")).toBe("openai");
    expect(priceProvider("openai.responses")).toBe("openai");
    expect(priceProvider("anthropic.messages")).toBe("anthropic");
    expect(priceProvider("google.generative-ai")).toBe("google");
    expect(priceProvider("openai-codex")).toBe("openai-codex");
  });
});

describe("the guard belongs to the run", () => {
  const usage = {
    inputTokens: { total: 60, noCache: 60, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 0, text: 0, reasoning: 0 },
  };

  test("each run has its own ceiling, and a released run starts clean", async () => {
    const { model, calls } = fakeModel(usage);
    const setup = (runId: string) => ({
      agentId: "agent-life",
      runId,
      limitMicroUsd: async () => 100,
      priceFor: async () => PRICE,
    });
    const runOne = withRunBudget(model, setup("run-1"));
    const first = await runOne.doStream({});
    await drain(first.stream);
    await expect(runOne.doStream({})).rejects.toBeInstanceOf(
      RunBudgetExceededError,
    );
    expect(calls).toHaveLength(1);

    const runTwo = withRunBudget(model, setup("run-2"));
    const next = await runTwo.doStream({});
    await drain(next.stream);
    expect(calls).toHaveLength(2);

    releaseRunBudget("agent-life", "run-1");
    const again = withRunBudget(model, setup("run-1"));
    const resumed = await again.doStream({});
    await drain(resumed.stream);
    expect(calls).toHaveLength(3);
  });

  test("a subagent's run spends from its root run's ceiling", async () => {
    activateRunBudget("agent-share", "run-child", "run-parent");
    const parent = fakeModel(usage);
    const child = fakeModel(usage);
    const parentGuard = withRunBudget(parent.model, {
      agentId: "agent-share",
      runId: "run-parent",
      limitMicroUsd: async () => 100,
      priceFor: async () => PRICE,
    });
    const childGuard = withRunBudget(child.model, {
      agentId: "agent-share",
      runId: "run-child",
      limitMicroUsd: async () => 100,
      priceFor: async () => PRICE,
    });
    const first = await parentGuard.doStream({});
    await drain(first.stream);
    // 60 spent; another step of the same size does not fit under 100.
    await expect(childGuard.doStream({})).rejects.toBeInstanceOf(
      RunBudgetExceededError,
    );
    expect(child.calls).toHaveLength(0);
  });

  test("a second send to the same conversation keeps the first run's spend (#348 L3)", async () => {
    const { model, calls } = fakeModel(usage);
    const runA = withRunBudget(model, {
      agentId: "agent-same",
      runId: "run-same-a",
      limitMicroUsd: async () => 100,
      priceFor: async () => PRICE,
    });
    const first = await runA.doStream({});
    await drain(first.stream);
    activateRunBudget("agent-same", "run-same-b", "run-same-b");
    await expect(runA.doStream({})).rejects.toBeInstanceOf(
      RunBudgetExceededError,
    );
    expect(calls).toHaveLength(1);
  });

  test("the refusal carries what the run's finished calls used (#348 L1)", async () => {
    const { model } = fakeModel(usage);
    const guarded = withRunBudget(model, {
      agentId: "agent-paid",
      runId: "run-paid",
      limitMicroUsd: async () => 100,
      priceFor: async () => PRICE,
    });
    const first = await guarded.doStream({});
    await drain(first.stream);
    const refused = await guarded.doStream({}).catch((error) => error);
    expect(refused).toBeInstanceOf(RunBudgetExceededError);
    expect(refused.usage).toEqual([
      expect.objectContaining({ inputTokens: 60, model: model.modelId }),
    ]);
  });

  test("the guard keeps each run's own usage for a turn whose end carries none (#348 r5)", async () => {
    const { model } = fakeModel(usage);
    const guarded = withRunBudget(model, {
      agentId: "agent-kept",
      runId: "run-kept",
      limitMicroUsd: async () => null,
      priceFor: async () => PRICE,
    });
    const first = await guarded.doStream({});
    await drain(first.stream);
    expect(takeRunUsage("run-kept")).toEqual([
      expect.objectContaining({ inputTokens: 60, model: model.modelId }),
    ]);
    // Taken once: the next read is empty, so nothing is written twice.
    expect(takeRunUsage("run-kept")).toEqual([]);
  });

  test("the guard asks the price for the exact surface first (#348 L2)", async () => {
    const asked: string[] = [];
    const guarded = withRunBudget(
      { ...fakeModel(usage).model, provider: "anthropic.messages" },
      {
        limitMicroUsd: async () => 100,
        priceFor: async (provider) => {
          asked.push(provider);
          return provider === "anthropic.messages" ? PRICE : null;
        },
      },
    );
    const first = await guarded.doStream({});
    await drain(first.stream);
    expect(asked[0]).toBe("anthropic.messages");
  });
});

describe("the refusal language", () => {
  const refusal = {
    scope: "run" as const,
    message:
      "This task stopped because it reached its spending limit of US$ 2.50.",
    messagePt:
      "Esta tarefa parou porque chegou ao limite de gasto de US$ 2,50.",
    limitMicroUsd: 2_500_000,
    spentMicroUsd: 2_500_000,
  };

  test("a Portuguese browser reads Portuguese and an English one reads English", () => {
    expect(prefersPortuguese("pt-BR,pt;q=0.9,en;q=0.8")).toBe(true);
    expect(prefersPortuguese("pt")).toBe(true);
    expect(prefersPortuguese("en-US,en;q=0.9")).toBe(false);
    expect(prefersPortuguese(null)).toBe(false);
    expect(budgetMessage(refusal, "pt-BR")).toBe(refusal.messagePt);
    expect(budgetMessage(refusal, "en-US")).toBe(refusal.message);
  });
});
