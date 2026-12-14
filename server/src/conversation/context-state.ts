/**
 * #760 — Conversation context window, per-conversation limit (route & `/context` command),
 * usage breakdown by type, and `STATE.md` update before any compaction (automatic or manual).
 *
 * CEO Decision (07/12):
 * - Before ANY compaction (automatic near the limit or manual "Compactar agora"), the agent
 *   updates the conversation's state file (`STATE.md`, one per conversation, stored with the
 *   agent, short and always in the 4-section format: `Objetivo`, `Decisões`, `Falta`,
 *   `Arquivos em uso`).
 * - Only AFTER `STATE.md` is updated does compaction run, and `STATE.md` returns to the context
 *   immediately after the summary/omission marker (`openbot:history-omitted`).
 * - Events emitted for the UI in order: `saving_state`, `compacting`, `compacted`.
 * - Engines with their own compaction (`claude-code`, `codex`): send first the instruction to
 *   update `STATE.md` and second the engine's native compaction command (`/compact`); their
 *   context window is read-only on the screen with the notice that the provider summarizes
 *   automatically.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import type { Message } from "@ag-ui/core";
import {
  type CompactionPhase,
  type ConversationCompactionEvent,
  type ConversationContextUsage,
  defaultConversationWindow,
  HIGH_WATERMARK_SHARE,
  LOW_WATERMARK_SHARE,
} from "../../../shared/conversation-logic";
import {
  type ChannelEventHub,
  deliverConversationLogicEvent,
} from "../channels/events";
import {
  CONVERSATION_STATE_MESSAGE_ID,
  estimateMessagesTokens,
  fitHistoryForModel,
  messageTokens,
  OMITTED_HISTORY_MESSAGE_ID,
  resolveContextBudget,
} from "./context-fit";
import {
  applyCompactionWindow,
  type CompactionRetryState,
  type CompactionState,
  type CompactionSummaryRoute,
  INITIAL_COMPACTION_RETRY_STATE,
  pruneOldToolOutputs,
  runResilientCompaction,
} from "./hermes-compaction";

export { CONVERSATION_STATE_MESSAGE_ID };

export const COMPACTION_DEFERRED_NOTICE =
  "Compactação adiada — o provedor não respondeu. O histórico foi mantido intacto.";

export const PROVIDER_MANAGED_ENGINES = new Set([
  "claude-code",
  "claude-agent-sdk",
  "codex",
]);

export const PROVIDER_COMPACTION_NOTICE =
  "O provedor gerencia a janela de contexto e resume automaticamente a conversa neste motor.";

export const STATE_UPDATE_INSTRUCTION_FOR_ENGINE = [
  "Antes de compactar a conversa, atualize o arquivo de estado `STATE.md` desta conversa (curto, objetivo e sem código longo) exatamente com as quatro seções abaixo:",
  "## Objetivo",
  "## Decisões",
  "## Falta",
  "## Arquivos em uso",
].join("\n");

export class ContextLimitValidationError extends Error {
  readonly status: 400 | 409;
  readonly code:
    | "invalid_context_limit"
    | "context_window_read_only"
    | "invalid_identifier";
  override name = "ContextLimitValidationError";
  constructor(
    message: string,
    code:
      | "invalid_context_limit"
      | "context_window_read_only"
      | "invalid_identifier" = "invalid_context_limit",
    status: 400 | 409 = 400,
  ) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export type StateSectionInput = {
  objetivo?: string;
  decisoes?: string | readonly string[];
  falta?: string | readonly string[];
  arquivosEmUso?: string | readonly string[];
};

function normalizeSectionBody(
  value: string | readonly string[] | undefined,
  fallback: string,
): string {
  if (Array.isArray(value)) {
    const items = value
      .map((item) => String(item ?? "").trim())
      .filter(Boolean);
    return items.length > 0
      ? items
          .map((item) => (item.startsWith("-") ? item : `- ${item}`))
          .join("\n")
      : fallback;
  }
  if (typeof value === "string" && value.trim()) {
    return value.trim().slice(0, 1_200);
  }
  return fallback;
}

/**
 * Formats a `STATE.md` document in the mandatory 4-section layout (#760).
 */
export function formatConversationStateMarkdown(
  sections: StateSectionInput,
): string {
  return [
    "# STATE.md",
    "",
    "## Objetivo",
    normalizeSectionBody(
      sections.objetivo,
      "Objetivo principal da conversa em andamento.",
    ),
    "",
    "## Decisões",
    normalizeSectionBody(
      sections.decisoes,
      "- Nenhuma decisão registrada ainda.",
    ),
    "",
    "## Falta",
    normalizeSectionBody(
      sections.falta,
      "- Continuar o atendimento da solicitação atual.",
    ),
    "",
    "## Arquivos em uso",
    normalizeSectionBody(
      sections.arquivosEmUso,
      "- Nenhum arquivo em uso no momento.",
    ),
  ].join("\n");
}

export const formatStateMarkdown = formatConversationStateMarkdown;

/**
 * Validates that a `STATE.md` string contains all four required headings (#760).
 */
export function isValidConversationStateMarkdown(markdown: string): boolean {
  if (typeof markdown !== "string" || !markdown.trim()) return false;
  return (
    /^##\s+Objetivo\b/m.test(markdown) &&
    /^##\s+Decisões\b/m.test(markdown) &&
    /^##\s+Falta\b/m.test(markdown) &&
    /^##\s+Arquivos em uso\b/m.test(markdown)
  );
}

/**
 * Synthesizes a structured `STATE.md` from recent conversation messages when the agent does not
 * supply a custom generator callback.
 */
export function synthesizeConversationStateFromMessages(
  messages: readonly Message[],
): string {
  const userMessages = messages.filter((m) => m.role === "user");
  const assistantMessages = messages.filter((m) => m.role === "assistant");
  const firstUser = String(userMessages[0]?.content ?? "").trim();
  const latestUser = String(userMessages.at(-1)?.content ?? "").trim();
  const latestAssistant = String(
    assistantMessages.at(-1)?.content ?? "",
  ).trim();

  const fileMatches = new Set<string>();
  for (const msg of messages.slice(-20)) {
    const text =
      typeof msg.content === "string"
        ? msg.content
        : JSON.stringify(msg.content ?? "");
    const matches =
      text.match(/(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]+/g) ?? [];
    for (const file of matches) {
      fileMatches.add(file);
      if (fileMatches.size >= 8) break;
    }
  }

  return formatConversationStateMarkdown({
    objetivo: firstUser
      ? firstUser.slice(0, 300)
      : "Concluir a tarefa solicitada nesta conversa.",
    decisoes: latestAssistant
      ? `- ${latestAssistant.slice(0, 300)}`
      : "- Mantido o plano acordado com a pessoa.",
    falta:
      latestUser && latestUser !== firstUser
        ? `- Atender ao pedido mais recente: ${latestUser.slice(0, 260)}`
        : "- Finalizar os próximos passos pendentes da conversa.",
    arquivosEmUso:
      fileMatches.size > 0
        ? [...fileMatches].map((f) => `- ${f}`).join("\n")
        : "- Nenhum arquivo listado.",
  });
}

