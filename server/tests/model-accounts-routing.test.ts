import { describe, expect, test } from "bun:test";
import type { RunAgentInput } from "@ag-ui/client";
import { builtInModelFor } from "../src/admin/controls";
import {
  builtInAgentConfiguration,
  effortProviderOptions,
  modelForRun,
  type RuntimeModel,
  routedModelFor,
} from "../src/copilot";
import type { RunRoute } from "../src/model-accounts/provider-routes";
import { PROXY_API } from "../src/model-accounts/provider-routes";

const run = () =>
  ({
    threadId: "thread-1",
    runId: "run-1",
    messages: [],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  }) as RunAgentInput;

const route = (api: RunRoute["api"], poolProvider: string): RunRoute => ({
  accountId: "account-1",
  poolProvider,
  via: "key",
  ownerScope: { kind: "person", userId: "alice" },
  baseUrl: `http://127.0.0.1:4711/p/${poolProvider}/b/bot-1/v1`,
  apiKey: "profile-token",
  api,
});

const model = (route: RunRoute): RuntimeModel => ({
  provider: route.api === "messages" ? "anthropic" : "openai",
  defaultModel: "picked-model",
  route,
});

describe("a routed run builds the model from the account, not the installation", () => {
  test.each(Object.entries(PROXY_API))(
    "%s is called as %s through the proxy",
    (provider, api) => {
      const built = routedModelFor(model(route(api, provider)));
      expect(built?.provider).toBe(
        api === "chat"
          ? provider === "openai-api"
            ? "openai.chat"
            : `${provider}.chat`
          : api === "responses"
            ? "openai.responses"
            : "anthropic.messages",
      );
      expect(built?.modelId).toBe("picked-model");
    },
  );

  test("an OpenAI-compatible chat provider uses the compatible SDK (#624)", () => {
    const built = routedModelFor(model(route("chat", "deepseek")));
    if (!built) throw new Error("model missing");
    expect(built.provider).toBe("deepseek.chat");
    expect(built.modelId).toBe("picked-model");
    // The official OpenAI account keeps the OpenAI SDK.
    expect(routedModelFor(model(route("chat", "openai-api")))?.provider).toBe(
      "openai.chat",
    );
  });

  /*
   * #279: a CommandCode account runs DeepSeek through the same chat-completions shape, and the
   * effort the team picks (max) reaches the request as `reasoning_effort` — which is the field the
   * real call through the proxy was checked for.
   */
  test("a CommandCode DeepSeek pick is chat completions with reasoning_effort max", () => {
    const picked: RuntimeModel = {
      ...model(route("chat", "commandcode")),
      defaultModel: "deepseek/deepseek-v4.1-flash",
      effort: "max",
    };
    const built = routedModelFor(picked);
    if (!built) throw new Error("model missing");
    expect(built.provider).toBe("commandcode.chat");
    expect(built.modelId).toBe("deepseek/deepseek-v4.1-flash");
    expect(effortProviderOptions(picked)).toEqual({
      commandcode: { reasoningEffort: "max" },
    });
  });

  test("OpenAI's Codex subscription uses the Responses API", () => {
    const built = routedModelFor(model(route("responses", "openai-codex")));
    if (!built) throw new Error("model missing");
    expect(built.provider).toBe("openai.responses");
  });

  test("Anthropic and MiniMax's Anthropic-compatible plan use Messages", () => {
    for (const provider of ["anthropic", "minimax-oauth"])
      expect(routedModelFor(model(route("messages", provider)))?.provider).toBe(
        "anthropic.messages",
      );
  });

  test("the built-in configuration needs no installation key for an account model", () => {
    const configuration = builtInAgentConfiguration(
      {
        id: "bot-1",
        name: "Bot",
        type: "built_in",
        systemPrompt: "Answer briefly.",
      },
      model(route("chat", "xai")),
      null,
    );
    if (!("model" in configuration))
      throw new Error("expected a classic agent");
    expect(configuration.model).toMatchObject({
      provider: "xai.chat",
      modelId: "picked-model",
    });
    expect("apiKey" in configuration).toBe(false);
  });

  test("a Messages route takes the Anthropic effort option, not OpenAI's", () => {
    expect(
      effortProviderOptions({
        ...model(route("messages", "minimax-oauth")),
        effort: "high",
      }),
    ).toEqual({ anthropic: { effort: "high" } });
    expect(
      effortProviderOptions({
        ...model(route("chat", "xai")),
        effort: "high",
      }),
    ).toEqual({ xai: { reasoningEffort: "high" } });
    expect(
      effortProviderOptions({
        ...model(route("chat", "openai-api")),
        effort: "high",
      }),
    ).toEqual({ openai: { reasoningEffort: "high" } });
  });
});

describe("the admin allowlist judges an account model by its vendor", () => {
  test("xai/grok-4, not openai/grok-4", async () => {
    expect(
      await builtInModelFor(
        {
          builtInModel: "openai/gpt-5.5",
          pickedModel: async () => ({ model: "grok-4", provider: "xai" }),
        },
        "alice",
        "thread-1",
      ),
    ).toBe("xai/grok-4");
    expect(
      await builtInModelFor(
        {
          builtInModel: "openai/gpt-5.5",
          pickedModel: async () => ({ model: "gpt-6.1-terra" }),
        },
        "alice",
        "thread-1",
      ),
    ).toBe("openai/gpt-6.1-terra");
  });
});

describe("modelForRun keeps the picked account and clears the installation's plan", () => {
  const deployment: RuntimeModel = {
    provider: "openai",
    defaultModel: "gpt-5.5",
    plan: { provider: "chatgpt" } as never,
  };

  test("the account route and vendor reach the run", async () => {
    const result = await modelForRun(deployment, run(), async () => ({
      model: "grok-4",
      label: "Grok 4",
      vendor: "xai",
      route: {
        accountId: "account-1",
        poolProvider: "xai",
        via: "key",
      },
      effort: "high",
      images: true,
      listed: true,
    }));
    expect(result).toMatchObject({
      defaultModel: "grok-4",
      vendor: "xai",
      images: true,
      account: {
        accountId: "account-1",
        poolProvider: "xai",
        via: "key",
      },
      effort: "high",
    });
    expect(result.plan).toBeUndefined();
    expect(result.route).toBeUndefined();
  });

  test("an account pick that loses its account is never run on the installation's key", async () => {
    const result = await modelForRun(deployment, run(), async () => ({
      model: "grok-4",
      vendor: "xai",
      listed: true,
    }));
    expect(result.account).toBeUndefined();
    expect(result.plan).toEqual({ provider: "chatgpt" });
  });
});
