/**
 * Shared Live Pages (#774) document contract, limits, and DTOs.
 *
 * A Live Page is a versioned declarative JSON document rendered strictly from the A2UI 1.0
 * component catalog (`shared/a2ui-catalog.ts`). HTML, `<script>`, iframes, and arbitrary code are
 * forbidden at the server boundary.
 */

import type { PageDataBlockSource } from "./automations";

export const MAX_PAGE_DOCUMENT_BYTES = 256 * 1024;
export const MAX_PAGE_BLOCKS = 200;
export const MAX_PAGE_COMMENT_CHARS = 2_000;
export const MAX_TARGETED_EDITS_PER_HOUR = 20;
export const MAX_PAGE_TITLE_CHARS = 200;
/** Proposal expiration window for selection-based edits with preview (P1). */
export const PAGE_EDIT_PROPOSAL_TTL_MS = 30 * 60 * 1_000;

export const PAGE_OWNER_SCOPES = ["project", "business", "draft"] as const;
export type PageOwnerScope = (typeof PAGE_OWNER_SCOPES)[number];

export const PAGE_AUTHOR_KINDS = ["person", "agent", "routine"] as const;
export type PageAuthorKind = (typeof PAGE_AUTHOR_KINDS)[number];

/** Origin of a saved page version for the status line (P3). */
export const PAGE_VERSION_SOURCES = [
  "person",
  "agent",
  "event",
  "schedule",
] as const;
export type PageVersionSource = (typeof PAGE_VERSION_SOURCES)[number];

export const PAGE_COMMENT_STATUSES = [
  "open",
  "applying",
  "applied",
  "failed",
] as const;
export type PageCommentStatus = (typeof PAGE_COMMENT_STATUSES)[number];

export const PAGE_BLOCK_SOURCE_KINDS = [
  "connector",
  "file",
  "web",
  "conversation",
  "manual",
] as const;
export type PageBlockSourceKind = (typeof PAGE_BLOCK_SOURCE_KINDS)[number];

export type PageBlockSource = {
  kind: PageBlockSourceKind;
  label: string;
  ref: string;
  /** ISO-8601 timestamp when the source was fetched or cited. */
  fetchedAt: string;
};

/**
 * A single declarative block inside a Live Page document.
 *
 * `component` must be a valid key of `A2UI_CATALOG.components` (from `shared/a2ui-catalog.ts`) or
 * the reserved `"ApprovalsBlock"` read-only widget ("Precisa do seu OK").
 */
export type PageBlock = {
  /** Stable identifier preserved across versions so comments and targeted edits address one block. */
  id: string;
  component: string;
  props: Record<string, unknown>;
  title?: string;
  sources?: PageBlockSource[];
  /** Declared read-only query source updated deterministically by events (#684). */
  dataSource?: PageDataBlockSource;
  children?: PageBlock[];
};

export type PageDocument = {
  schemaVersion: 1;
  layout?: "stack" | "grid";
  blocks: PageBlock[];
};

export type PageApprovalItem = {
  id: string;
  status: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  threadId: string;
  reason?: string;
  createdAt: string;
};

export type PageRefreshSchedule = {
  routineId: string;
  cron: string;
  timezone: string;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  updating: boolean;
};

export type PageSummaryRefresh = {
  cron: string;
  timezone: string;
  enabled: boolean;
};

export type PageSummary = {
  id: string;
  ownerScope: PageOwnerScope;
  projectId: string | null;
  /** Draft state ("draft") when born inside a conversation before saving to a project (P2). */
  status?: "draft" | "saved";
  /** Linked conversation channel when created as a draft (P2). */
  channelId?: string | null;
  /** Linked conversation thread when created as a draft (P2). */
  threadId?: string | null;
  /** When the page refreshes itself, on a list; null when it does not. */
  refreshCron?: string | null;
  /** Linked event automation ID when `trackTasks` was enabled on save (P2). */
  automationId?: string | null;
  /** Latest linked refresh schedule summary, if any. */
  refresh?: PageSummaryRefresh | null;
  /** Count of applied comments on this page. */
  appliedComments?: number;
  title: string;
  currentVersion: number;
  createdByKind: PageAuthorKind;
  createdById: string;
  ownerAgentId: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
};

export type PageVersionRecord = {
  id: string;
  pageId: string;
  version: number;
  document: PageDocument;
  authorKind: PageAuthorKind;
  authorId: string;
  /** Status line origin (P3): person, agent, event (0 tokens), or schedule. */
  source: PageVersionSource;
  /** Actor ID (person ID, agent ID, automation ID, or routine ID) for the status line (P3). */
  actorId: string;
  /** Human-readable actor name (person, agent, "Por evento"/"By event", "Por horário"/"By schedule"). */
  actorName?: string;
  /** Tokens consumed to produce this version (0 when no model was called, e.g. person/event) (P3). */
  tokensUsed: number;
  reason: string | null;
  createdAt: string;
};

export type PageCommentRecord = {
  id: string;
  pageId: string;
  blockId: string;
  authorId: string;
  text: string;
  status: PageCommentStatus;
  appliedVersion: number | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PageStatusLine = {
  version: number;
  source: PageVersionSource;
  actorId: string;
  actorName?: string;
  tokensUsed: number;
  updatedAt: string;
};

export type PageDetail = PageSummary & {
  document: PageDocument;
  sources: PageBlockSource[];
  refresh: PageRefreshSchedule | null;
  approvals: PageApprovalItem[];
  comments: PageCommentRecord[];
  /** Latest version status line (P3). */
  lastVersion: PageStatusLine;
};

export type PageCommentCreateResponse = {
  comment: PageCommentRecord;
  version: number;
  document: PageDocument;
};

export type PageAskResponse = {
  channelId: string;
  threadId: string;
  agentId: string;
  pageId: string;
};

/** Selection metadata for P1 preview-before-save edits (text span, table rows, or chart series). */
export type PageEditSelection = {
  start?: number;
  end?: number;
  path?: string;
  rows?: Array<number | string>;
  series?: string[];
  text?: string;
};

export type PageEditProposalStatus =
  | "open"
  | "accepted"
  | "discarded"
  | "expired";

export type PageEditProposal = {
  editId: string;
  pageId: string;
  blockId: string;
  actorId: string;
  agentId?: string | null;
  tokensUsed?: number;
  baseVersion: number;
  selection?: PageEditSelection;
  instruction: string;
  before: PageBlock;
  after: PageBlock;
  summary: string;
  status: PageEditProposalStatus;
  createdAt: string;
  expiresAt: string;
};

export type PageEditProposalResponse = {
  editId: string;
  blockId: string;
  agentId?: string | null;
  baseVersion: number;
  before: PageBlock;
  after: PageBlock;
  summary: string;
  expiresAt: string;
};

export type PageEditAcceptResponse = {
  editId: string;
  version: number;
  page: PageSummary;
  document: PageDocument;
};

export type PageSaveToProjectRequest = {
  title: string;
  projectId: string;
  trackTasks: boolean;
};

export type PageSaveToProjectResponse = {
  page: PageSummary;
  automationId: string | null;
};

/** Project sidebar badge counts (P4). */
export type ProjectCounts = {
  pages: number;
  boards: number;
};

/** Maps legacy `PageAuthorKind` to `PageVersionSource` when not explicitly supplied. */
export function defaultPageVersionSource(
  authorKind: PageAuthorKind,
): PageVersionSource {
  if (authorKind === "routine") return "schedule";
  if (authorKind === "agent") return "agent";
  return "person";
}
