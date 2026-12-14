import type { Message } from "@ag-ui/core";
import {
  DEFAULT_CONVERSATION_LIMIT_TOKENS,
  defaultConversationWindow,
  HIGH_WATERMARK_SHARE,
  LOW_WATERMARK_SHARE,
  MAX_SYNCHRONOUS_TOKENIZE_BUDGET,
} from "../../../shared/conversation-logic";
import { pruneOldToolOutputs } from "./hermes-compaction";

export {
  DEFAULT_CONVERSATION_LIMIT_TOKENS,
  defaultConversationWindow,
  HIGH_WATERMARK_SHARE,
  LOW_WATERMARK_SHARE,
  MAX_SYNCHRONOUS_TOKENIZE_BUDGET,
};

/**
 * Fit a conversation into a model's context window (#760).
 *
 * NO FIXED 80K WINDOW CAP. Each conversation uses the vendor's default context window for the
 * active model (or the person's per-conversation limit when lower).
 *
 * HYSTERESIS (`LOW_WATERMARK_SHARE` / `HIGH_WATERMARK_SHARE`). To preserve the provider's prompt
 * cache across turns, compaction only triggers when the conversation crosses `HIGH_WATERMARK_SHARE`
 * (70% of the usable window). When it triggers, or when a previous cut boundary (`previousFirstKeptId`)
 * is still within the window, the cut targets `LOW_WATERMARK_SHARE` (50% of the usable window) or
 * reuses the existing cut boundary so consecutive turns do not shift the message prefix on every turn.
 *
 * CHEAP TOKENIZATION ON 1M WINDOWS (`MAX_SYNCHRONOUS_TOKENIZE_BUDGET = 80_000`). The old 80k cap
 * existed at line 141 to bound synchronous BPE tokenization on 1M-token windows. Here, exact BPE
 * tokenization is still capped at `MAX_SYNCHRONOUS_TOKENIZE_BUDGET` (80k tokens): once that budget
 * is reached (or for messages over `HUGE_MESSAGE_BYTES`), remaining kept messages in a large 400k
 * or 1M window are measured in O(1) via their UTF-8 byte bound (`Math.ceil(bytes / 3)`).
 */

import {
  CONTEXT_DEFAULTS,
  type ContextBudget,
  resolveContextBudget,
} from "./context-defaults";

export { CONTEXT_DEFAULTS, type ContextBudget, resolveContextBudget };

type MessageContentPart = {
  text?: unknown;
  image_url?: unknown;
  url?: unknown;
};

type TokenizerLike = {
  encode(text: string): { length: number };
};

let cachedEncoder: TokenizerLike | null | undefined;

function tokenizer(): TokenizerLike {
  if (cachedEncoder !== undefined && cachedEncoder !== null) {
    return cachedEncoder;
  }
  try {
    const mod = require("js-tiktoken") as {
      getEncoding: (name: string) => TokenizerLike;
    };
    cachedEncoder = mod.getEncoding("cl100k_base");
    return cachedEncoder;
  } catch {
    cachedEncoder = {
      encode(text: string) {
        if (!text) return { length: 0 };
        const pieces = text.match(/[\p{L}\p{N}]{1,4}|[^\s\p{L}\p{N}]|\s+/gu);
        return {
          length: pieces
            ? pieces.length
            : Math.ceil(Buffer.byteLength(text, "utf8") / 4),
        };
      },
    };
    return cachedEncoder;
  }
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) => {
      if (typeof part === "string") return [part];
      if (!part || typeof part !== "object") return [];
      const object = part as MessageContentPart;
      if (typeof object.text === "string") return [object.text];
      if (typeof object.image_url === "string") return ["[image]"];
      if (typeof object.url === "string") return ["[file]"];
      return [];
    })
    .join("\n");
}

