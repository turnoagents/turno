import type {
  BoardDeliveryItem,
  BoardEventAttachment,
} from "@openbot/shared/board-stage2";
import type { BoardStatus } from "../db/schema/board";
import {
  BoardItemNotFoundError,
  BoardRefusedError,
  BoardStateConflictError,
  BoardWorkingError,
  MAX_BODY,
} from "./types";

/**
 * Pure domain rules for Tasks Stage 2 (#703):
 * - Server-side transitions for Approve and Request Changes
 * - Visibility check helper (Solo vs Company)
 * - Activity pagination cursor encoding/decoding and limit clamping
 * - Comment / change-request body validation
 * - Delivered file URL builder (reusing existing `/api/channels/:channelId/files/:fileId`)
 */

export const DEFAULT_ACTIVITY_LIMIT = 50;
export const MAX_ACTIVITY_LIMIT = 100;
export const MAX_DELIVERIES = 200;

export type ApproveDecision =
  | { kind: "noop_already_done" }
  | { kind: "approve"; fromStatus: "in_review"; toStatus: "done" };

/**
 * Validates whether a card may be approved.
 * - `done`: idempotent no-op (two consecutive approvals never error or duplicate events).
 * - `in_review`: transitions to `done` (unless the linked task is still working/waiting).
 * - Any other column (`backlog`, `todo`, `in_progress`): 409 conflict.
 */
export function decideApprove(input: {
  status: BoardStatus;
  taskStatus?: string | null;
}): ApproveDecision {
  if (input.status === "done") return { kind: "noop_already_done" };
  if (input.status !== "in_review") {
    throw new BoardStateConflictError(
      "Only a task in review can be approved.",
      "invalid_transition",
    );
  }
  if (input.taskStatus === "working" || input.taskStatus === "needs_input") {
    throw new BoardWorkingError();
  }
  return { kind: "approve", fromStatus: "in_review", toStatus: "done" };
}

export type RequestChangesDecision = {
  fromStatus: "in_review" | "done";
  toStatus: "in_progress";
  reopenTask: boolean;
  taskId: string;
  text: string;
};

/**
 * Validates whether changes may be requested on a card.
 * - Requires non-empty text (<= MAX_BODY) → 400 otherwise.
 * - Requires the card to be in `in_review` or `done` → 409 `invalid_transition` otherwise.
 * - Requires a linked `taskId` so the message has a conversation to land in → 409 `no_task`.
 * - Refuses while the agent is actively working or waiting on input → 409 `agent_working`.
 */
export function decideRequestChanges(input: {
  status: BoardStatus;
  taskId: string | null;
  taskStatus?: string | null;
  text: unknown;
}): RequestChangesDecision {
  const text = validateCommentText(
    input.text,
    "Describe the changes you want.",
  );
  if (input.status !== "in_review" && input.status !== "done") {
    throw new BoardStateConflictError(
      "You can only request changes on a task that is in review or done.",
      "invalid_transition",
    );
  }
  if (!input.taskId) {
    throw new BoardStateConflictError(
      "Start this task before requesting changes.",
      "no_task",
    );
  }
  if (input.taskStatus === "working" || input.taskStatus === "needs_input") {
    throw new BoardWorkingError();
  }
  return {
    fromStatus: input.status,
    toStatus: "in_progress",
    reopenTask: input.status === "done" || input.taskStatus === "resolved",
    taskId: input.taskId,
    text,
  };
}

/** Validates and trims a comment or change-request body. */
export function validateCommentText(
  raw: unknown,
  emptyMessage = "Write a comment first.",
): string {
  if (typeof raw !== "string") throw new BoardRefusedError(emptyMessage);
  const trimmed = raw.trim();
  if (!trimmed) throw new BoardRefusedError(emptyMessage);
  if (trimmed.length > MAX_BODY) {
    throw new BoardRefusedError(
      `Comments can be at most ${MAX_BODY} characters.`,
    );
  }
  return trimmed;
}

/** Pure visibility predicate mirroring `board/store.ts`'s SQL `visible(actorId, company)`. */
export function canSeeBoardItem(
  item: { ownerUserId: string; shared: boolean },
  actorId: string,
  company: boolean,
): boolean {
  if (item.ownerUserId === actorId) return true;
  return company && item.shared;
}

export function assertCanSeeBoardItem(
  item: { ownerUserId: string; shared: boolean } | null | undefined,
  actorId: string,
  company: boolean,
): void {
  if (!item || !canSeeBoardItem(item, actorId, company)) {
    throw new BoardItemNotFoundError();
  }
}

export function clampActivityLimit(
  raw: string | number | null | undefined,
): number {
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_ACTIVITY_LIMIT;
  }
  const parsed = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new BoardRefusedError(
      `limit must be an integer between 1 and ${MAX_ACTIVITY_LIMIT}.`,
    );
  }
  return Math.min(parsed, MAX_ACTIVITY_LIMIT);
}

export type ActivityCursor = {
  createdAt: Date;
  id: string;
};

export function encodeActivityCursor(createdAt: Date, id: string): string {
  return `${createdAt.toISOString()}|${id}`;
}

export function decodeActivityCursor(
  raw: string | null | undefined,
): ActivityCursor | null {
  if (!raw) return null;
  const sep = raw.indexOf("|");
  if (sep <= 0 || sep === raw.length - 1) {
    throw new BoardRefusedError("Invalid activity cursor.");
  }
  const iso = raw.slice(0, sep);
  const id = raw.slice(sep + 1);
  const date = new Date(iso);
  if (Number.isNaN(date.getTime()) || !id.trim()) {
    throw new BoardRefusedError("Invalid activity cursor.");
  }
  return { createdAt: date, id };
}

/** Builds the existing download & preview URLs for a delivered file in a task's conversation. */
export function deliveryUrls(
  channelId: string,
  fileId: string,
): {
  downloadUrl: string;
  previewUrl: string;
} {
  const base = `/api/channels/${encodeURIComponent(channelId)}/files/${encodeURIComponent(fileId)}`;
  return {
    downloadUrl: base,
    previewUrl: `${base}/preview`,
  };
}

export function buildDeliveryItem(input: {
  id: string;
  channelId: string;
  name: string;
  mimeType: string;
  kind: string;
  sizeBytes: number;
  deliveredAt: Date;
  agentId: string | null;
  agentName: string | null;
}): BoardDeliveryItem {
  const urls = deliveryUrls(input.channelId, input.id);
  return {
    id: input.id,
    name: input.name,
    mimeType: input.mimeType,
    kind: input.kind,
    sizeBytes: input.sizeBytes,
    deliveredAt: input.deliveredAt.toISOString(),
    agentId: input.agentId,
    agentName: input.agentName ?? "",
    downloadUrl: urls.downloadUrl,
    previewUrl: urls.previewUrl,
  };
}

export function toEventAttachment(item: {
  id: string;
  channelId: string;
  name: string;
  mimeType: string;
  kind: string;
  sizeBytes: number;
}): BoardEventAttachment {
  const urls = deliveryUrls(item.channelId, item.id);
  return {
    id: item.id,
    name: item.name,
    mimeType: item.mimeType,
    kind: item.kind,
    sizeBytes: item.sizeBytes,
    downloadUrl: urls.downloadUrl,
    previewUrl: urls.previewUrl,
  };
}
