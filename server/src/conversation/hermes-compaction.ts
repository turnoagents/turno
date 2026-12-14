/**
 * Structured conversation compaction ported from NousResearch/hermes-agent (MIT, commit
 * fe6c8b8cb36a15c65b2f79b742a002d734d8b545 — `agent/context_compressor_prompt_rules.py` and
 * `agent/context_compressor_summary.py`).
 *
 * Non-destructive by design (#760 r3):
 * - The stored transcript and FTS index are NEVER rewritten or truncated.
 * - Compaction stores `{ summary, boundaryMessageId }` in `thread_context_state` and appends a
 *   visible `"Conversa compactada"` marker to the conversation.
 * - Before `fitHistoryForModel`, `applyCompactionWindow` replaces only the model input prefix up
 *   to `boundaryMessageId` with the structured summary note, keeping all post-boundary messages
 *   and preserving tool call/result pairs at the boundary.
 * - On a 2nd+ compaction, `previousSummary` is fed as the base so we update it instead of
 *   re-summarizing a summary.
 */
import type { Message } from "@ag-ui/core";
import {
  type CompactionRetryState,
  DEFAULT_KEEP_RECENT_TOOL_RESULTS,
  DEFAULT_TOOL_PRUNE_MIN_CHARS,
  evaluateCompactionProgress,
  INITIAL_COMPACTION_RETRY_STATE,
  nextCompactionBackoffMs,
  recalibrateContextEstimate,
} from "../../../shared/compaction-guards";

export { type CompactionRetryState, INITIAL_COMPACTION_RETRY_STATE };

export const HERMES_COMPACTION_SOURCE =
  "NousResearch/hermes-agent@fe6c8b8cb36a15c65b2f79b742a002d734d8b545 (MIT)";

export const COMPACTION_SUMMARY_ID = "openbot:compaction-summary";
export const UNVERIFIED_SECTION_HEADING = "## Unverified / Working Hypotheses";

export type CompactionState = {
  summary: string;
  boundaryMessageId: string;
};

function isToolResult(message: Message): boolean {
  return message.role === "tool";
}

function messageText(message: Message): string {
  if (typeof message.content === "string") return message.content;
  if (message.content === null || message.content === undefined) return "";
  return JSON.stringify(message.content);
}

/**
 * Pick the last message covered by the summary (`boundaryMessageId`), keeping `keepTail` recent
 * non-system messages after the boundary and never splitting a tool call/result pair.
 */
export function selectCompactionBoundary(
  messages: readonly Message[],
  keepTail = 4,
): { covered: Message[]; boundaryMessageId: string | null; tail: Message[] } {
  const nonSystem: { index: number; msg: Message }[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (!m || m.role === "system") continue;
    nonSystem.push({ index: i, msg: m });
  }
  if (nonSystem.length <= keepTail) {
    return {
      covered: [],
      boundaryMessageId: null,
      tail: nonSystem.map((x) => x.msg),
    };
  }

  let cutPos = nonSystem.length - keepTail;
  // Never leave a tool result orphaned at the start of the tail: pull its assistant call in.
  while (cutPos > 0 && isToolResult(nonSystem[cutPos]!.msg)) {
    cutPos -= 1;
  }
  if (cutPos <= 0) {
    return {
      covered: [],
      boundaryMessageId: null,
      tail: nonSystem.map((x) => x.msg),
    };
  }

  const covered = nonSystem.slice(0, cutPos).map((x) => x.msg);
  const tail = nonSystem.slice(cutPos).map((x) => x.msg);
  const lastCovered = covered[covered.length - 1];
  const boundaryMessageId =
    typeof lastCovered?.id === "string" && lastCovered.id.length > 0
      ? lastCovered.id
      : null;

  return { covered, boundaryMessageId, tail };
}

/**
 * Build the structured compaction prompt (ported from Hermes `context_compressor_prompt_rules.py`,
 * MIT). On a 2nd+ compaction, `previousSummary` is passed as the base to update incrementally.
 */