function messageText(message: Message): string {
  let text = contentText(message.content);
  const calls = (message as { toolCalls?: unknown }).toolCalls;
  if (Array.isArray(calls)) {
    for (const raw of calls) {
      if (!raw || typeof raw !== "object") continue;
      const call = raw as {
        function?: { name?: unknown; arguments?: unknown };
      };
      if (typeof call.function?.name === "string")
        text += `\n${call.function.name}`;
      if (typeof call.function?.arguments === "string")
        text += `\n${call.function.arguments}`;
    }
  }
  return text;
}

function messageBytes(message: Message): number {
  return Buffer.byteLength(messageText(message), "utf8") + 4;
}

export function upperBoundTokens(messages: readonly Message[]): number {
  let total = 0;
  for (const message of messages) total += messageBytes(message);
  return total;
}

export function messageTokens(message: Message): number {
  return tokenizer().encode(messageText(message)).length + 4;
}

export function estimateMessagesTokens(messages: readonly Message[]): number {
  let total = 0;
  for (const message of messages) total += messageTokens(message);
  return total;
}

export type ContextFitInput = {
  messages: readonly Message[];
  /** The model's window; absent, the provider/model fallback from the catalogue is used. */
  contextWindow?: number;
  maxOutputTokens?: number;
  provider?: string;
  model?: string;
  /** Optional per-conversation limit set by the person via route or `/context` command (#760). */
  conversationLimitTokens?: number | null;
  /** Tool call ids (`input.resume`) that must survive even when they are old. */
  resumeIds?: ReadonlySet<string>;
  /** Tokens the server will add outside `messages`: instructions, standing role, memory… */
  reservedTokens?: number;
  /**
   * Optional hysteresis anchor from the previous turn (#760): the id of the first non-system kept
   * message from the last compaction. While the reusing slice stays under the high watermark, the
   * same cut point is preserved so the prompt cache is not invalidated on every turn.
   */
  previousFirstKeptId?: string | null;
  /**
   * Optional conversation `STATE.md` markdown to inject immediately after the compaction marker (#760).
   */
  stateMarkdown?: string | null;
  /**
   * Optional anchored tool-pruning boundary (#799): the id of the last pruned tool output from a
   * previous high-watermark crossing. While the resulting history stays under the high watermark,
   * only tool outputs up to this id are pruned so earlier turns stay byte-for-byte stable for
   * provider prompt caching.
   */
  previousPruneBoundaryId?: string | null;
};

export type ContextFitResult = {
  messages: Message[];
  /** Messages left out of the model input (the stored history still has them). */
  omitted: number;
  /** Alias for `omitted`. */
  omittedMessages: number;
  beforeTokens: number;
  afterTokens: number;
  /** Tokens the BPE tokenizer actually processed; bounded by MAX_SYNCHRONOUS_TOKENIZE_BUDGET (80k). */
  encodedTokens: number;
  encodedMessages: number;
  compacted: boolean;
  /** Effective context window after applying model default and per-conversation limit. */
  effectiveWindowTokens: number;
  highWatermarkTokens: number;
  lowWatermarkTokens: number;
  /** The id of the first kept recent message, used as `previousFirstKeptId` for hysteresis on the next turn. */
  firstKeptId: string | null;
  /**
   * The id of the last pruned tool output, to pass back as `previousPruneBoundaryId` on the next
   * turn so the prune point stays anchored until the next high-watermark crossing (#799).
   */
  pruneBoundaryId: string | null;
  /** Number of old tool outputs pruned for the model payload on this turn (#799). */
  prunedToolOutputs: number;
};

export const OMITTED_HISTORY_MESSAGE_ID = "openbot:history-omitted";
const OMITTED_ID = OMITTED_HISTORY_MESSAGE_ID;
export const CONVERSATION_STATE_MESSAGE_ID = "openbot:conversation-state";
const HUGE_MESSAGE_BYTES = 200_000;
const MAX_TOKEN_CACHE_ENTRIES = 4_096;
const messageTokenCache = new Map<string, { bytes: number; tokens: number }>();