/**
 * Parses a chat command that limits or resets the conversation's context window (#760).
 * Supported forms:
 * - `/context 120k`, `/context 120000`, `/contexto 80k`
 * - `/context reset`, `/context default`, `/context padrao`, `/contexto padrão`
 */
export function parseContextLimitCommand(
  text: string,
):
  | { matched: false }
  | { matched: true; action: "set"; limitTokens: number }
  | { matched: true; action: "reset"; limitTokens: null }
  | { matched: true; action: "full"; limitTokens: null }
  | { matched: true; action: "invalid"; error: string } {
  const trimmed = text.trim();
  const match = /^\/(?:context|contexto)(?:\s+(.*))?$/i.exec(trimmed);
  if (!match) return { matched: false };

  const arg = (match[1] ?? "").trim().toLowerCase();
  if (!arg) {
    return {
      matched: true,
      action: "invalid",
      error:
        "Informe um limite em tokens (ex.: `/context 120k`), `/context full` para a janela completa do modelo ou `/context reset` para voltar ao padrão.",
    };
  }
  if (
    arg === "reset" ||
    arg === "default" ||
    arg === "padrao" ||
    arg === "padrão" ||
    arg === "off" ||
    arg === "auto"
  ) {
    return { matched: true, action: "reset", limitTokens: null };
  }
  if (
    arg === "full" ||
    arg === "max" ||
    arg === "completa" ||
    arg === "cheia" ||
    arg === "toda"
  ) {
    return { matched: true, action: "full", limitTokens: null };
  }

  const numMatch = /^(\d+(?:[.,]\d+)?)\s*(k|m)?$/i.exec(arg);
  if (!numMatch) {
    return {
      matched: true,
      action: "invalid",
      error:
        "Formato inválido. Use um número de tokens como `/context 100k`, `/context 200000`, `/context full` ou `/context reset`.",
    };
  }
  const value = Number.parseFloat((numMatch[1] ?? "0").replace(",", "."));
  const unit = (numMatch[2] ?? "").toLowerCase();
  const multiplier = unit === "m" ? 1_000_000 : unit === "k" ? 1_000 : 1;
  const tokens = Math.round(value * multiplier);
  if (!Number.isFinite(tokens) || tokens < 16_384 || tokens > 2_000_000) {
    return {
      matched: true,
      action: "invalid",
      error:
        "O limite de contexto da conversa deve ficar entre 16.384 e 2.000.000 tokens.",
    };
  }
  return { matched: true, action: "set", limitTokens: tokens };
}

export function parseContextChatCommand(
  text: string,
):
  | { kind: "set"; tokens: number }
  | { kind: "reset" }
  | { kind: "full" }
  | null {
  const parsed = parseContextLimitCommand(text);
  if (!parsed.matched) return null;
  if (parsed.action === "set")
    return { kind: "set", tokens: parsed.limitTokens };
  if (parsed.action === "reset") return { kind: "reset" };
  if (parsed.action === "full") return { kind: "full" };
  throw new ContextLimitValidationError(
    parsed.error,
    "invalid_context_limit",
    400,
  );
}

function estimateTextTokens(text: string | undefined): number {
  if (!text?.trim()) return 0;
  return messageTokens({ id: "t", role: "system", content: text } as Message);
}

/**
 * Computes the conversation's context usage breakdown (`instructions`, `tools`, `memory`,
 * `messages`, `files`) and window limits (#760).
 */
export function computeConversationContextUsage(input: {
  threadId: string;
  agentId?: string;
  botId?: string;
  model?: string;
  provider?: string;
  engine?: string | null;
  modelContextWindow?: number;
  modelDefaultWindowTokens?: number;
  maxOutputTokens?: number;
  conversationLimitTokens?: number | null;
  messages?: readonly Message[];
  instructionsTokens?: number | null;
  toolsTokens?: number | null;
  memoryTokens?: number | null;
  filesTokens?: number | null;
  messagesTokens?: number;
  instructionsText?: string;
  toolsText?: string;
  memoryText?: string;
  filesText?: string;
}): ConversationContextUsage & {
  modelDefaultWindowTokens: number;
  customLimitTokens: number | null;
  readOnlyReason: string | null;
} {
  const agentId = input.agentId ?? input.botId ?? "default";
  const model = input.model ?? "claude-opus-4-6";
  const budget = resolveContextBudget(input.provider, model, undefined);
  const modelWindowTokens =
    input.modelDefaultWindowTokens ??
    input.modelContextWindow ??
    budget.contextWindow;
  const providerManagedCompaction = PROVIDER_MANAGED_ENGINES.has(
    (input.engine ?? "").toLowerCase(),
  );
  const readOnlyWindow = providerManagedCompaction;
  const conversationLimitTokens =
    !readOnlyWindow &&
    typeof input.conversationLimitTokens === "number" &&
    Number.isFinite(input.conversationLimitTokens) &&
    input.conversationLimitTokens > 0
      ? Math.min(modelWindowTokens, Math.trunc(input.conversationLimitTokens))
      : null;
  const defaultWindow = defaultConversationWindow(
    modelWindowTokens,
    providerManagedCompaction,
  );
  const windowTokens = conversationLimitTokens ?? defaultWindow;
  const maxOutputTokens = Math.min(
    input.maxOutputTokens ?? budget.maxOutputTokens,
    Math.floor(windowTokens * 0.25),
  );
  const usable = Math.max(1, windowTokens - maxOutputTokens);

  let hasInstructions =
    typeof input.instructionsTokens === "number" ||
    input.instructionsText !== undefined;
  const hasTools =
    typeof input.toolsTokens === "number" || input.toolsText !== undefined;
  let hasMemory =
    typeof input.memoryTokens === "number" || input.memoryText !== undefined;
  let hasFiles =
    typeof input.filesTokens === "number" || input.filesText !== undefined;

  let instructions =
    Math.max(0, input.instructionsTokens ?? 0) +
    estimateTextTokens(input.instructionsText);
  const tools =
    Math.max(0, input.toolsTokens ?? 0) + estimateTextTokens(input.toolsText);
  let memory =
    Math.max(0, input.memoryTokens ?? 0) + estimateTextTokens(input.memoryText);
  let files =
    Math.max(0, input.filesTokens ?? 0) + estimateTextTokens(input.filesText);
  let messagesCount = Math.max(0, input.messagesTokens ?? 0);

  for (const msg of input.messages ?? []) {
    const cost = messageTokens(msg);
    if (msg.role === "system") {
      const id = String(msg.id ?? "");
      if (id.includes("memory") || id === CONVERSATION_STATE_MESSAGE_ID) {
        hasMemory = true;
        memory += cost;
      } else if (id.includes("file") || id.includes("attachment")) {
        hasFiles = true;
        files += cost;
      } else {
        hasInstructions = true;
        instructions += cost;
      }
    } else {
      const contentStr =
        typeof msg.content === "string"
          ? msg.content
          : JSON.stringify(msg.content ?? "");
      if (contentStr.includes("[file]") || contentStr.includes("[image]")) {
        hasFiles = true;
        files += cost;
      } else {
        messagesCount += cost;
      }
    }
  }

  const instructionsValue = hasInstructions ? instructions : null;
  const toolsValue = hasTools ? tools : null;
  const memoryValue = hasMemory ? memory : null;
  const filesValue = hasFiles ? files : null;
  const totalTokens =
    (instructionsValue ?? 0) +
    (toolsValue ?? 0) +
    (memoryValue ?? 0) +
    messagesCount +
    (filesValue ?? 0);
  const freeTokens = Math.max(0, windowTokens - totalTokens);
  const notice = providerManagedCompaction ? PROVIDER_COMPACTION_NOTICE : null;

  return {
    threadId: input.threadId,
    agentId,
    model,
    provider: input.provider ?? "anthropic",
    totalTokens,
    windowTokens,
    modelWindowTokens,
    modelDefaultWindowTokens: modelWindowTokens,
    conversationLimitTokens,
    customLimitTokens: conversationLimitTokens,
    freeTokens,
    lowWatermarkTokens: Math.floor(usable * LOW_WATERMARK_SHARE),
    highWatermarkTokens: Math.floor(usable * HIGH_WATERMARK_SHARE),
    usageByType: {
      instructions: instructionsValue,
      tools: toolsValue,
      memory: memoryValue,
      messages: messagesCount,
      files: filesValue,
    },
    providerManagedCompaction,
    readOnlyWindow,
    providerCompactionNotice: notice,
    readOnlyReason: notice,
  };
}

