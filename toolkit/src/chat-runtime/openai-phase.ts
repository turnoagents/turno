import type { Message } from "@ag-ui/client";
import type { BuiltInAgentClassicConfig } from "@copilotkit/runtime/v2";
import {
  type AssistantMessagePhase,
  normalizeAssistantPhase,
  readAssistantPhase,
} from "@openbot/shared/interim-progress";

export type AssistantPhaseEntry = {
  text: string;
  phase: AssistantMessagePhase | undefined;
};

type PromptPart = {
  type?: unknown;
  text?: unknown;
  providerOptions?: Record<string, unknown>;
};

type PromptMessage = {
  role?: unknown;
  content?: unknown;
};

type StreamTextPart = {
  type?: unknown;
  id?: unknown;
  providerMetadata?: {
    openai?: {
      phase?: unknown;
      itemId?: unknown;
    };
  };
};

type StreamableModel = {
  doStream?: (options: { prompt?: readonly PromptMessage[] }) => Promise<{
    stream: ReadableStream<StreamTextPart>;
  }>;
  doGenerate?: (options: { prompt?: readonly PromptMessage[] }) => Promise<{
    content?: readonly StreamTextPart[];
  }>;
};

function messageText(message: Message): string {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .map((part) =>
      part &&
      typeof part === "object" &&
      "text" in part &&
      typeof part.text === "string"
        ? part.text
        : "",
    )
    .join("");
}

/**
 * Extracts ordered `(text, phase)` entries for every `assistant` message in an AG-UI history so
 * OpenAI Responses API replay can restore `providerOptions.openai.phase` even after
 * `convertMessagesToVercelAISDKMessages` strips non-standard AG-UI fields.
 */
export function extractAssistantPhases(
  messages: readonly Message[],
): AssistantPhaseEntry[] {
  const entries: AssistantPhaseEntry[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const text = messageText(message);
    if (!text) continue;
    entries.push({
      text,
      phase: readAssistantPhase(message),
    });
  }
  return entries;
}

function promptAssistantText(parts: readonly PromptPart[]): string {
  return parts
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("");
}

/**
 * Restores `providerOptions.openai.phase` on matching `assistant` text parts in an AI SDK prompt.
 * Legacy messages without `phase` (`undefined`) are left completely untouched.
 */
function applyAssistantPhasesToPrompt<T extends readonly PromptMessage[]>(
  prompt: T,
  entries: readonly AssistantPhaseEntry[],
): T {
  if (!Array.isArray(prompt) || entries.length === 0) return prompt;
  if (!entries.some((entry) => entry.phase !== undefined)) return prompt;

  let entryIndex = 0;
  let changed = false;
  const next = prompt.map((message) => {
    if (message?.role !== "assistant" || !Array.isArray(message.content)) {
      return message;
    }
    const parts = message.content as readonly PromptPart[];
    const text = promptAssistantText(parts);
    if (!text) return message;

    let matched: AssistantPhaseEntry | undefined;
    for (let i = entryIndex; i < entries.length; i++) {
      if (entries[i]?.text === text) {
        matched = entries[i];
        entryIndex = i + 1;
        break;
      }
    }
    if (!matched?.phase) return message;

    let partChanged = false;
    const nextParts = parts.map((part) => {
      if (part?.type !== "text") return part;
      const existingOpenAI =
        part.providerOptions?.openai &&
        typeof part.providerOptions.openai === "object" &&
        !Array.isArray(part.providerOptions.openai)
          ? (part.providerOptions.openai as Record<string, unknown>)
          : undefined;
      if (existingOpenAI?.phase !== undefined) return part;
      partChanged = true;
      return {
        ...part,
        providerOptions: {
          ...part.providerOptions,
          openai: {
            ...existingOpenAI,
            phase: matched.phase,
          },
        },
      };
    });
    if (!partChanged) return message;
    changed = true;
    return { ...message, content: nextParts };
  });

  return changed ? (next as unknown as T) : prompt;
}

/**
 * Wraps a `LanguageModel` to:
 * 1. Inject persisted `phase` (`"commentary"` / `"final_answer"`) onto assistant text parts in
 *    outbound `doStream`/`doGenerate` prompts for OpenAI Responses API replay.
 * 2. Capture `providerMetadata.openai.phase` from inbound `text-start` / `text-end` stream parts
 *    (and `doGenerate` content) and emit it via `onPhase`.
 */
export function withOpenAIResponsesPhase<
  M extends BuiltInAgentClassicConfig["model"],
>(
  model: M,
  hooks: {
    getPhases: () => readonly AssistantPhaseEntry[];
    onPhase: (messageId: string, phase: AssistantMessagePhase) => void;
  },
): M {
  if (!model || typeof model !== "object") return model;
  const target = model as unknown as StreamableModel;
  if (typeof target.doStream !== "function") return model;

  const seen = new Map<string, AssistantMessagePhase>();
  const emit = (messageId: unknown, rawPhase: unknown) => {
    if (typeof messageId !== "string" || messageId.length === 0) return;
    const phase = normalizeAssistantPhase(rawPhase);
    if (!phase) return;
    if (seen.get(messageId) === phase) return;
    seen.set(messageId, phase);
    hooks.onPhase(messageId, phase);
  };

  return new Proxy(model as object, {
    get(base, prop, receiver) {
      if (prop === "doStream") {
        return async (options: { prompt?: readonly PromptMessage[] }) => {
          const nextOptions = options.prompt
            ? {
                ...options,
                prompt: applyAssistantPhasesToPrompt(
                  options.prompt,
                  hooks.getPhases(),
                ),
              }
            : options;
          const result = await (
            target.doStream as NonNullable<StreamableModel["doStream"]>
          ).call(base, nextOptions);
          if (!result?.stream) return result;
          const transform = new TransformStream<StreamTextPart, StreamTextPart>(
            {
              transform(chunk, controller) {
                if (
                  chunk &&
                  typeof chunk === "object" &&
                  (chunk.type === "text-start" || chunk.type === "text-end")
                ) {
                  emit(chunk.id, chunk.providerMetadata?.openai?.phase);
                }
                controller.enqueue(chunk);
              },
            },
          );
          return {
            ...result,
            stream: result.stream.pipeThrough(transform),
          };
        };
      }
      if (prop === "doGenerate" && typeof target.doGenerate === "function") {
        return async (options: { prompt?: readonly PromptMessage[] }) => {
          const nextOptions = options.prompt
            ? {
                ...options,
                prompt: applyAssistantPhasesToPrompt(
                  options.prompt,
                  hooks.getPhases(),
                ),
              }
            : options;
          const result = await target.doGenerate?.call(base, nextOptions);
          if (Array.isArray(result?.content)) {
            for (const part of result.content) {
              if (part?.type !== "text") continue;
              emit(
                part.providerMetadata?.openai?.itemId,
                part.providerMetadata?.openai?.phase,
              );
            }
          }
          return result;
        };
      }
      const value = Reflect.get(base, prop, receiver);
      return typeof value === "function" ? value.bind(base) : value;
    },
  }) as M;
}