function cachedMessageTokens(
  id: string | undefined,
  bytes: number,
): number | undefined {
  if (!id) return undefined;
  const hit = messageTokenCache.get(id);
  if (hit && hit.bytes === bytes) return hit.tokens;
  return undefined;
}

function storeMessageTokens(
  id: string | undefined,
  bytes: number,
  tokens: number,
): void {
  if (!id) return;
  if (messageTokenCache.has(id)) messageTokenCache.delete(id);
  messageTokenCache.set(id, { bytes, tokens });
  if (messageTokenCache.size > MAX_TOKEN_CACHE_ENTRIES) {
    const oldest = messageTokenCache.keys().next().value;
    if (oldest !== undefined) messageTokenCache.delete(oldest);
  }
}

function isToolResult(message: Message): boolean {
  return message.role === "tool";
}

function callIds(message: Message): string[] {
  const calls = (message as { toolCalls?: unknown }).toolCalls;
  if (!Array.isArray(calls)) return [];
  return calls.flatMap((call) => {
    if (!call || typeof call !== "object") return [];
    const id = (call as { id?: unknown }).id;
    return typeof id === "string" ? [id] : [];
  });
}

function toolResultId(message: Message): string | undefined {
  const id = (message as { toolCallId?: unknown }).toolCallId;
  return typeof id === "string" ? id : undefined;
}

function keepRequiredPairs(
  messages: readonly Message[],
  resumeIds: ReadonlySet<string>,
): Message[] {
  if (resumeIds.size === 0) return [];
  const wanted = new Set<string>();
  for (const id of resumeIds) wanted.add(id);
  let changed = true;
  while (changed) {
    changed = false;
    for (const message of messages) {
      const ids = callIds(message);
      if (ids.some((id) => wanted.has(id))) {
        for (const id of ids) wanted.add(id);
      }
    }
  }
  return messages.filter((message) => {
    const ids = callIds(message);
    const resultId = toolResultId(message);
    return (
      ids.some((id) => wanted.has(id)) ||
      (resultId !== undefined && wanted.has(resultId))
    );
  });
}