export function buildCompactionPrompt(params: {
  coveredMessages: readonly Message[];
  previousSummary?: string | null;
  instructions?: string;
}): string {
  const lines = params.coveredMessages.map((m) => {
    const text = messageText(m).slice(0, 1500);
    return `[${m.role}] ${text}`;
  });
  const baseBlock = params.previousSummary
    ? `Previous compaction summary (update and merge into this; do not re-summarize from scratch):\n${params.previousSummary}\n\nNew turns since the previous summary:\n`
    : "Conversation turns to summarize:\n";
  const extra = params.instructions
    ? `\nAdditional user focus: ${params.instructions}\n`
    : "";

  return [
    "Produce a concise, structured handoff summary of the conversation so work can continue seamlessly.",
    `Never restate an uncertain claim (suspicion, hypothesis, unverified inference) as fact: list each under ${UNVERIFIED_SECTION_HEADING} as "UNVERIFIED: <claim> — <basis>".`,
    "Use these exact headings:",
    "## Goal",
    "## Progress & Decisions",
    "## Files & State",
    UNVERIFIED_SECTION_HEADING,
    "## Next Steps",
    extra,
    baseBlock,
    lines.join("\n"),
  ].join("\n");
}

/** Deterministic structured summary fallback when no live LLM summarizer is wired. */
export function buildFallbackSummary(params: {
  coveredMessages: readonly Message[];
  previousSummary?: string | null;
}): string {
  const firstUser = params.coveredMessages.find((m) => m.role === "user");
  const lastAssistant = [...params.coveredMessages]
    .reverse()
    .find((m) => m.role === "assistant");
  const goal = firstUser
    ? messageText(firstUser).slice(0, 240)
    : "Continue current conversation.";
  const progress = lastAssistant
    ? messageText(lastAssistant).slice(0, 320)
    : `${params.coveredMessages.length} earlier messages summarized.`;
  const base = params.previousSummary
    ? `${params.previousSummary.trim()}\n\n### Incremental update (+${params.coveredMessages.length} messages)\n- ${progress}`
    : [
        "## Goal",
        goal,
        "",
        "## Progress & Decisions",
        `- Summarized ${params.coveredMessages.length} earlier messages.`,
        `- Latest state: ${progress}`,
        "",
        UNVERIFIED_SECTION_HEADING,
        "None.",
      ].join("\n");
  return base;
}

/**
 * Apply stored compaction to the model input BEFORE `fitHistoryForModel`.
 * Returns `[...systemMessages, summaryNote, ...messagesAfterBoundary]`.
 * Never mutates the caller's array or the stored transcript.
 */
export function applyCompactionWindow(
  messages: readonly Message[],
  compaction: CompactionState | null | undefined,
): Message[] {
  if (!compaction?.summary || !compaction.boundaryMessageId) {
    return messages as Message[];
  }
  const boundaryIdx = messages.findIndex(
    (m) => m.id === compaction.boundaryMessageId,
  );
  if (boundaryIdx < 0) {
    return messages as Message[];
  }

  const systemMessages = messages.filter(
    (m) => m.role === "system" && m.id !== COMPACTION_SUMMARY_ID,
  );
  const systemSet = new Set<Message>(systemMessages);
  let startAfter = boundaryIdx + 1;
  // Preserve tool call/result pair if boundary landed right before a tool result.
  while (
    startAfter > 0 &&
    messages[startAfter] &&
    isToolResult(messages[startAfter]!)
  ) {
    startAfter -= 1;
  }
  const postBoundary = messages
    .slice(startAfter)
    .filter((m) => !systemSet.has(m) && m.id !== COMPACTION_SUMMARY_ID);

  const summaryNote: Message = {
    id: COMPACTION_SUMMARY_ID,
    role: "system",
    content: `[Resumo da conversa compactada]\n${compaction.summary}`,
  };

  return [...systemMessages, summaryNote, ...postBoundary];
}

export type CompactionSummaryRoute = {
  name: string;
  summarize: (prompt: string) => Promise<string>;
};

