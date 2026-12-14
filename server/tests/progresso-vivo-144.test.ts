import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  HOW_TO_WORK_GUIDANCE,
  workingGuidance,
} from "@openbot/shared/bot-prompt";
import {
  isInterimAssistantMessage,
  MESSAGE_PHASE_EVENT,
  messagePhaseSignal,
  readAssistantPhase,
  withMessagePhases,
} from "@openbot/shared/interim-progress";
import {
  extractAssistantPhases,
  withOpenAIResponsesPhase,
} from "../../toolkit/src/chat-runtime/openai-phase";
import { journaledMessages } from "../src/persistence/postgres-runner";

test("HOW_TO_WORK_GUIDANCE includes concise interim progress rules for all models", () => {
  const flat = HOW_TO_WORK_GUIDANCE.replace(/\s+/g, " ").toLowerCase();
  expect(flat).toContain(
    "when no tools are needed, answer directly with no preamble",
  );
  expect(flat).toContain(
    "before your first tool call on a multi-step or slow job, write one short sentence in the person's language",
  );
  expect(flat).toContain("no tool names");
  expect(flat).toContain("do not narrate each file read or step");
  expect(flat).toContain("real phase change, a blocker, or a change of plan");
  expect(workingGuidance({ untrusted: "" })[0]).toContain(
    "when no tools are needed",
  );
});

test("isInterimAssistantMessage distinguishes commentary/toolCalls from final_answer and legacy", () => {
  expect(
    isInterimAssistantMessage({
      id: "a1",
      role: "assistant",
      content: "Vou checar os logs.",
      phase: "commentary",
    }),
  ).toBe(true);

  expect(
    isInterimAssistantMessage({
      id: "a2",
      role: "assistant",
      content: "Verificando arquivo.",
      toolCalls: [
        {
          id: "tc1",
          type: "function",
          function: { name: "read_file", arguments: "{}" },
        },
      ],
    }),
  ).toBe(true);

  expect(
    isInterimAssistantMessage({
      id: "a3",
      role: "assistant",
      content: "Tudo pronto.",
      phase: "final_answer",
    }),
  ).toBe(false);

  // Legacy message without phase or toolCalls is a normal final answer.
  expect(
    isInterimAssistantMessage({
      id: "a4",
      role: "assistant",
      content: "Resposta legada.",
    }),
  ).toBe(false);

  expect(
    isInterimAssistantMessage({
      id: "u1",
      role: "user",
      content: "Oi",
    }),
  ).toBe(false);
});

test("OpenAI Responses API phase is captured from stream and restored on replay, leaving legacy messages untouched", async () => {
  const captured: Array<{ messageId: string; phase: string }> = [];
  let seenPrompt: unknown;

  const fakeModel = {
    provider: "openai.responses",
    modelId: "gpt-5.3-codex",
    async doStream(options: { prompt?: unknown[] }) {
      seenPrompt = options.prompt;
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue({
            type: "text-start",
            id: "msg_commentary_1",
            providerMetadata: {
              openai: { itemId: "msg_commentary_1", phase: "commentary" },
            },
          });
          controller.enqueue({
            type: "text-delta",
            id: "msg_commentary_1",
            delta: "Vou verificar isso agora.",
          });
          controller.enqueue({
            type: "text-end",
            id: "msg_commentary_1",
            providerMetadata: {
              openai: { itemId: "msg_commentary_1", phase: "commentary" },
            },
          });
          controller.close();
        },
      });
      return { stream };
    },
  };

  const history: Message[] = [
    { id: "u1", role: "user", content: "Veja os logs" },
    {
      id: "a-legacy",
      role: "assistant",
      content: "Resposta antiga sem phase.",
    } as Message,
    {
      id: "a-commentary",
      role: "assistant",
      content: "Vou checar o primeiro arquivo.",
      phase: "commentary",
    } as Message,
    {
      id: "a-final",
      role: "assistant",
      content: "Encontrei a causa.",
      phase: "final_answer",
    } as Message,
  ];

  const wrapped = withOpenAIResponsesPhase(fakeModel as never, {
    getPhases: () => extractAssistantPhases(history),
    onPhase: (messageId, phase) => captured.push({ messageId, phase }),
  });

  const prompt = [
    { role: "user", content: [{ type: "text", text: "Veja os logs" }] },
    {
      role: "assistant",
      content: [{ type: "text", text: "Resposta antiga sem phase." }],
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "Vou checar o primeiro arquivo." }],
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "Encontrei a causa." }],
    },
  ];

  const { stream } = await (
    wrapped as unknown as {
      doStream: (opts: { prompt: typeof prompt }) => Promise<{
        stream: ReadableStream<unknown>;
      }>;
    }
  ).doStream({ prompt });

  const reader = stream.getReader();
  while (!(await reader.read()).done) {}

  expect(captured).toEqual([
    { messageId: "msg_commentary_1", phase: "commentary" },
  ]);

  const replayed = seenPrompt as Array<{
    role: string;
    content: Array<{ providerOptions?: { openai?: { phase?: string } } }>;
  }>;
  // Legacy message stays untouched (no providerOptions injected).
  expect(replayed[1]?.content[0]?.providerOptions).toBeUndefined();
  // Commentary & final_answer preserve their phase on replay.
  expect(replayed[2]?.content[0]?.providerOptions?.openai?.phase).toBe(
    "commentary",
  );
  expect(replayed[3]?.content[0]?.providerOptions?.openai?.phase).toBe(
    "final_answer",
  );
});

test("messagePhaseSignal, withMessagePhases and journaledMessages preserve phase", () => {
  const signal = messagePhaseSignal({
    type: "CUSTOM",
    name: MESSAGE_PHASE_EVENT,
    value: { messageId: "a1", phase: "commentary" },
  });
  expect(signal).toEqual({ messageId: "a1", phase: "commentary" });

  const phases = new Map([["a1", "commentary" as const]]);
  const snapshot: Message[] = [
    { id: "u1", role: "user", content: "Oi" },
    { id: "a1", role: "assistant", content: "Entendi, vou checar." },
  ];
  const persisted = journaledMessages({
    snapshot,
    input: [],
    delivered: [],
    phases,
  });
  expect(readAssistantPhase(persisted[1])).toBe("commentary");
  expect(withMessagePhases(snapshot, new Map())).toEqual(snapshot);
});
