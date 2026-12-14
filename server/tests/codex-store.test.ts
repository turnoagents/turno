import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { buildTextStreamEvents } from "@copilotkit/aimock";
import { BuiltInAgent } from "@copilotkit/runtime/v2";
import {
  builtInAgentConfiguration,
  type RuntimeModel,
  runProviderOptions,
} from "../src/copilot";
import type { RunRoute } from "../src/model-accounts/provider-routes";

/*
 * #196 CODEX-STORE: the ChatGPT plan's backend refuses a request that does not say
 * `store:false`. With nothing stored on OpenAI's side, the next turn has to carry the reasoning
 * back encrypted instead of naming an item id that only a store could resolve.
 */

const route = (baseUrl: string): RunRoute => ({
  accountId: "account-codex",
  poolProvider: "openai-codex",
  via: "subscription",
  ownerScope: { kind: "person", userId: "alice" },
  baseUrl,
  apiKey: "profile-token",
  api: "responses",
});

const codex = (baseUrl: string): RuntimeModel => ({
  provider: "openai",
  defaultModel: "gpt-5.5",
  route: route(baseUrl),
});

const bot = {
  id: "bot-codex",
  name: "Codex",
  type: "built_in" as const,
  systemPrompt: "Answer briefly.",
};

/** The raw Responses bodies, before any mock normalized them. */
const bodies: Record<string, unknown>[] = [];
let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      bodies.push((await request.json()) as Record<string, unknown>);
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const event of buildTextStreamEvents(
            "Fixture answer.",
            "gpt-5.5",
            20,
            "Fixture reasoning.",
            undefined,
            undefined,
            true,
          )) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
            );
          }
          controller.close();
        },
      });
      return new Response(stream, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
});

afterAll(async () => {
  await server.stop(true);
});

describe("the ChatGPT Codex route", () => {
  test("asks the Responses API not to store and to return encrypted reasoning", () => {
    expect(runProviderOptions(codex("http://127.0.0.1:1/v1"))).toEqual({
      openai: {
        reasoningSummary: "auto",
        store: false,
        include: ["reasoning.encrypted_content"],
      },
    });
  });

  test("keeps the picked effort beside the store flag", () => {
    expect({
      ...runProviderOptions({
        ...codex("http://127.0.0.1:1/v1"),
        effort: "high",
      }),
    }).toEqual({
      openai: {
        reasoningEffort: "high",
        reasoningSummary: "auto",
        store: false,
        include: ["reasoning.encrypted_content"],
      },
    });
  });

  test("an OpenAI API key keeps the provider's store default", () => {
    expect(
      runProviderOptions({
        provider: "openai",
        defaultModel: "gpt-5.5",
      }),
    ).toBeUndefined();
    expect(
      runProviderOptions({
        provider: "openai",
        defaultModel: "gpt-5.5",
        effort: "high",
      }),
    ).toEqual({
      openai: { reasoningEffort: "high", reasoningSummary: "auto" },
    });
    // The key's own route (`openai-api`) is a Chat Completions route, untouched.
    expect(
      runProviderOptions({
        provider: "openai",
        defaultModel: "gpt-5.5",
        route: {
          ...route("http://127.0.0.1:1/v1"),
          poolProvider: "openai-api",
          api: "chat",
        },
      }),
    ).toBeUndefined();
  });

  test("the built-in agent configuration carries the options", () => {
    const configuration = builtInAgentConfiguration(
      bot,
      codex(`${server.url.origin}/v1`),
      null,
    );
    if (!("model" in configuration))
      throw new Error("expected a classic agent");
    expect(configuration.providerOptions).toEqual({
      openai: {
        reasoningSummary: "auto",
        store: false,
        include: ["reasoning.encrypted_content"],
      },
    });
  });

  test("two turns send store:false and no stored item id", async () => {
    bodies.length = 0;
    const configuration = builtInAgentConfiguration(
      bot,
      codex(`${server.url.origin}/v1`),
      null,
    );
    if (!("model" in configuration))
      throw new Error("expected a classic agent");
    const agent = new BuiltInAgent(configuration);
    agent.setMessages([{ id: "u1", role: "user", content: "First question." }]);
    await agent.runAgent();
    const first = [...agent.messages];
    expect(first.at(-1)).toMatchObject({
      role: "assistant",
      content: "Fixture answer.",
    });

    agent.setMessages([
      ...first,
      { id: "u2", role: "user", content: "Second question." },
    ]);
    await agent.runAgent();
    expect(agent.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "Fixture answer.",
    });

    const requests = bodies;
    expect(requests).toHaveLength(2);
    for (const entry of requests) {
      expect(entry).toMatchObject({
        store: false,
        include: ["reasoning.encrypted_content"],
      });
      expect(entry).not.toHaveProperty("previous_response_id");
    }
    const second = JSON.stringify(requests[1]);
    expect(second).toContain("First question.");
    expect(second).toContain("Fixture answer.");
    expect(second).toContain("encrypted_content");
  });
});