const SAFE_IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;

export function isSafeConversationIdentifier(value: string): boolean {
  if (
    !value ||
    value.includes("..") ||
    value.includes("/") ||
    value.includes("\\") ||
    value.includes("\0")
  ) {
    return false;
  }
  return SAFE_IDENTIFIER_RE.test(value);
}

function assertSafeIdentifier(value: string, label: string): string {
  if (!isSafeConversationIdentifier(value)) {
    throw new ContextLimitValidationError(
      `Identificador inválido para ${label}.`,
      "invalid_identifier",
      400,
    );
  }
  return value;
}

/**
 * Merges a previous STATE.md with freshly synthesized sections so accumulated decisions survive
 * automatic compaction (P2-7).
 */
export function mergeConversationStateMarkdown(
  previousMarkdown: string | null,
  nextMarkdown: string,
): string {
  if (
    !previousMarkdown ||
    !isValidConversationStateMarkdown(previousMarkdown)
  ) {
    return nextMarkdown;
  }
  const parseSections = (md: string) => {
    const map = new Map<string, string[]>();
    let current = "";
    for (const line of md.split(/\r?\n/)) {
      const m = /^##\s+(.+?)\s*$/.exec(line);
      if (m) {
        current = m[1] ?? "";
        if (!map.has(current)) map.set(current, []);
        continue;
      }
      if (current && line.trim()) {
        map.get(current)?.push(line.trim());
      }
    }
    return map;
  };
  const prev = parseSections(previousMarkdown);
  const next = parseSections(nextMarkdown);
  const headings = ["Objetivo", "Decisões", "Falta", "Arquivos em uso"];
  const blocks: string[] = [];
  for (const heading of headings) {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const line of [
      ...(prev.get(heading) ?? []),
      ...(next.get(heading) ?? []),
    ]) {
      const norm = line.replace(/^-\s*/, "").trim();
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      merged.push(line);
    }
    blocks.push(`## ${heading}\n${merged.join("\n") || "- (sem itens)"}`);
  }
  return blocks.join("\n\n");
}

function stateKey(agentId: string, threadId: string): string {
  return `${agentId}::${threadId}`;
}