export type ResilientCompactionResult = {
  committed: boolean;
  state: CompactionState | null;
  reason:
    | "ok"
    | "nothing_to_compact"
    | "backoff_active"
    | "summary_routes_failed"
    | "would_grow"
    | "blocked:ineffective";
  retryState: CompactionRetryState;
  routeUsed: string | null;
};

function estimateTokensRough(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Collapse consecutively duplicated prose paragraphs in assistant replies while preserving
 * everything inside fenced code blocks (` ``` ` and ` ~~~ `) verbatim (#252).
 */
export function normalizeMultilineAssistantText(text: string): string {
  if (!text) return text;
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");

  type Segment = { kind: "code" | "prose"; text: string };
  const segments: Segment[] = [];
  let proseBuf: string[] = [];
  let codeBuf: string[] = [];
  let activeFence: { char: string; length: number } | null = null;

  const flushProse = () => {
    if (proseBuf.length === 0) return;
    segments.push({ kind: "prose", text: proseBuf.join("\n") });
    proseBuf = [];
  };

  for (const line of lines) {
    if (!activeFence) {
      const open = /^\s*(`{3,}|~{3,})/.exec(line);
      if (open?.[1]) {
        flushProse();
        activeFence = { char: open[1][0]!, length: open[1].length };
        codeBuf = [line];
        continue;
      }
      proseBuf.push(line);
    } else {
      codeBuf.push(line);
      const closeRe = new RegExp(
        `^\\s*${activeFence.char}{${activeFence.length},}\\s*$`,
      );
      if (closeRe.test(line)) {
        segments.push({ kind: "code", text: codeBuf.join("\n") });
        codeBuf = [];
        activeFence = null;
      }
    }
  }
  if (codeBuf.length > 0) {
    segments.push({ kind: "code", text: codeBuf.join("\n") });
  }
  flushProse();

  const out: string[] = [];
  let lastProseTrimmed: string | null = null;

  for (const seg of segments) {
    if (seg.kind === "code") {
      // Never alter or deduplicate fenced code blocks; reset prose adjacency across code blocks.
      lastProseTrimmed = null;
      out.push(seg.text);
      continue;
    }
    const paragraphs = seg.text.split(/\n{2,}/);
    const deduped: string[] = [];
    for (const para of paragraphs) {
      const trimmed = para.trim();
      if (!trimmed) continue;
      if (lastProseTrimmed !== null && lastProseTrimmed === trimmed) {
        continue;
      }
      lastProseTrimmed = trimmed;
      deduped.push(para);
    }
    if (deduped.length > 0) {
      out.push(deduped.join("\n\n"));
    }
  }

  return out.join("\n\n");
}

function extractToolMetadata(
  messages: readonly Message[],
): Map<string, { name: string; filePath?: string }> {
  const map = new Map<string, { name: string; filePath?: string }>();
  for (const m of messages) {
    const calls = (
      m as {
        toolCalls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: string };
        }>;
      }
    ).toolCalls;
    if (!Array.isArray(calls)) continue;
    for (const call of calls) {
      if (!call?.id) continue;
      const name = call.function?.name ?? "tool";
      let filePath: string | undefined;
      if (typeof call.function?.arguments === "string") {
        try {
          const parsed = JSON.parse(call.function.arguments) as Record<
            string,
            unknown
          >;
          const candidate = parsed.file_path ?? parsed.filePath ?? parsed.path;
          if (typeof candidate === "string" && candidate.trim().length > 0) {
            filePath = candidate.trim();
          }
        } catch {
          // ignore non-JSON arguments
        }
      }
      map.set(call.id, { name, filePath });
    }
  }
  return map;
}

/**
 * Prune old large tool outputs from the model-bound payload (Hermes v1.0.0 #156455/#157395/#165634)
 * while keeping stored conversation history completely intact. Preserves tool name, failure
 * exitCode, and `file_path` (e.g. `skill_view`) inside a compact marker.
 */
