/**
 * Shared contract for event-driven automations ("when X happens, do Y", #684).
 *
 * Deterministic actions run with zero AI/token cost; `ask_agent` is opt-in, strictly bounded by
 * daily caps and per-event idempotency.
 */

export const INTERNAL_TRIGGER_TYPES = [
  "task.status_changed",
  "task.created",
  "task.deleted",
  "project.file_added",
  "page.commented",
  "routine.failed",
  "model_account.limit_reached",
  "approval.requested",
] as const;
export type InternalTriggerType = (typeof INTERNAL_TRIGGER_TYPES)[number];

export const EXTERNAL_TRIGGER_TYPES = [
  "github",
  "email",
  "slack",
  "webhook",
  "linear",
  "sentry",
  "pagerduty",
] as const;
export type ExternalTriggerType = (typeof EXTERNAL_TRIGGER_TYPES)[number];

export const NO_EVENT_TRIGGER_TYPES = ["schedule", "manual"] as const;
export type NoEventTriggerType = (typeof NO_EVENT_TRIGGER_TYPES)[number];

export type AutomationTriggerType =
  | InternalTriggerType
  | ExternalTriggerType
  | NoEventTriggerType;

export type TriggerCatalogGroup = "in_turno" | "external" | "no_event";

export type TriggerCatalogEntry = {
  group: TriggerCatalogGroup;
  type: AutomationTriggerType;
  labelKey: string;
  filters: Array<"projectId" | "agentId" | "fromStatus" | "toStatus">;
  /** True for secondary external providers surfaced in search (Linear, Sentry, PagerDuty). */
  searchableOnly?: boolean;
};

export type AutomationFilter = {
  projectId?: string;
  agentId?: string;
  fromStatus?: string;
  toStatus?: string;
  /** Optional list of additional trigger types handled by this single automation record. */
  triggerTypes?: AutomationTriggerType[];
};

/**
 * Declared read-only query source for a Live Page data block (never arbitrary SQL).
 */
export type PageDataBlockSource =
  | { kind: "project_tasks_by_status"; projectId: string }
  | { kind: "project_tasks_table"; projectId: string; status?: string };

export type AutomationAction =
  | {
      kind: "refresh_page_blocks";
      pageId: string;
      blockIds?: string[];
    }
  | {
      kind: "move_or_assign_task";
      taskId?: string;
      toStatus?: string;
      assigneeId?: string | null;
    }
  | {
      kind: "notify_person";
      userId: string;
      message: string;
    }
  | {
      kind: "call_webhook";
      url: string;
      headers?: Record<string, string>;
    }
  | {
      kind: "ask_agent";
      agentId: string;
      instruction: string;
      model?: string;
      /** Daily execution cap for this AI action (default 10). */
      maxRunsPerDay?: number;
    };

export const DEFAULT_ASK_AGENT_MAX_PER_DAY = 10;

export type AutomationRecord = {
  id: string;
  ownerUserId: string;
  projectId: string | null;
  name: string;
  enabled: boolean;
  triggerType: AutomationTriggerType;
  filter: AutomationFilter;
  actions: AutomationAction[];
  boardId?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AutomationRunOutcome =
  | "ok"
  | "skipped_disabled"
  | "skipped_duplicate"
  | "skipped_daily_cap"
  | "skipped_unchanged"
  | "error";

export type AutomationRunRecord = {
  id: string;
  automationId: string;
  eventId: string;
  eventType: string;
  actionKind: AutomationAction["kind"] | "trigger";
  outcome: AutomationRunOutcome;
  summary: string;
  tokensUsed: number;
  costUsd: number;
  at: string;
};

export type AutomationStatsToday = {
  runsToday: number;
  runsWithAiToday: number;
  /** Total persisted runs across all days for this automation. */
  totalRuns: number;
  /** Outcome of the most recent run, or null if never executed. */
  lastStatus: AutomationRunOutcome | null;
  /** ISO timestamp of the most recent run, or null if never executed. */
  lastRunAt: string | null;
  lastRun: {
    at: string;
    status: AutomationRunOutcome;
    summary: string;
    tokensUsed: number;
  } | null;
};

export type AutomationListItem = AutomationRecord & {
  stats: AutomationStatsToday;
};

/**
 * Contract for Flow nodes in Collaborative Boards (#789 + #684).
 * Consumed directly when the Boards module is mounted.
 */
export type BoardFlowNode =
  | {
      id: string;
      type: "trigger";
      triggerType: AutomationTriggerType | null;
      filter: AutomationFilter;
      enabled: boolean;
      automationId?: string | null;
    }
  | {
      id: string;
      type: "agent";
      agentId: string;
      instruction: string;
      model?: string | null;
      maxRunsPerDay?: number;
      stats?: AutomationStatsToday;
    }
  | {
      id: string;
      type: "action";
      action: Exclude<AutomationAction, { kind: "ask_agent" }>;
      stats?: AutomationStatsToday;
    };

export type BoardFlowEdge = {
  id: string;
  source: string;
  target: string;
};