export function createConversationContextService(options?: {
  database?: {
    // biome-ignore lint/suspicious/noExplicitAny: works with Drizzle database or any SQL executor
    execute: (query: any) => Promise<any>;
  };
  workspaceRoot?: string;
  channelEvents?: ChannelEventHub;
  /**
   * The conversation behind a thread: its channel and the people in it (#760).
   *
   * A run knows its thread but not always the channel around it. When the caller has not supplied
   * `channelId`/`memberIds`, this is what lets `saving_state`, `compacting` and `compacted` reach
   * the same event stream the rest of the conversation uses instead of being emitted into nothing.
   */
  resolveChannelForThread?: (
    threadId: string,
  ) =>
    | Promise<{ channelId: string; memberIds: readonly string[] } | null>
    | { channelId: string; memberIds: readonly string[] }
    | null;
  onCompactionEvent?: (
    event: ConversationCompactionEvent & { state: CompactionPhase },
  ) => void;
  updateStateBeforeCompact?: (input: {
    threadId: string;
    agentId: string;
    messages: readonly Message[];
    previousState: string | null;
  }) => Promise<string> | string;
  /** Optional LLM summary routes wired into `runResilientCompaction` (#252). */
  summarizeRoutes?: readonly CompactionSummaryRoute[];
}) {
  const limitsByThread = new Map<string, number>();
  const statesByConversation = new Map<
    string,
    { path: string; markdown: string; updatedAt: string }
  >();
  const hysteresisAnchors = new Map<string, string>();
  const pruneBoundaries = new Map<string, string>();
  const lastCompactTurnByConv = new Map<
    string,
    { messageCount: number; afterTokens: number }
  >();
  const lastTurnUsageByConv = new Map<
    string,
    {
      provider?: string;
      model?: string;
      modelWindowTokens: number;
      maxOutputTokens?: number;
      instructionsTokens: number | null;
      toolsTokens: number | null;
      memoryTokens: number | null;
      filesTokens: number | null;
      messagesTokens: number;
    }
  >();
  const lastTurnUsageByThread = new Map<
    string,
    {
      provider?: string;
      model?: string;
      modelWindowTokens: number;
      maxOutputTokens?: number;
      instructionsTokens: number | null;
      toolsTokens: number | null;
      memoryTokens: number | null;
      filesTokens: number | null;
      messagesTokens: number;
    }
  >();
  const retryStateByConv = new Map<string, CompactionRetryState>();
  const compactionStateByConv = new Map<string, CompactionState>();
  const emittedEvents: Array<
    ConversationCompactionEvent & { state: CompactionPhase }
  > = [];
  /** Serialises the deliveries that had to look up their channel, so phases keep their order. */
  let deliveryChain: Promise<void> = Promise.resolve();

  function resolveDiskStatePath(agentId: string, threadId: string): string {
    const safeAgent = assertSafeIdentifier(agentId, "botId");
    const safeThread = assertSafeIdentifier(threadId, "threadId");
    const rel = `agents/${safeAgent}/conversations/${safeThread}/STATE.md`;
    if (!options?.workspaceRoot) return rel;
    const baseDir = resolve(
      options.workspaceRoot,
      "agents",
      safeAgent,
      "conversations",
    );
    const fullPath = resolve(options.workspaceRoot, rel);
    if (!fullPath.startsWith(baseDir + sep)) {
      throw new ContextLimitValidationError(
        "Caminho de estado fora da pasta permitida.",
        "invalid_identifier",
        400,
      );
    }
    return fullPath;
  }

  function persistToDatabase(
    threadId: string,
    agentId: string,
    critical = false,
  ): Promise<void> {
    if (!options?.database) return Promise.resolve();
    const key = stateKey(agentId, threadId);
    const customLimit = limitsByThread.get(threadId) ?? null;
    const state = statesByConversation.get(key) ?? null;
    const anchor = hysteresisAnchors.get(key) ?? null;
    const nowIso = new Date().toISOString();
    return options.database
      .execute({
        text: `
          INSERT INTO conversation_context_settings (
            thread_id, bot_id, custom_limit_tokens, state_path, state_markdown,
            hysteresis_anchor_id, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT (thread_id, bot_id) DO UPDATE SET
            custom_limit_tokens = EXCLUDED.custom_limit_tokens,
            state_path = COALESCE(EXCLUDED.state_path, conversation_context_settings.state_path),
            state_markdown = COALESCE(EXCLUDED.state_markdown, conversation_context_settings.state_markdown),
            hysteresis_anchor_id = COALESCE(EXCLUDED.hysteresis_anchor_id, conversation_context_settings.hysteresis_anchor_id),
            updated_at = EXCLUDED.updated_at
        `,
        values: [
          threadId,
          agentId,
          customLimit !== null ? String(customLimit) : null,
          state?.path ?? null,
          state?.markdown ?? null,
          anchor,
          nowIso,
        ],
      })
      .then(() => undefined)
      .catch((error) => {
        // A limit or STATE.md that was not written must fail the route that made the decision;
        // an automatic compaction only logs, because it is already inside the running turn.
        console.error(
          JSON.stringify({
            type: "conversation_context_persist_failed",
            threadId,
            agentId,
            error: error instanceof Error ? error.name : "unknown",
          }),
        );
        if (critical)
          throw new Error("Could not save the conversation context state.");
      });
  }

  function emit(
    phase: CompactionPhase,
    input: {
      threadId: string;
      agentId: string;
      channelId?: string | null;
      memberIds?: readonly string[];
      omittedMessages?: number;
      beforeTokens?: number;
      afterTokens?: number;
      stateMarkdown?: string;
      providerManaged?: boolean;
    },
  ) {
    const event = {
      type: "conversation.compaction" as const,
      phase,
      state: phase,
      ...input,
    };
    emittedEvents.push(event);
    options?.onCompactionEvent?.(event);
    const memberIds = input.memberIds ? [...input.memberIds] : [];
    if (memberIds.length > 0) {
      deliverConversationLogicEvent(options?.channelEvents, {
        channelId: input.channelId || input.threadId,
        threadId: input.threadId,
        memberIds,
        compaction: event,
      });
    } else if (options?.channelEvents && options.resolveChannelForThread) {
      const resolveChannel = options.resolveChannelForThread;
      deliveryChain = deliveryChain
        .then(async () => {
          const channel = await resolveChannel(input.threadId);
          if (!channel || channel.memberIds.length === 0) return;
          deliverConversationLogicEvent(options.channelEvents, {
            channelId: channel.channelId,
            threadId: input.threadId,
            memberIds: [...channel.memberIds],
            compaction: event,
          });
        })
        .catch((error) => {
          console.error(
            JSON.stringify({
              type: "conversation_compaction_event_failed",
              threadId: input.threadId,
              error: error instanceof Error ? error.name : "unknown",
            }),
          );
        });
    }
    return event;
  }

  function writeStateRecord(
    agentId: string,
    threadId: string,
    markdown: string,
  ): { path: string; markdown: string; updatedAt: string } {
    const key = stateKey(agentId, threadId);
    const diskPath = resolveDiskStatePath(agentId, threadId);
    if (options?.workspaceRoot) {
      try {
        mkdirSync(dirname(diskPath), { recursive: true });
        writeFileSync(diskPath, markdown, "utf8");
      } catch {
        // Ignore disk errors in read-only sandboxes; in-memory and DB still hold the state.
      }
    }
    const record = {
      path: diskPath,
      markdown,
      updatedAt: new Date().toISOString(),
    };
    statesByConversation.set(key, record);
    persistToDatabase(threadId, agentId);
    return record;
  }

  function readStateRecord(
    agentId: string,
    threadId: string,
  ): { path: string; markdown: string; updatedAt: string } | null {
    const key = stateKey(agentId, threadId);
    const existing = statesByConversation.get(key);
    if (existing) return existing;
    if (options?.workspaceRoot) {
      const diskPath = resolveDiskStatePath(agentId, threadId);
      try {
        if (existsSync(diskPath)) {
          const markdown = readFileSync(diskPath, "utf8");
          if (isValidConversationStateMarkdown(markdown)) {
            const loaded = {
              path: diskPath,
              markdown,
              updatedAt: new Date().toISOString(),
            };
            statesByConversation.set(key, loaded);
            return loaded;
          }
        }
      } catch {
        // Fall through
      }
    }
    return null;
  }

  async function ensureUpdatedStateFile(input: {
    threadId: string;
    agentId: string;
    messages: readonly Message[];
    stateInput?: StateSectionInput;
  }): Promise<{ path: string; markdown: string; updatedAt: string }> {
    if (input.stateInput) {
      const formatted = formatConversationStateMarkdown(input.stateInput);
      return writeStateRecord(input.agentId, input.threadId, formatted);
    }
    const previousState =
      readStateRecord(input.agentId, input.threadId)?.markdown ?? null;
    const raw = options?.updateStateBeforeCompact
      ? await options.updateStateBeforeCompact({
          threadId: input.threadId,
          agentId: input.agentId,
          messages: input.messages,
          previousState,
        })
      : synthesizeConversationStateFromMessages(input.messages);
    const normalized = isValidConversationStateMarkdown(raw)
      ? raw.trim()
      : synthesizeConversationStateFromMessages(input.messages);
    return writeStateRecord(input.agentId, input.threadId, normalized);
  }

  /** Anti-loop guard brought from thread-context (#760/#761). */
  function checkCompactionLoop(input: {
    threadId: string;
    agentId: string;
    messageCount: number;
    activeWindowTokens: number;
  }): { blocked: boolean; notice?: string } {
    const prev = lastCompactTurnByConv.get(
      stateKey(input.agentId, input.threadId),
    );
    if (!prev) return { blocked: false };
    if (input.messageCount <= prev.messageCount) {
      return {
        blocked: true,
        notice:
          "A conversa acabou de ser compactada. Envie uma nova mensagem antes de compactar novamente.",
      };
    }
    if (
      input.activeWindowTokens > 0 &&
      prev.afterTokens / input.activeWindowTokens >= 0.85
    ) {
      return {
        blocked: true,
        notice:
          "A compactação anterior não liberou espaço suficiente; aumente o limite de contexto antes de compactar novamente.",
      };
    }
    return { blocked: false };
  }

  return {
    events: () => [...emittedEvents],
    checkCompactionLoop,

    async hydrate(): Promise<void> {
      if (!options?.database) return;
      try {
        const rows = (await options.database.execute({
          text: `SELECT * FROM conversation_context_settings`,
          values: [],
        })) as Array<Record<string, unknown>>;
        for (const row of Array.isArray(rows) ? rows : []) {
          const threadId = String(row.thread_id ?? "");
          const agentId = String(row.bot_id ?? row.agent_id ?? "default");
          if (!threadId) continue;
          if (
            row.custom_limit_tokens !== null &&
            row.custom_limit_tokens !== undefined
          ) {
            const limit = Number(row.custom_limit_tokens);
            if (Number.isFinite(limit) && limit > 0) {
              limitsByThread.set(threadId, limit);
            }
          }
          const key = stateKey(agentId, threadId);
          if (
            typeof row.state_markdown === "string" &&
            row.state_markdown.trim()
          ) {
            statesByConversation.set(key, {
              path: row.state_path
                ? String(row.state_path)
                : resolveDiskStatePath(agentId, threadId),
              markdown: row.state_markdown,
              updatedAt:
                row.updated_at instanceof Date
                  ? row.updated_at.toISOString()
                  : String(row.updated_at ?? new Date().toISOString()),
            });
          }
          if (
            typeof row.hysteresis_anchor_id === "string" &&
            row.hysteresis_anchor_id
          ) {
            hysteresisAnchors.set(key, row.hysteresis_anchor_id);
          }
        }
      } catch {
        // Ignore if table not yet migrated in isolated unit test
      }
    },

    getConversationLimit(threadId: string): number | null {
      return limitsByThread.get(threadId) ?? null;
    },

    recordTurnContextUsage(input: {
      threadId: string;
      agentId?: string;
      botId?: string;
      provider?: string;
      model?: string;
      modelWindowTokens?: number;
      maxOutputTokens?: number;
      instructionsText?: string;
      toolsText?: string;
      memoryText?: string;
      filesText?: string;
      messages?: readonly Message[];
    }) {
      const agentId = input.agentId ?? input.botId ?? "default";
      const key = stateKey(agentId, input.threadId);
      const budget = resolveContextBudget(input.provider, input.model ?? "", {
        contextWindow: input.modelWindowTokens,
        maxOutputTokens: input.maxOutputTokens,
      });
      const computed = computeConversationContextUsage({
        threadId: input.threadId,
        agentId,
        provider: input.provider,
        model: input.model,
        modelDefaultWindowTokens: budget.contextWindow,
        maxOutputTokens: budget.maxOutputTokens,
        instructionsText: input.instructionsText,
        toolsText: input.toolsText,
        memoryText: input.memoryText,
        filesText: input.filesText,
        messages: input.messages,
      });
      const snapshot = {
        provider: input.provider,
        model: input.model,
        modelWindowTokens: budget.contextWindow,
        maxOutputTokens: budget.maxOutputTokens,
        instructionsTokens: computed.usageByType.instructions,
        toolsTokens: computed.usageByType.tools,
        memoryTokens: computed.usageByType.memory,
        filesTokens: computed.usageByType.files,
        messagesTokens: computed.usageByType.messages,
      };
      lastTurnUsageByConv.set(key, snapshot);
      lastTurnUsageByThread.set(input.threadId, snapshot);
    },

    getContextUsage(input: {
      threadId: string;
      botId?: string;
      agentId?: string;
      messages?: readonly Message[];
      instructionsText?: string;
      toolsText?: string;
      memoryText?: string;
      filesText?: string;
      provider?: string;
      model?: string;
      modelDefaultWindowTokens?: number;
      maxOutputTokens?: number;
      engine?: string | null;
    }) {
      const agentId = input.agentId ?? input.botId ?? "default";
      const key = stateKey(agentId, input.threadId);
      const snapshot =
        lastTurnUsageByConv.get(key) ??
        lastTurnUsageByThread.get(input.threadId);

      let effectiveMessages = input.messages;
      if (effectiveMessages && effectiveMessages.length > 0) {
        const pruneBoundary = pruneBoundaries.get(key);
        if (pruneBoundary) {
          effectiveMessages = pruneOldToolOutputs(effectiveMessages, {
            pruneUpToId: pruneBoundary,
          }).messages;
        }
        const anchorId = hysteresisAnchors.get(key);
        if (anchorId) {
          const anchorIdx = effectiveMessages.findIndex(
            (msg) => msg.id === anchorId,
          );
          if (anchorIdx > 0) {
            const kept = effectiveMessages.filter(
              (msg, idx) => msg.role === "system" || idx >= anchorIdx,
            );
            const hasState = kept.some(
              (msg) => msg.id === CONVERSATION_STATE_MESSAGE_ID,
            );
            const savedState = !hasState
              ? readStateRecord(agentId, input.threadId)
              : null;
            effectiveMessages = savedState?.markdown
              ? [
                  {
                    id: CONVERSATION_STATE_MESSAGE_ID,
                    role: "system",
                    content: savedState.markdown,
                  } as Message,
                  ...kept,
                ]
              : kept;
          }
        }
      }

      const sameModel =
        snapshot &&
        (!input.model || !snapshot.model || input.model === snapshot.model);

      return computeConversationContextUsage({
        ...input,
        messages:
          effectiveMessages && effectiveMessages.length > 0
            ? effectiveMessages
            : undefined,
        messagesTokens:
          (!effectiveMessages || effectiveMessages.length === 0) && snapshot
            ? snapshot.messagesTokens
            : undefined,
        instructionsTokens:
          input.instructionsText === undefined && snapshot
            ? snapshot.instructionsTokens
            : undefined,
        toolsTokens:
          input.toolsText === undefined && snapshot
            ? snapshot.toolsTokens
            : undefined,
        memoryTokens:
          input.memoryText === undefined && snapshot
            ? snapshot.memoryTokens
            : undefined,
        filesTokens:
          input.filesText === undefined && snapshot
            ? snapshot.filesTokens
            : undefined,
        modelDefaultWindowTokens:
          input.modelDefaultWindowTokens ??
          (sameModel ? snapshot.modelWindowTokens : undefined),
        maxOutputTokens:
          input.maxOutputTokens ??
          (sameModel ? snapshot.maxOutputTokens : undefined),
        conversationLimitTokens: limitsByThread.get(input.threadId) ?? null,
      });
    },

    async setCustomLimit(input: {
      threadId: string;
      agentId?: string;
      customLimitTokens: number | null;
      modelDefaultWindowTokens?: number;
      engine?: string | null;
    }) {
      const readOnly = PROVIDER_MANAGED_ENGINES.has(
        (input.engine ?? "").toLowerCase(),
      );
      if (readOnly) {
        throw new ContextLimitValidationError(
          PROVIDER_COMPACTION_NOTICE,
          "context_window_read_only",
          409,
        );
      }
      const modelWindow = input.modelDefaultWindowTokens ?? 400_000;
      const defaultWindow = defaultConversationWindow(modelWindow, false);
      const previousLimit = limitsByThread.get(input.threadId);
      if (input.customLimitTokens === null) {
        limitsByThread.delete(input.threadId);
      } else {
        if (
          !Number.isFinite(input.customLimitTokens) ||
          input.customLimitTokens < 16_384 ||
          input.customLimitTokens > 2_000_000
        ) {
          throw new ContextLimitValidationError(
            "O limite de contexto da conversa deve ficar entre 16.384 e 2.000.000 tokens.",
            "invalid_context_limit",
            400,
          );
        }
        limitsByThread.set(
          input.threadId,
          Math.min(modelWindow, Math.trunc(input.customLimitTokens)),
        );
      }
      try {
        await persistToDatabase(
          input.threadId,
          input.agentId ?? "default",
          true,
        );
      } catch (error) {
        // P3-2: rollback in-memory limit if persistence fails.
        if (previousLimit === undefined) limitsByThread.delete(input.threadId);
        else limitsByThread.set(input.threadId, previousLimit);
        throw error;
      }
      const custom = limitsByThread.get(input.threadId) ?? null;
      return {
        threadId: input.threadId,
        customLimitTokens: custom,
        conversationLimitTokens: custom,
        windowTokens: custom ?? defaultWindow,
        modelDefaultWindowTokens: modelWindow,
        readOnlyWindow: false,
        providerCompactionNotice: null,
      };
    },

    async applyContextChatCommand(input: {
      threadId: string;
      agentId?: string;
      command: string;
      modelDefaultWindowTokens?: number;
      engine?: string | null;
    }) {
      const parsed = parseContextChatCommand(input.command);
      if (!parsed) {
        throw new ContextLimitValidationError(
          "Comando inválido. Use `/context <tokens>`, `/context full` ou `/context reset`.",
          "invalid_context_limit",
          400,
        );
      }
      const modelWindow = input.modelDefaultWindowTokens ?? 400_000;
      return this.setCustomLimit({
        threadId: input.threadId,
        agentId: input.agentId,
        customLimitTokens:
          parsed.kind === "set"
            ? parsed.tokens
            : parsed.kind === "full"
              ? modelWindow
              : null,
        modelDefaultWindowTokens: input.modelDefaultWindowTokens,
        engine: input.engine,
      });
    },

    readState(threadId: string, botId = "default") {
      return readStateRecord(botId, threadId);
    },

    async saveState(input: {
      threadId: string;
      botId: string;
      sections: StateSectionInput;
    }) {
      const markdown = formatConversationStateMarkdown(input.sections);
      const record = writeStateRecord(input.botId, input.threadId, markdown);
      await persistToDatabase(input.threadId, input.botId, true);
      return record;
    },

    /**
     * Real production automatic compaction path called from `server/src/copilot.ts` (`fitHistory`):
     * - Checks whether the conversation's messages exceed the conversation's `highWatermarkTokens`.
     * - If automatic compaction is triggered, FIRST saves `STATE.md` (`saving_state`), THEN runs
     *   compaction (`compacting`) injecting `STATE.md` right after `openbot:history-omitted`, and
     *   FINALLY emits `compacted`!
     */
    fitHistoryInTurn(input: {
      threadId: string;
      agentId: string;
      messages: Message[];
      provider?: string;
      model?: string;
      contextWindow?: number;
      maxOutputTokens?: number;
      /** Tokens the server adds outside `messages`: instructions, standing role, memory (#760). */
      reservedTokens?: number;
      channelId?: string | null;
      memberIds?: readonly string[];
    }): Message[] {
      const key = stateKey(input.agentId, input.threadId);
      const customLimit = limitsByThread.get(input.threadId) ?? null;
      const budget = resolveContextBudget(input.provider, input.model ?? "", {
        contextWindow: input.contextWindow,
        maxOutputTokens: input.maxOutputTokens,
      });
      const effectiveWindow = customLimit
        ? Math.min(budget.contextWindow, customLimit)
        : defaultConversationWindow(budget.contextWindow);
      const effectiveOutput = Math.min(
        budget.maxOutputTokens,
        Math.floor(effectiveWindow * 0.25),
      );
      const usable = Math.max(1, effectiveWindow - effectiveOutput);
      const highWatermark = Math.floor(usable * HIGH_WATERMARK_SHARE);
      // P1-2 (#760): effective reserve is capped at 25% of the window so 4k never overflows small limits.
      const effectiveWindowForReserve = effectiveWindow;
      const reservedTokens = Math.min(
        Math.max(0, input.reservedTokens ?? 0),
        Math.floor(effectiveWindowForReserve * 0.25),
      );
      const existingAnchor = hysteresisAnchors.get(key) ?? null;
      const existingPruneBoundary = pruneBoundaries.get(key) ?? null;
      const existingState = readStateRecord(input.agentId, input.threadId);
      /*
       * Anchored tool-output pruning (#799): apply only the previously established prune boundary
       * (if any) before measuring so below-watermark turns never rewrite old tool outputs.
       */
      const anchoredForMeasure = existingPruneBoundary
        ? pruneOldToolOutputs(input.messages, {
            pruneUpToId: existingPruneBoundary,
          }).messages
        : input.messages;
      const measureSlice = (source: readonly Message[]) => {
        const anchorIdx = existingAnchor
          ? source.findIndex((message) => message.id === existingAnchor)
          : -1;
        if (anchorIdx > 0) {
          const slice = source.filter(
            (message, index) => message.role === "system" || index >= anchorIdx,
          );
          return estimateMessagesTokens(slice) + reservedTokens + 256;
        }
        return estimateMessagesTokens(source) + reservedTokens;
      };
      /*
       * Measure what the provider will actually receive, with the tokenizer the cut itself uses.
       * After a first cut, only the slice from the anchor is measured, plus a small reserve for the
       * marker and the state message: if it still fits, the cut stands and STATE.md is not
       * rewritten, which is what keeps the prompt prefix — and the provider's cache — stable.
       */
      let activePruneBoundary = existingPruneBoundary;
      let needsCompaction = measureSlice(anchoredForMeasure) > highWatermark;

      // When crossing the high watermark, try advancing anchored tool-output pruning first (#799).
      // If pruning old tool outputs brings the turn back under the high watermark, anchor the new
      // prune boundary and skip full message omission / STATE.md rewrite until the next crossing.
      if (needsCompaction) {
        const freshPrune = pruneOldToolOutputs(input.messages);
        if (
          freshPrune.prunedCount > 0 &&
          freshPrune.pruneBoundaryId &&
          freshPrune.pruneBoundaryId !== existingPruneBoundary
        ) {
          activePruneBoundary = freshPrune.pruneBoundaryId;
          pruneBoundaries.set(key, activePruneBoundary);
          needsCompaction = measureSlice(freshPrune.messages) > highWatermark;
        }
      }

      // Automatic compaction triggers when the next turn still exceeds the high watermark.
      if (needsCompaction) {
        emit("saving_state", {
          threadId: input.threadId,
          agentId: input.agentId,
          channelId: input.channelId,
          memberIds: input.memberIds,
          providerManaged: false,
        });
        const previousMarkdown =
          readStateRecord(input.agentId, input.threadId)?.markdown ?? null;
        const synthesized = mergeConversationStateMarkdown(
          previousMarkdown,
          synthesizeConversationStateFromMessages(input.messages),
        );
        const stateRecord = writeStateRecord(
          input.agentId,
          input.threadId,
          synthesized,
        );
        emit("compacting", {
          threadId: input.threadId,
          agentId: input.agentId,
          channelId: input.channelId,
          memberIds: input.memberIds,
          providerManaged: false,
        });
        const fit = fitHistoryForModel({
          messages: input.messages,
          provider: input.provider,
          model: input.model ?? "",
          contextWindow: input.contextWindow ?? budget.contextWindow,
          maxOutputTokens: input.maxOutputTokens ?? budget.maxOutputTokens,
          conversationLimitTokens: customLimit,
          reservedTokens,
          previousFirstKeptId: existingAnchor,
          previousPruneBoundaryId: activePruneBoundary,
          stateMarkdown: stateRecord.markdown,
        });
        if (fit.pruneBoundaryId) {
          pruneBoundaries.set(key, fit.pruneBoundaryId);
        }
        if (fit.firstKeptId) {
          hysteresisAnchors.set(key, fit.firstKeptId);
          persistToDatabase(input.threadId, input.agentId);
        }
        lastCompactTurnByConv.set(key, {
          messageCount: input.messages.length,
          afterTokens: fit.afterTokens,
        });
        emit("compacted", {
          threadId: input.threadId,
          agentId: input.agentId,
          channelId: input.channelId,
          memberIds: input.memberIds,
          omittedMessages: fit.omitted,
          beforeTokens: fit.beforeTokens,
          afterTokens: fit.afterTokens,
          stateMarkdown: stateRecord.markdown,
          providerManaged: false,
        });
        return fit.messages;
      }

      const fit = fitHistoryForModel({
        messages: input.messages,
        provider: input.provider,
        model: input.model ?? "",
        contextWindow: input.contextWindow ?? budget.contextWindow,
        maxOutputTokens: input.maxOutputTokens ?? budget.maxOutputTokens,
        conversationLimitTokens: customLimit,
        reservedTokens,
        previousFirstKeptId: existingAnchor,
        previousPruneBoundaryId: activePruneBoundary,
        stateMarkdown: existingState?.markdown,
      });
      if (fit.pruneBoundaryId) {
        pruneBoundaries.set(key, fit.pruneBoundaryId);
      }
      if (fit.firstKeptId) {
        hysteresisAnchors.set(key, fit.firstKeptId);
      }
      return fit.messages;
    },

    async compactNow(input: {
      threadId: string;
      botId?: string;
      agentId?: string;
      channelId?: string | null;
      memberIds?: readonly string[];
      messages: readonly Message[];
      provider?: string;
      model?: string;
      engine?: string | null;
      modelDefaultWindowTokens?: number;
      contextWindow?: number;
      maxOutputTokens?: number;
      stateInput?: StateSectionInput;
      dispatchEngineCommand?: (command: string) => Promise<void> | void;
      /** Optional LLM summary routes wired through `runResilientCompaction` (#252). */
      summarizeRoutes?: readonly CompactionSummaryRoute[];
      /** Injectable clock for deterministic compaction backoff tests (#252). */
      nowMs?: number;
    }) {
      const agentId = input.agentId ?? input.botId ?? "default";
      const key = stateKey(agentId, input.threadId);
      const isProviderManaged = PROVIDER_MANAGED_ENGINES.has(
        (input.engine ?? "").toLowerCase(),
      );

      // Anti-loop guard: a manual compaction of the same message set, or of a conversation whose
      // last cut did not free enough room, is refused before any phase is emitted or state written.
      const loop = checkCompactionLoop({
        threadId: input.threadId,
        agentId,
        messageCount: input.messages.length,
        activeWindowTokens:
          input.contextWindow ?? input.modelDefaultWindowTokens ?? 400_000,
      });
      if (loop.blocked) {
        const existing = readStateRecord(agentId, input.threadId);
        return {
          providerManaged: isProviderManaged,
          nativeEngineSequence: null,
          engineCommands: [] as string[],
          state: existing,
          stateMarkdown: existing?.markdown ?? null,
          messages: input.messages as Message[],
          omitted: 0,
          beforeTokens: 0,
          afterTokens: 0,
          loopStopped: true,
          notice: loop.notice,
        };
      }

      // Step 1: saving_state — update STATE.md first!
      emit("saving_state", {
        threadId: input.threadId,
        agentId,
        channelId: input.channelId,
        memberIds: input.memberIds,
        providerManaged: isProviderManaged,
      });

      if (isProviderManaged) {
        const nativeEngineSequence: Array<{
          step: "save_state_instruction" | "native_compact";
          payload: string;
        }> = [];
        const send = async (
          step: "save_state_instruction" | "native_compact",
          payload: string,
        ) => {
          nativeEngineSequence.push({ step, payload });
          await input.dispatchEngineCommand?.(payload);
        };
        await send(
          "save_state_instruction",
          STATE_UPDATE_INSTRUCTION_FOR_ENGINE,
        );
        const stateRecord = await ensureUpdatedStateFile({
          threadId: input.threadId,
          agentId,
          messages: input.messages,
          stateInput: input.stateInput,
        });
        await persistToDatabase(input.threadId, agentId, true);
        emit("compacting", {
          threadId: input.threadId,
          agentId,
          channelId: input.channelId,
          memberIds: input.memberIds,
          providerManaged: true,
        });
        await send("native_compact", "/compact");
        emit("compacted", {
          threadId: input.threadId,
          agentId,
          channelId: input.channelId,
          memberIds: input.memberIds,
          stateMarkdown: stateRecord.markdown,
          providerManaged: true,
        });
        lastCompactTurnByConv.set(key, {
          messageCount: input.messages.length,
          afterTokens: 0,
        });
        return {
          providerManaged: true,
          nativeEngineSequence,
          engineCommands: nativeEngineSequence.map((s) => s.payload),
          state: stateRecord,
          stateMarkdown: stateRecord.markdown,
          messages: input.messages as Message[],
          omitted: 0,
          loopStopped: false,
        };
      }

      const stateRecord = await ensureUpdatedStateFile({
        threadId: input.threadId,
        agentId,
        messages: input.messages,
        stateInput: input.stateInput,
      });
      await persistToDatabase(input.threadId, agentId, true);

      // Step 2: compacting
      emit("compacting", {
        threadId: input.threadId,
        agentId,
        channelId: input.channelId,
        memberIds: input.memberIds,
        providerManaged: false,
      });

      const beforeTokens = input.messages.reduce(
        (acc, m) => acc + messageTokens(m),
        0,
      );
      const stateMsg: Message = {
        id: CONVERSATION_STATE_MESSAGE_ID,
        role: "system",
        content: `<conversation_state>\n${stateRecord.markdown}\n</conversation_state>`,
      };

      // Resilient LLM compaction (#252): when summary routes are configured, commit only on a valid
      // summary; if all routes fail or backoff is active, defer without mutating history.
      const summaryRoutes =
        input.summarizeRoutes ?? options?.summarizeRoutes ?? [];
      if (summaryRoutes.length > 0) {
        const resilient = await runResilientCompaction({
          messages: input.messages,
          summarizeRoutes: summaryRoutes,
          retryState:
            retryStateByConv.get(key) ?? INITIAL_COMPACTION_RETRY_STATE,
          previousState: compactionStateByConv.get(key) ?? null,
          nowMs: input.nowMs,
        });
        retryStateByConv.set(key, resilient.retryState);
        if (!resilient.committed || !resilient.state) {
          return {
            providerManaged: false,
            nativeEngineSequence: null,
            engineCommands: [] as string[],
            state: stateRecord,
            stateMarkdown: stateRecord.markdown,
            messages: [...input.messages] as Message[],
            omitted: 0,
            beforeTokens,
            afterTokens: beforeTokens,
            loopStopped: false,
            deferred: true,
            deferredReason: resilient.reason,
            retryState: resilient.retryState,
            notice: COMPACTION_DEFERRED_NOTICE,
          };
        }

        compactionStateByConv.set(key, resilient.state);
        const windowed = applyCompactionWindow(input.messages, resilient.state);
        const systemPrefix = windowed.filter((m) => m.role === "system");
        const tail = windowed.filter((m) => m.role !== "system");
        const compactedMessages: Message[] = [
          ...systemPrefix,
          stateMsg,
          ...tail,
        ];
        const omitted = Math.max(
          0,
          input.messages.filter((m) => m.role !== "system").length -
            tail.length,
        );
        if (tail[0]?.id) {
          hysteresisAnchors.set(key, tail[0].id);
          persistToDatabase(input.threadId, agentId);
        }
        const afterTokens = compactedMessages.reduce(
          (acc, m) => acc + messageTokens(m),
          0,
        );
        lastCompactTurnByConv.set(key, {
          messageCount: input.messages.length,
          afterTokens,
        });
        emit("compacted", {
          threadId: input.threadId,
          agentId,
          channelId: input.channelId,
          memberIds: input.memberIds,
          omittedMessages: omitted,
          beforeTokens,
          afterTokens,
          stateMarkdown: stateRecord.markdown,
          providerManaged: false,
        });
        return {
          providerManaged: false,
          nativeEngineSequence: null,
          engineCommands: [] as string[],
          state: stateRecord,
          stateMarkdown: stateRecord.markdown,
          messages: compactedMessages,
          omitted,
          beforeTokens,
          afterTokens,
          loopStopped: false,
          deferred: false,
          compactionState: resilient.state,
          routeUsed: resilient.routeUsed,
        };
      }

      const nonSystem = input.messages.filter((m) => m.role !== "system");
      const keepRecentCount = Math.max(1, Math.floor(nonSystem.length / 2));
      const system = input.messages.filter((m) => m.role === "system");
      const recent = nonSystem.slice(-keepRecentCount);
      const omitted = Math.max(0, nonSystem.length - recent.length);
      const marker: Message = {
        id: OMITTED_HISTORY_MESSAGE_ID,
        role: "system",
        content: `parte antiga da conversa omitida (${omitted} mensagens)`,
      };
      const compactedMessages: Message[] = [
        ...system,
        marker,
        stateMsg,
        ...recent,
      ];
      if (recent[0]?.id) {
        hysteresisAnchors.set(key, recent[0].id);
        persistToDatabase(input.threadId, agentId);
      }

      const afterTokens = compactedMessages.reduce(
        (acc, m) => acc + messageTokens(m),
        0,
      );
      lastCompactTurnByConv.set(key, {
        messageCount: input.messages.length,
        afterTokens,
      });

      // Step 3: compacted
      emit("compacted", {
        threadId: input.threadId,
        agentId,
        channelId: input.channelId,
        memberIds: input.memberIds,
        omittedMessages: omitted,
        beforeTokens,
        afterTokens,
        stateMarkdown: stateRecord.markdown,
        providerManaged: false,
      });

      return {
        providerManaged: false,
        nativeEngineSequence: null,
        engineCommands: [] as string[],
        state: stateRecord,
        stateMarkdown: stateRecord.markdown,
        messages: compactedMessages,
        omitted,
        beforeTokens,
        afterTokens,
        loopStopped: false,
      };
    },
  };
}

export const createConversationContextManager =
  createConversationContextService;
export type ConversationContextService = ReturnType<
  typeof createConversationContextService
>;
export type ConversationContextManager = ConversationContextService;