export function pruneOldToolOutputs(
  messages: readonly Message[],
  options?: {
    keepRecentToolResults?: number;
    minChars?: number;
    /**
     * Anchored prune boundary (#799): when set to a message id, only tool outputs at or before
     * that message are pruned so everything after the boundary stays byte-for-byte identical
     * across turns for provider prompt caching. When `null`, pruning is skipped cleanly.
     */
    pruneUpToId?: string | null;
  },
): {
  messages: Message[];
  prunedCount: number;
  savedChars: number;
  pruneBoundaryId: string | null;
} {
  if (options?.pruneUpToId === null) {
    return {
      messages: messages as Message[],
      prunedCount: 0,
      savedChars: 0,
      pruneBoundaryId: null,
    };
  }
  const hasAnchor = typeof options?.pruneUpToId === "string";
  const anchorIdx = hasAnchor
    ? messages.findIndex((m) => m.id === options?.pruneUpToId)
    : -1;
  if (hasAnchor && anchorIdx < 0) {
    return {
      messages: messages as Message[],
      prunedCount: 0,
      savedChars: 0,
      pruneBoundaryId: null,
    };
  }

  const keepRecent =
    options?.keepRecentToolResults ?? DEFAULT_KEEP_RECENT_TOOL_RESULTS;
  const minChars = options?.minChars ?? DEFAULT_TOOL_PRUNE_MIN_CHARS;
  const toolIndices: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i]?.role === "tool") toolIndices.push(i);
  }
  const protectedStart = Math.max(0, toolIndices.length - keepRecent);
  const protectedIndices = new Set(toolIndices.slice(protectedStart));
  const toolMeta = extractToolMetadata(messages);

  let prunedCount = 0;
  let savedChars = 0;
  let lastPrunedId: string | null = null;
  const output: Message[] = messages.map((msg, idx) => {
    if (hasAnchor && idx > anchorIdx) {
      return msg;
    }
    if (msg.role === "assistant" && typeof msg.content === "string") {
      // Only normalize assistant messages with tool calls in the middle (#252).
      const hasToolCalls =
        Array.isArray((msg as { toolCalls?: unknown[] }).toolCalls) &&
        ((msg as { toolCalls?: unknown[] }).toolCalls?.length ?? 0) > 0;
      const adjacentToTool =
        messages[idx - 1]?.role === "tool" ||
        messages[idx + 1]?.role === "tool";
      if (!hasToolCalls && !adjacentToTool) {
        return msg;
      }
      const cleaned = normalizeMultilineAssistantText(msg.content);
      return cleaned === msg.content ? msg : { ...msg, content: cleaned };
    }
    if (msg.role !== "tool" || (!hasAnchor && protectedIndices.has(idx))) {
      return msg;
    }
    const raw = messageText(msg);
    if (raw.length < minChars) {
      return msg;
    }
    const toolCallId = (msg as { toolCallId?: string }).toolCallId;
    const meta = toolCallId ? toolMeta.get(toolCallId) : undefined;
    const toolName = meta?.name ?? "tool";
    const exitMatch = raw.match(/exit(?:_|\s*)?code\s*[:=]\s*(-?\d+)/i);
    const parts: string[] = [
      `[tool output pruned: ${toolName}, ${raw.length} chars]`,
    ];
    if (exitMatch?.[1]) {
      parts.push(`exitCode=${exitMatch[1]}`);
    }
    if (meta?.filePath) {
      parts.push(`file_path=${meta.filePath}`);
    }
    const replacement = parts.join(" ");
    prunedCount += 1;
    savedChars += Math.max(0, raw.length - replacement.length);
    if (typeof msg.id === "string" && msg.id.length > 0) {
      lastPrunedId = msg.id;
    }
    return { ...msg, content: replacement };
  });

  return {
    messages: output,
    prunedCount,
    savedChars,
    pruneBoundaryId: hasAnchor ? (options?.pruneUpToId ?? null) : lastPrunedId,
  };
}

/**
 * Run compaction with Hermes v1.0.0 resilience guards (#252):
 * - Never commits a static fallback when all summary routes fail (HTTP 500); backs off instead.
 * - Recalibrates context estimate from provider `prompt_tokens` and stops after 1 ineffective
 *   compaction attempt (`would_grow` / `blocked:ineffective`).
 */
