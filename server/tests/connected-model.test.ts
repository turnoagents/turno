import { beforeEach, describe, expect, test } from "bun:test";
import type { RuntimeModel } from "../src/copilot";
import type { ModelOption } from "../src/model-catalogue";
import {
  askConnected,
  type ConnectedEndpoint,
  quickModelPerAccount,
  resetConnectedRefusals,
} from "../src/routing/connected-model";
import { createModelCompleter } from "../src/routing/model";

/*
 * Turno's small calls on a connected account (#491). On the Mac there was no key and no plan, so the
 * approval reviewer failed closed and Auto asked about `uname -a`.
 */
const option = (
  id: string,
  provider: string,
  account: string,
  extra: Partial<ModelOption> = {},
) =>
  ({
    id,
    label: id,
    tier: "current",
    isNew: false,
    provider,
    account: { id: account, label: account },
    ...extra,
  }) as ModelOption;
const chat = (provider: string) =>
  ["opencode-go", "commandcode"].includes(provider);
const endpoint = (accountId: string): ConnectedEndpoint => ({
  accountId,
  apiKey: "local",
  baseUrl: `http://proxy/${accountId}/v1/`,
  model: `${accountId}-flash`,
});
const answer = (content: string) =>
  Response.json({ choices: [{ message: { content } }] });

beforeEach(resetConnectedRefusals);

describe("which model answers for an account", () => {
  test("one quick model each, never a demonstration, an embedding or an account that cannot answer", () => {
    expect(
      quickModelPerAccount(
        [
          option("qwen3.8-max", "opencode-go", "go"),
          option("glm-5.3-flash", "opencode-go", "go"),
          option("deepseek-v4.1-flash", "opencode-go", "go"),
          option("gpt-6-luna-decision", "opencode-go", "go"),
          option("muse-flash-free", "commandcode", "command"),
          option("deepseek/deepseek-v4.1-flash", "commandcode", "spent", {
            accountStatus: "exhausted" as ModelOption["accountStatus"],
          }),
          option("claude-haiku-5-5", "claude-code", "plan"),
          option("gpt-6-luna", "openai", "none", { account: undefined }),
        ],
        chat,
      ),
    ).toEqual([
      {
        accountId: "go",
        provider: "opencode-go",
        model: "deepseek-v4.1-flash",
      },
    ]);
  });
});

describe("the call", () => {
  test("moves to the next account on a refusal and leaves the refused one alone for a while", async () => {
    const asked: string[] = [];
    let at = 0;
    const fetchImpl = (async (url: string) => {
      asked.push(url);
      return url.includes("/a/")
        ? new Response("spent", { status: 429 })
        : answer("ok");
    }) as unknown as typeof fetch;
    const ask = () =>
      askConnected(
        async () => [endpoint("a"), endpoint("b")],
        (model) => ({ model }),
        { timeoutMs: 1_000, fetchImpl, now: () => at },
      );
    expect(await ask()).toBe("ok");
    expect(await ask()).toBe("ok");
    expect(asked).toEqual([
      "http://proxy/a/v1/chat/completions",
      "http://proxy/b/v1/chat/completions",
      "http://proxy/b/v1/chat/completions",
    ]);
    at = 6 * 60_000;
    await ask();
    expect(asked).toHaveLength(5);
  });

  test("asks once more without what a model does not take", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchImpl = (async (_: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return bodies.length === 1
        ? new Response("no such field", { status: 400 })
        : answer("{}");
    }) as unknown as typeof fetch;
    await askConnected(
      async () => [endpoint("a")],
      (model) => ({ model, reasoning_effort: "minimal" }),
      { timeoutMs: 1_000, fetchImpl, optional: ["reasoning_effort"] },
    );
    expect(bodies[1]).toEqual({ model: "a-flash" });
  });

  test("throws when nobody answered, so the reviewer still asks the person", async () => {
    const fetchImpl = (async () =>
      new Response("", { status: 500 })) as unknown as typeof fetch;
    await expect(
      askConnected(
        async () => [endpoint("a")],
        (model) => ({ model }),
        {
          timeoutMs: 1_000,
          fetchImpl,
        },
      ),
    ).rejects.toThrow("no connected account answered");
  });
});

describe("the completer without a key", () => {
  const model = {
    provider: "openai",
    defaultModel: "gpt-6-astra",
  } as RuntimeModel;
  const without = (connected?: () => Promise<ConnectedEndpoint[]>) =>
    createModelCompleter({
      model,
      resolveApiKey: async () => null,
      ...(connected ? { connected } : {}),
    });

  test("still says there is no model when no account is connected", async () => {
    await expect(without()("x")).rejects.toThrow("no model key");
    await expect(without(async () => [])("x")).rejects.toThrow("no model key");
  });

  test("answers on the account, and drops the fence some models add", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () => answer('```json\n{"verdict":"ok"}\n```'),
    });
    try {
      const complete = without(async () => [
        { ...endpoint("a"), baseUrl: `http://127.0.0.1:${server.port}/v1` },
      ]);
      expect(await complete("x")).toBe('{"verdict":"ok"}');
    } finally {
      await server.stop(true);
    }
  });
});
