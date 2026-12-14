import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import { BuiltInAgentWithSaneHistory } from "@openbot/toolkit/chat-runtime/agents";
import { withCurrentTimeInMessages } from "../src/copilot";

/**
 * The hour rides with the turn (#799), never in the durable conversation.
 *
 * The system prompt carries only the day, so it stays byte-for-byte identical across an hour
 * boundary. The current hour is appended to the last user message on the way to the model only:
 * a model request built here must show it, and the messages the thread keeps must not.
 */

const usage = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/** A model that records the prompt it was sent and answers one sentence. */
function model(prompts: unknown[]) {
  return {
    specificationVersion: "v3" as const,
    provider: "fake",
    modelId: "fake",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("Only streamed here.");
    },
    doStream: async (options: { prompt: unknown }) => {
      prompts.push(options.prompt);
      const parts = [
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "text" },
        { type: "text-delta", id: "text", delta: "De manhã." },
        { type: "text-end", id: "text" },
        {
          type: "finish",
          finishReason: { unified: "stop", raw: "stop" },
          usage,
        },
      ];
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  };
}

const person = (id: string, content: string): Message => ({
  id,
  role: "user",
  content,
});

/** The user rows of the prompt a model was sent, in order, as plain text. */
function userTexts(prompts: unknown[]): string[] {
  const prompt = (prompts[0] ?? []) as { role: string; content: unknown }[];
  return prompt
    .filter((row) => row.role === "user")
    .map((row) =>
      typeof row.content === "string"
        ? row.content
        : (row.content as { text?: string }[])
            .map((part) => part.text ?? "")
            .join(""),
    );
}

describe("current hour outside the durable conversation (#799)", () => {
  test("withCurrentTimeInMessages appends the note to the last user message without mutating its input", () => {
    const messages: Message[] = [
      { id: "s", role: "system", content: "You are helpful." },
      person("u1", "Primeira pergunta."),
      { id: "a1", role: "assistant", content: "Resposta." } as Message,
      person("u2", "E agora?"),
    ];
    const before = JSON.stringify(messages);
    const atTen = new Date("2026-12-09T13:10:00Z"); // 10:10 in America/Sao_Paulo

    const timed = withCurrentTimeInMessages(
      messages,
      atTen,
      "America/Sao_Paulo",
    );

    // The caller's array and messages are untouched.
    expect(JSON.stringify(messages)).toBe(before);
    expect(timed.messages).not.toBe(messages);
    expect(timed.messages).toHaveLength(messages.length);
    expect(timed.messages.slice(0, 3)).toEqual(messages.slice(0, 3));
    // The note is inside the last user message, after the person's own words.
    const last = String(timed.messages[3]?.content);
    expect(last.startsWith("E agora?")).toBe(true);
    expect(last.endsWith("</current_time>")).toBe(true);
    expect(last).toContain("between 10:00 and 11:00");
    expect(last).toContain("America/Sao_Paulo");
    // The restored copy is the person's words as written, for a persisted snapshot.
    expect(timed.restored).toEqual({ id: "u2", content: "E agora?" });
  });

  test("the note is sent at the end of the model request and is not in the messages the thread keeps", async () => {
    const prompts: unknown[] = [];
    const agent = new BuiltInAgentWithSaneHistory(
      {
        model: model(prompts) as never,
        prompt: "Be brief.",
      } as BuiltInAgentConfiguration,
      {
        observe: (stream) => stream,
        withTurnTime: (messages) =>
          withCurrentTimeInMessages(
            messages,
            new Date("2026-12-09T13:10:00Z"),
            "America/Sao_Paulo",
          ).messages,
      },
    );
    agent.threadId = "thread-72";
    agent.setMessages([
      person("m1", "Bom dia."),
      person("m2", "O que temos para hoje?"),
    ]);

    await agent.runAgent({}, () => undefined);

    const seen = userTexts(prompts);
    expect(seen).toHaveLength(2);
    // The first turn is exactly as it was; only the newest message carries the hour, last.
    expect(seen[0]).toBe("Bom dia.");
    expect(seen[1]?.startsWith("O que temos para hoje?")).toBe(true);
    expect(seen[1]?.endsWith("</current_time>")).toBe(true);
    expect(seen[1]).toContain("between 10:00 and 11:00");

    // Persisted: the person's words and the answer, never the turn-time block.
    const kept = JSON.stringify(agent.messages);
    expect(kept).toContain("Bom dia.");
    expect(kept).toContain("De manhã.");
    expect(kept).not.toContain("[Context for this turn");
    expect(kept).not.toContain("<current_time>");
  });

  test("a turn with no user message sends no note", () => {
    const messages: Message[] = [
      { id: "s", role: "system", content: "You are helpful." },
      { id: "a1", role: "assistant", content: "Pronto." } as Message,
    ];
    const timed = withCurrentTimeInMessages(
      messages,
      new Date("2026-12-09T13:10:00Z"),
      "America/Sao_Paulo",
    );
    expect(timed.messages).toEqual(messages);
    expect(timed.restored).toBeUndefined();
  });
});