export function fitHistoryForModel(
  inputOrMessages: ContextFitInput | readonly Message[],
  options?: Omit<ContextFitInput, "messages">,
): ContextFitResult {
  const input: ContextFitInput = Array.isArray(inputOrMessages)
    ? { ...(options ?? {}), messages: inputOrMessages as readonly Message[] }
    : (inputOrMessages as ContextFitInput);
  const budget = resolveContextBudget(
    input.provider,
    input.model ?? "",
    undefined,
  );
  const modelContextWindow = input.contextWindow ?? budget.contextWindow;
  const effectiveWindowTokens =
    typeof input.conversationLimitTokens === "number" &&
    Number.isFinite(input.conversationLimitTokens) &&
    input.conversationLimitTokens > 0
      ? Math.min(modelContextWindow, Math.trunc(input.conversationLimitTokens))
      : defaultConversationWindow(modelContextWindow);
  const maxOutputTokens = Math.min(
    input.maxOutputTokens ?? budget.maxOutputTokens,
    Math.floor(effectiveWindowTokens * 0.25),
  );
  const usable = Math.max(1, effectiveWindowTokens - maxOutputTokens);
  const highWatermarkTokens = Math.max(
    1,
    Math.floor(usable * HIGH_WATERMARK_SHARE),
  );
  const lowWatermarkTokens = Math.max(
    1,
    Math.floor(usable * LOW_WATERMARK_SHARE),
  );
  // P1-2 (#760): cap reservedTokens at 25% of the effective window so a 4k reserve never
  // overflows a small conversation limit on its own.
  const reservedTokens = Math.min(
    Math.max(0, input.reservedTokens ?? 0),
    Math.floor(effectiveWindowTokens * 0.25),
  );

  // Anchored tool-output pruning (#799): when a previous prune boundary exists, apply only
  // up to that anchor so earlier turns remain byte-for-byte identical for prompt caching.
  let workingMessages: readonly Message[] = input.messages;
  let pruneBoundaryId: string | null = null;
  let prunedToolOutputs = 0;
  if (
    typeof input.previousPruneBoundaryId === "string" &&
    input.previousPruneBoundaryId.length > 0
  ) {
    const anchored = pruneOldToolOutputs(input.messages, {
      pruneUpToId: input.previousPruneBoundaryId,
    });
    if (anchored.pruneBoundaryId) {
      workingMessages = anchored.messages;
      pruneBoundaryId = anchored.pruneBoundaryId;
      prunedToolOutputs = anchored.prunedCount;
    }
  }

  const fitSlice = (
    sourceMessages: readonly Message[],
    activePruneBoundaryId: string | null,
    activePrunedToolOutputs: number,
  ): ContextFitResult => {
    const beforeTokens = upperBoundTokens(sourceMessages) + reservedTokens;

    // Hysteresis check: if a previous cut boundary was active and the conversation is between low
    // and high watermarks, we keep that exact boundary unless the whole history already fits below
    // the low watermark.
    const hasHysteresisAnchor =
      typeof input.previousFirstKeptId === "string" &&
      input.previousFirstKeptId.length > 0 &&
      beforeTokens > lowWatermarkTokens;

    if (beforeTokens <= highWatermarkTokens && !hasHysteresisAnchor) {
      return {
        messages: sourceMessages as Message[],
        omitted: 0,
        omittedMessages: 0,
        beforeTokens,
        afterTokens: beforeTokens,
        encodedTokens: 0,
        encodedMessages: 0,
        compacted: false,
        effectiveWindowTokens,
        highWatermarkTokens,
        lowWatermarkTokens,
        firstKeptId: null,
        pruneBoundaryId: activePruneBoundaryId,
        prunedToolOutputs: activePrunedToolOutputs,
      };
    }

    const system = sourceMessages.filter(
      (message) => message.role === "system",
    );
    const systemSet = new Set<Message>(system);
    const required =
      input.resumeIds && input.resumeIds.size > 0
        ? keepRequiredPairs(sourceMessages, input.resumeIds)
        : [];
    const requiredSet = new Set<Message>(required);
    const marker = {
      id: OMITTED_ID,
      role: "system" as const,
      content: "parte antiga da conversa omitida (0 mensagens)",
    } satisfies Message;

    const stateMessage =
      typeof input.stateMarkdown === "string" && input.stateMarkdown.trim()
        ? ({
            id: CONVERSATION_STATE_MESSAGE_ID,
            role: "system" as const,
            content: `<conversation_state>\n${input.stateMarkdown.trim()}\n</conversation_state>`,
          } satisfies Message)
        : null;

    let encodedTokens = 0;
    let encodedMessages = 0;
    const costs = new Map<Message, number>();
    const measure = (message: Message): number => {
      const existing = costs.get(message);
      if (existing !== undefined) return existing;
      const bytes = messageBytes(message);
      const id =
        typeof message.id === "string" && message.id.length > 0
          ? message.id
          : undefined;
      const cached = cachedMessageTokens(id, bytes);
      let tokens: number;
      if (cached !== undefined) {
        tokens = cached;
      } else if (
        bytes > HUGE_MESSAGE_BYTES ||
        encodedTokens >= MAX_SYNCHRONOUS_TOKENIZE_BUDGET
      ) {
        tokens = Math.ceil(bytes / 3) + 4;
      } else {
        tokens = tokenizer().encode(messageText(message)).length + 4;
        encodedTokens += tokens;
        encodedMessages += 1;
        storeMessageTokens(id, bytes, tokens);
      }
      costs.set(message, tokens);
      return tokens;
    };

    let used =
      reservedTokens +
      measure(marker) +
      (stateMessage ? measure(stateMessage) : 0);
    for (const message of system) used += measure(message);
    for (const message of required) used += measure(message);

    let first = -1;
    if (input.previousFirstKeptId) {
      const anchorIndex = sourceMessages.findIndex(
        (m) => m.id === input.previousFirstKeptId,
      );
      if (anchorIndex > 0) {
        let anchorUsed = used;
        for (let i = anchorIndex; i < sourceMessages.length; i += 1) {
          const msg = sourceMessages[i];
          if (!msg || systemSet.has(msg) || requiredSet.has(msg)) continue;
          anchorUsed += measure(msg);
        }
        if (anchorUsed <= highWatermarkTokens) {
          first = anchorIndex;
        }
      }
    }

    if (first < 0) {
      const target = hasHysteresisAnchor
        ? lowWatermarkTokens
        : highWatermarkTokens;
      const recentIndices: number[] = [];
      for (let index = sourceMessages.length - 1; index >= 0; index -= 1) {
        const message = sourceMessages[index];
        if (!message || systemSet.has(message) || requiredSet.has(message))
          continue;
        const cost = measure(message);
        if (recentIndices.length > 0 && used + cost > target) break;
        recentIndices.push(index);
        used += cost;
      }
      first =
        recentIndices.length > 0
          ? Math.min(...recentIndices)
          : sourceMessages.length;
    }

    while (first > 0) {
      const boundary = sourceMessages[first];
      if (!boundary || !isToolResult(boundary)) break;
      first -= 1;
    }
    const recent = sourceMessages
      .slice(first)
      .filter(
        (message) => !systemSet.has(message) && !requiredSet.has(message),
      );

    const seen = new Set<Message>(system);
    const kept: Message[] = [
      ...system,
      marker,
      ...(stateMessage ? [stateMessage] : []),
    ];
    for (const message of required)
      if (!seen.has(message)) {
        seen.add(message);
        kept.push(message);
      }
    for (const message of recent) {
      if (seen.has(message)) continue;
      seen.add(message);
      kept.push(message);
    }
    const omitted = sourceMessages.length - seen.size;
    if (omitted <= 0)
      return {
        messages: sourceMessages as Message[],
        omitted: 0,
        omittedMessages: 0,
        beforeTokens,
        afterTokens: beforeTokens,
        encodedTokens,
        encodedMessages,
        compacted: false,
        effectiveWindowTokens,
        highWatermarkTokens,
        lowWatermarkTokens,
        firstKeptId: null,
        pruneBoundaryId: activePruneBoundaryId,
        prunedToolOutputs: activePrunedToolOutputs,
      };

    marker.content = `parte antiga da conversa omitida (${omitted} mensagens)`;
    costs.delete(marker);
    measure(marker);
    let afterTokens = reservedTokens;
    for (const message of kept) afterTokens += measure(message);
    return {
      messages: kept,
      omitted,
      omittedMessages: omitted,
      beforeTokens,
      afterTokens,
      encodedTokens,
      encodedMessages,
      compacted: true,
      effectiveWindowTokens,
      highWatermarkTokens,
      lowWatermarkTokens,
      firstKeptId: recent[0]?.id ?? null,
      pruneBoundaryId: activePruneBoundaryId,
      prunedToolOutputs: activePrunedToolOutputs,
    };
  };

  const initial = fitSlice(workingMessages, pruneBoundaryId, prunedToolOutputs);
  if (!initial.compacted) {
    return initial;
  }

  // Only when the conversation crosses the high watermark do we advance tool-output pruning
  // (#799), anchoring the new boundary so subsequent turns stay cache-stable until the next cut.
  const freshPrune = pruneOldToolOutputs(input.messages);
  if (
    freshPrune.prunedCount > 0 &&
    freshPrune.pruneBoundaryId !== null &&
    freshPrune.pruneBoundaryId !== pruneBoundaryId
  ) {
    return fitSlice(
      freshPrune.messages,
      freshPrune.pruneBoundaryId,
      freshPrune.prunedCount,
    );
  }

  return initial;
}
