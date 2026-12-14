import type { TodoEntry } from "./agent-todos";

/**
 * Shared contract for Tasks Stage 2 (#703): activity timeline, person comments, server-side
 * approval & change requests, conversation-backed subtasks, delivered files, failure reasons, and
 * comment attachments.
 */

export const BOARD_ITEM_EVENT_KINDS = [
  "created",
  "moved",
  "agent_started",
  "agent_comment",
  "moved_to_review",
  "approved",
  "changes_requested",
  "person_comment",
] as const;

export type BoardItemEventKind = (typeof BOARD_ITEM_EVENT_KINDS)[number];

const BOARD_FAILURE_REASONS = [
  "model_outside_plan",
  "quota_exceeded",
  "computer_offline",
  "timeout",
  "unknown",
] as const;

export type BoardFailureReason = (typeof BOARD_FAILURE_REASONS)[number];

export type BoardFailureMessage = {
  "pt-BR": string;
  en: string;
};

/**
 * Safe, human-readable failure copy for task activity lines. Never includes raw provider errors,
 * HTTP bodies, stack traces, or internal paths.
 */
const BOARD_FAILURE_MESSAGES: Record<BoardFailureReason, BoardFailureMessage> =
  {
    model_outside_plan: {
      "pt-BR": "O modelo escolhido não está disponível neste plano.",
      en: "The selected model isn't available on this plan.",
    },
    quota_exceeded: {
      "pt-BR": "A cota de uso do modelo foi atingida.",
      en: "The model usage quota was reached.",
    },
    computer_offline: {
      "pt-BR": "O computador conectado ficou fora do ar durante a tarefa.",
      en: "The connected computer went offline during the task.",
    },
    timeout: {
      "pt-BR": "A tarefa excedeu o tempo limite.",
      en: "The task timed out.",
    },
    unknown: {
      "pt-BR": "Não foi possível concluir a tarefa. Tente novamente.",
      en: "Couldn't finish the task. Try again.",
    },
  };

export function boardFailureMessage(
  reason: BoardFailureReason,
): BoardFailureMessage {
  return BOARD_FAILURE_MESSAGES[reason] ?? BOARD_FAILURE_MESSAGES.unknown;
}

export type BoardEventActorKind = "person" | "agent" | "system";

export type BoardEventActor = {
  kind: BoardEventActorKind;
  id: string | null;
  name: string;
  imageUrl?: string | null;
  avatarSeed?: string | null;
};

export type BoardEventAttachment = {
  id: string;
  name: string;
  mimeType: string;
  kind: string;
  sizeBytes: number;
  downloadUrl: string;
  previewUrl: string;
};

export type BoardItemEvent = {
  id: string;
  itemId: string;
  kind: BoardItemEventKind;
  actor: BoardEventActor;
  bodyMd: string | null;
  fromStatus: string | null;
  toStatus: string | null;
  attachments: BoardEventAttachment[];
  failureReason?: BoardFailureReason | null;
  failureMessage?: BoardFailureMessage | null;
  createdAt: string;
};

export type BoardItemActivityPage = {
  events: BoardItemEvent[];
  nextCursor: string | null;
  hasMore: boolean;
  /** Whether this person may ask the agent for changes: it is their task, and it was started. */
  canAskAgent: boolean;
};

export type BoardSubtask = TodoEntry;

export type BoardSubtaskCounts = {
  done: number;
  total: number;
  hasInProgress: boolean;
  allDone: boolean;
};

export type BoardSubtasksResponse = {
  subtasks: BoardSubtask[];
  counts: BoardSubtaskCounts;
  taskId: string | null;
};

export type BoardDeliveryItem = {
  id: string;
  name: string;
  mimeType: string;
  kind: string;
  sizeBytes: number;
  deliveredAt: string;
  agentId: string | null;
  agentName: string;
  downloadUrl: string;
  previewUrl: string;
};

export type BoardDeliveriesResponse = {
  deliveries: BoardDeliveryItem[];
  taskId: string | null;
  channelId: string | null;
  truncated: boolean;
};

export type UploadBoardAttachmentResponse = {
  attachment: BoardEventAttachment;
};

export type AddBoardCommentRequest = {
  bodyMd: string;
  attachmentIds?: string[];
};

export type AddBoardCommentResponse<TCard = unknown> = {
  event: BoardItemEvent;
  card: TCard;
};

export type ApproveBoardItemResponse<TCard = unknown> = {
  card: TCard;
  approved: true;
  alreadyApproved: boolean;
  event: BoardItemEvent | null;
};

export type RequestBoardChangesRequest = {
  text: string;
  attachmentIds?: string[];
};

export type RequestBoardChangesResponse<TCard = unknown> = {
  card: TCard;
  event: BoardItemEvent;
  taskId: string;
  queued: boolean;
};
