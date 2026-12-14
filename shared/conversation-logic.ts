/**
 * Shared server-to-UI contracts for:
 * - #744: Agent requesting Full Access (`Acesso total`) in a conversation (card + human-only decision).
 * - #746: Linking a project to a 1:1 conversation (instructions + bounded file paths, never file contents).
 * - #760: Model-native context window, per-conversation limit, context usage breakdown, and `STATE.md`
 *         before automatic or manual compaction.
 */

/* -------------------------------------------------------------------------- */
/* A. #744 — Full Access request in a conversation                            */
/* -------------------------------------------------------------------------- */

export type FullAccessMode = "manual" | "auto" | "full";

export type FullAccessRequestStatus =
  | "pending"
  | "approved"
  | "denied"
  | "blocked_by_admin"
  | "ended";

export type FullAccessCardEventState =
  | "requested"
  | "approved"
  | "denied"
  | "blocked_by_admin"
  | "ended";

export type FullAccessAdminBlocker = {
  modeCap: FullAccessMode;
  adminName: string | null;
  adminEmail: string | null;
  message: string;
};

export type FullAccessRequestRecord = {
  id: string;
  ownerUserId: string;
  threadId: string;
  channelId?: string | null;
  botId: string;
  reason: string;
  blockedAction: string;
  status: FullAccessRequestStatus;
  previousMode: FullAccessMode;
  effectiveMode: FullAccessMode;
  decidedByUserId: string | null;
  decidedAt: string | null;
  endedAt: string | null;
  endedReason?:
    | "person_ended"
    | "composer_mode_changed"
    | "conversation_ended"
    | null;
  blockedByAdmin: FullAccessAdminBlocker | null;
  userTurnsAtRequest: number;
  userTurnsAtDecision: number | null;
  createdAt: string;
};

export type FullAccessChatEvent = {
  type: "conversation.full_access";
  state: FullAccessCardEventState;
  threadId: string;
  botId: string;
  request: FullAccessRequestRecord;
};

/**
 * The answer of a request call. `already_full` is a response-only state: an active grant means no
 * new `pending` row is created (P2-3), so it never reaches the database constraint.
 */
export type FullAccessRequestView = Omit<FullAccessRequestRecord, "status"> & {
  status: FullAccessRequestStatus | "already_full";
};

/* -------------------------------------------------------------------------- */
/* B. #746 — Project linked to a 1:1 conversation                             */
/* -------------------------------------------------------------------------- */

export type LinkableProjectItem = {
  id: string;
  name: string;
  description: string | null;
  hasInstructions: boolean;
  fileCount: number;
};

export type ProjectFileListingEntry = {
  name: string;
  path: string;
  sizeBytes: number;
};

export type ConversationProjectContext = {
  projectId: string;
  projectName: string;
  instructions: string | null;
  files: ProjectFileListingEntry[];
  totalFiles: number;
  truncatedFiles: boolean;
  formattedPromptBlock: string;
};

/* -------------------------------------------------------------------------- */
/* C. #760 — Context window, usage breakdown, and STATE.md before compaction  */
/* -------------------------------------------------------------------------- */

export const LOW_WATERMARK_SHARE = 0.5;
export const HIGH_WATERMARK_SHARE = 0.7;
export const MAX_SYNCHRONOUS_TOKENIZE_BUDGET = 80_000;
/**
 * Default per-conversation compaction window cap (#817).
 * When a conversation has no explicit custom limit, compaction uses `min(modelWindow, 200_000)`
 * to cut input token spend on 400k–1M models without shrinking smaller models.
 * Provider-managed engines (`PROVIDER_MANAGED_ENGINES`) keep the model's native window unchanged.
 */
export const DEFAULT_CONVERSATION_LIMIT_TOKENS = 200_000;

export function defaultConversationWindow(
  modelWindowTokens: number,
  providerManagedCompaction = false,
): number {
  if (providerManagedCompaction) return modelWindowTokens;
  return Math.min(modelWindowTokens, DEFAULT_CONVERSATION_LIMIT_TOKENS);
}

export type ContextUsageByType = {
  instructions: number | null;
  tools: number | null;
  memory: number | null;
  messages: number;
  files: number | null;
};

export type ConversationContextUsage = {
  threadId: string;
  agentId: string;
  model: string;
  provider: string;
  totalTokens: number;
  windowTokens: number;
  modelWindowTokens: number;
  conversationLimitTokens: number | null;
  freeTokens: number;
  lowWatermarkTokens: number;
  highWatermarkTokens: number;
  usageByType: ContextUsageByType;
  providerManagedCompaction: boolean;
  readOnlyWindow: boolean;
  providerCompactionNotice: string | null;
};

export type ConversationStateSections = {
  objetivo: string;
  decisoes: string;
  falta: string;
  arquivosEmUso: string;
};

export type CompactionPhase = "saving_state" | "compacting" | "compacted";

export type ConversationCompactionEvent = {
  type: "conversation.compaction";
  phase: CompactionPhase;
  threadId: string;
  agentId: string;
  omittedMessages?: number;
  beforeTokens?: number;
  afterTokens?: number;
  stateMarkdown?: string;
  providerManaged?: boolean;
};
