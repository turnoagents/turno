import { afterEach, describe, expect, test } from "bun:test";
import {
  effortProviderOptions,
  type RuntimeModel,
  routedModelFor,
} from "../src/copilot";
import type { RunRoute } from "../src/model-accounts/provider-routes";

/*
 * #624: the OpenCode Go / DeepSeek stream carries `reasoning_content`; the OpenAI SDK dropped it,
 * so the person saw no thinking. These tests use a simulated stream to hold the three things the
 * compatible SDK must do: turn the field into reasoning parts, send the effort as `reasoning_effort`
 * under the provider's own name, and carry the reasoning back on the next step.
 */

const route = (poolProvider: string): RunRoute => ({
  accountId: "account-1",
  poolProvider,
  via: "key",
  ownerScope: { kind: "person", userId: "alice" },
  baseUrl: "http://127.0.0.1:4711/p/opencode-go/b/bot-1/v1",
  apiKey: "profile-token",
  api: "chat",
});

const model = (effort: string): RuntimeModel => ({
  provider: "openai",
  defaultModel: "deepseek-v4.1-flash",
  effort,
  route: route("opencode-go"),
});

type StreamPart = {
  type: string;
  delta?: string;
  id?: string;
  toolName?: string;
};

type StreamableModel = {
  doStream(options: unknown): Promise<{ stream: AsyncIterable<StreamPart> }>;
};

const streamable = (effort: string) =>
  routedModelFor(model(effort)) as unknown as StreamableModel;

const sse = (...events: string[]) =>
  events
    .flatMap((event) => [`data: ${event}`, ""])
    .concat(["data: [DONE]", ""])
    .join("\n");

const chunk = (delta: Record<string, unknown>, finish = null) =>
  JSON.stringify({
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    created: 1,
    model: "deepseek-v4.1-flash",
    choices: [{ index: 0, delta, finish_reason: finish }],
  });

let restore: typeof fetch | undefined;

afterEach(() => {
  if (restore) globalThis.fetch = restore;
  restore = undefined;
});

function mockFetch(events: string[], bodies: Array<Record<string, unknown>>) {
  restore = globalThis.fetch;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response(sse(...events), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }) as typeof fetch;
}

describe("#624 — reasoning through the OpenAI-compatible provider", () => {
  test("reasoning_content becomes reasoning parts, and the effort goes as reasoning_effort", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    mockFetch(
      [
        chunk({ role: "assistant", reasoning_content: "Penso" }),
        chunk({ content: "Oi" }),
        chunk({}, "stop"),
      ],
      bodies,
    );
    const result = await streamable("max").doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "Oi" }] }],
      tools: [],
      providerOptions: effortProviderOptions(model("max")),
    });
    const parts: StreamPart[] = [];
    for await (const part of result.stream) parts.push(part);

    expect(parts.find((part) => part.type === "reasoning-start")).toBeTruthy();
    expect(
      parts
        .filter((part) => part.type === "reasoning-delta")
        .map((part) => part.delta)
        .join(""),
    ).toBe("Penso");
    expect(
      parts
        .filter((part) => part.type === "text-delta")
        .map((part) => part.delta)
        .join(""),
    ).toBe("Oi");
    // The provider-options key is the route's provider name, not "openai" (#624).
    expect(effortProviderOptions(model("max"))).toEqual({
      "opencode-go": { reasoningEffort: "max" },
    });
    expect(bodies[0]?.reasoning_effort).toBe("max");
  });

  test("the reasoning goes back as reasoning_content on the next step", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    mockFetch([chunk({ content: "Ok" }), chunk({}, "stop")], bodies);
    const result = await streamable("max").doStream({
      prompt: [
        { role: "user", content: [{ type: "text", text: "Oi" }] },
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "Penso" },
            { type: "text", text: "Oi" },
          ],
        },
        { role: "user", content: [{ type: "text", text: "E agora?" }] },
      ],
      tools: [],
    });
    for await (const _part of result.stream) {
      // Drain the stream; the request body is what this test reads.
    }
    const messages = bodies[0]?.messages as Array<Record<string, unknown>>;
    expect(messages?.[1]?.reasoning_content).toBe("Penso");
  });

  test("an image still goes as image_url and tool calls still arrive (#592)", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    mockFetch(
      [
        chunk({
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              type: "function",
              function: { name: "echo", arguments: '{"x":1}' },
            },
          ],
        }),
        chunk({}, "tool_calls"),
      ],
      bodies,
    );
    const result = await streamable("max").doStream({
      prompt: [
        {
          role: "user",
          content: [
            { type: "text", text: "Leia a imagem." },
            {
              type: "file",
              mediaType: "image/png",
              data: new Uint8Array([1, 2, 3]),
            },
          ],
        },
      ],
      tools: [],
    });
    const parts: StreamPart[] = [];
    for await (const part of result.stream) parts.push(part);

    const messages = bodies[0]?.messages as Array<{
      content: Array<{
        type: string;
        image_url?: { url: string };
      }>;
    }>;
    const image = messages?.[0]?.content.find(
      (part) => part.type === "image_url",
    );
    expect(image?.image_url?.url).toStartWith("data:image/png;base64,");
    expect(
      parts.find(
        (part) => part.type === "tool-input-start" && part.toolName === "echo",
      ),
    ).toBeTruthy();
    expect(parts.some((part) => part.type === "tool-input-delta")).toBe(true);
  });
});