export async function runResilientCompaction(params: {
  messages: readonly Message[];
  previousState: CompactionState | null;
  summarizeRoutes: readonly CompactionSummaryRoute[];
  retryState?: CompactionRetryState;
  localEstimateTokens?: number;
  providerPromptTokens?: number;
  keepTail?: number;
  instructions?: string;
  nowMs?: number;
}): Promise<ResilientCompactionResult> {
  const nowMs = params.nowMs ?? Date.now();
  const prevRetry: CompactionRetryState = {
    ...(params.retryState ?? INITIAL_COMPACTION_RETRY_STATE),
  };

  if (prevRetry.nextRetryAtMs > nowMs) {
    return {
      committed: false,
      state: params.previousState,
      reason: "backoff_active",
      retryState: prevRetry,
      routeUsed: null,
    };
  }

  const boundary = selectCompactionBoundary(
    params.messages,
    params.keepTail ?? 4,
  );
  if (!boundary.boundaryMessageId || boundary.covered.length === 0) {
    return {
      committed: false,
      state: params.previousState,
      reason: "nothing_to_compact",
      retryState: prevRetry,
      routeUsed: null,
    };
  }

  let calibrationFactor = prevRetry.calibrationFactor;
  if (
    typeof params.localEstimateTokens === "number" &&
    typeof params.providerPromptTokens === "number"
  ) {
    const cal = recalibrateContextEstimate({
      localEstimate: params.localEstimateTokens,
      providerPromptTokens: params.providerPromptTokens,
    });
    calibrationFactor = cal.factor;
  }

  const prompt = buildCompactionPrompt({
    coveredMessages: boundary.covered,
    previousSummary: params.previousState?.summary ?? null,
    instructions: params.instructions,
  });

  let summaryText: string | null = null;
  let routeUsed: string | null = null;
  for (const route of params.summarizeRoutes) {
    try {
      const candidate = (await route.summarize(prompt)).trim();
      if (candidate.length > 0) {
        summaryText = candidate;
        routeUsed = route.name;
        break;
      }
    } catch {
      // Try next route; never commit a static fallback if all routes fail.
    }
  }

  if (!summaryText) {
    const failures = prevRetry.consecutiveFailures + 1;
    const backoff = nextCompactionBackoffMs(failures);
    return {
      committed: false,
      state: params.previousState,
      reason: "summary_routes_failed",
      retryState: {
        ...prevRetry,
        consecutiveFailures: failures,
        nextRetryAtMs: nowMs + backoff,
        calibrationFactor,
        blockedReason: "summary_routes_failed",
      },
      routeUsed: null,
    };
  }

  const coveredTokens = boundary.covered.reduce(
    (sum, m) => sum + estimateTokensRough(messageText(m)),
    0,
  );
  const summaryTokens = estimateTokensRough(summaryText);
  const progress = evaluateCompactionProgress({
    beforeTokens: coveredTokens,
    afterTokens: summaryTokens,
    ineffectiveAttempts: prevRetry.ineffectiveAttempts,
  });

  if (!progress.effective) {
    const failures = prevRetry.consecutiveFailures + 1;
    const backoff = nextCompactionBackoffMs(failures);
    return {
      committed: false,
      state: params.previousState,
      reason:
        progress.reason === "would_grow" ? "would_grow" : "blocked:ineffective",
      retryState: {
        ...prevRetry,
        consecutiveFailures: failures,
        ineffectiveAttempts: progress.ineffectiveAttempts,
        nextRetryAtMs: nowMs + backoff,
        calibrationFactor,
        blockedReason: progress.reason,
      },
      routeUsed,
    };
  }

  return {
    committed: true,
    state: {
      summary: summaryText,
      boundaryMessageId: boundary.boundaryMessageId,
    },
    reason: "ok",
    retryState: {
      consecutiveFailures: 0,
      nextRetryAtMs: 0,
      ineffectiveAttempts: 0,
      calibrationFactor,
      blockedReason: null,
    },
    routeUsed,
  };
}
