/**
 * Event-driven automations engine ("when X happens, do Y", #684).
 *
 * Deterministic actions (refreshing Live Page data blocks, moving/assigning tasks, notifying a
 * person, calling an outbound webhook) execute with ZERO AI calls and ZERO token cost.
 * `ask_agent` is opt-in, bounded by daily caps and strict per-event idempotency.
 *
 * When a Postgres `database` is provided, automations and runs are persisted in `automations` and
 * `automation_runs` with DB-level idempotency (`ON CONFLICT DO NOTHING` on
 * `(automation_id, event_id, action_kind)`) and DB-counted daily `ask_agent` caps.
 */

import { randomUUID } from "node:crypto";
import { and, asc, eq, gte, lt, ne, or, sql } from "drizzle-orm";
import {
  type AutomationAction,
  type AutomationFilter,
  type AutomationRecord,
  type AutomationRunOutcome,
  type AutomationRunRecord,
  type AutomationStatsToday,
  type AutomationTriggerType,
  DEFAULT_ASK_AGENT_MAX_PER_DAY,
  type TriggerCatalogEntry,
} from "../../../shared/automations";
import type { PageBlock, PageDocument } from "../../../shared/pages";
import type { Database } from "../db/client";
import { automationRuns, automations } from "../db/schema/automations";
import { sanitizePlainText } from "../pages/sanitize";

export type AutomationEvent = {
  id: string;
  type: AutomationTriggerType;
  projectId?: string | null;
  agentId?: string | null;
  fromStatus?: string | null;
  toStatus?: string | null;
  payload?: Record<string, unknown>;
};

export type ProjectTaskSnapshot = {
  id: string;
  title: string;
  status: string;
  assigneeId?: string | null;
  assigneeName?: string | null;
};

const CANONICAL_TASK_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
] as const;

const STATUS_LABELS_PT: Record<string, string> = {
  backlog: "Backlog",
  todo: "A fazer",
  in_progress: "Em andamento",
  in_review: "Em revisão",
  done: "Concluído",
};

const STATUS_LABELS_EN: Record<string, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
};

function formatTaskStatusLabel(
  status: string,
  locale: "pt-BR" | "en" = "pt-BR",
): string {
  const map = locale === "en" ? STATUS_LABELS_EN : STATUS_LABELS_PT;
  return map[status] ?? sanitizePlainText(status);
}

const ALL_TRIGGER_CATALOG: readonly TriggerCatalogEntry[] = [
  // In Turno (internal events)
  {
    group: "in_turno",
    type: "task.status_changed",
    labelKey: "Task status changed",
    filters: ["projectId", "fromStatus", "toStatus"],
  },
  {
    group: "in_turno",
    type: "task.created",
    labelKey: "Task created",
    filters: ["projectId"],
  },
  {
    group: "in_turno",
    type: "task.deleted",
    labelKey: "Task deleted",
    filters: ["projectId"],
  },
  {
    group: "in_turno",
    type: "project.file_added",
    labelKey: "File added to project",
    filters: ["projectId"],
  },
  {
    group: "in_turno",
    type: "page.commented",
    labelKey: "Comment on a page",
    filters: ["projectId"],
  },
  {
    group: "in_turno",
    type: "routine.failed",
    labelKey: "Routine failed",
    filters: ["agentId"],
  },
  {
    group: "in_turno",
    type: "model_account.limit_reached",
    labelKey: "AI account limit reached",
    filters: ["agentId"],
  },
  {
    group: "in_turno",
    type: "approval.requested",
    labelKey: "Approval requested",
    filters: ["agentId"],
  },
  // External (filtered by connected integrations)
  {
    group: "external",
    type: "github",
    labelKey: "GitHub",
    filters: ["projectId"],
  },
  { group: "external", type: "email", labelKey: "Email", filters: ["agentId"] },
  { group: "external", type: "slack", labelKey: "Slack", filters: ["agentId"] },
  {
    group: "external",
    type: "webhook",
    labelKey: "Webhook",
    filters: ["projectId", "agentId"],
  },
  {
    group: "external",
    type: "linear",
    labelKey: "Linear",
    filters: ["projectId"],
    searchableOnly: true,
  },
  {
    group: "external",
    type: "sentry",
    labelKey: "Sentry",
    filters: ["projectId"],
    searchableOnly: true,
  },
  {
    group: "external",
    type: "pagerduty",
    labelKey: "PagerDuty",
    filters: ["agentId"],
    searchableOnly: true,
  },
  // No event
  {
    group: "no_event",
    type: "schedule",
    labelKey: "Schedule",
    filters: ["agentId"],
  },
  {
    group: "no_event",
    type: "manual",
    labelKey: "Manual",
    filters: ["agentId"],
  },
];

/**
 * Return the trigger catalog for the UI, showing external triggers ONLY when their integration is
 * connected for the requesting actor.
 */
export function buildTriggerCatalog(
  connectedExternal: ReadonlySet<string>,
): TriggerCatalogEntry[] {
  return ALL_TRIGGER_CATALOG.filter((entry) => {
    if (entry.group !== "external") return true;
    return connectedExternal.has(entry.type);
  });
}

/**
 * Deterministically recalculate declared `dataSource` blocks in a Live Page document directly from
 * project task snapshots (ZERO AI calls). Returns `changed: false` when nothing changed so no
 * redundant page version is written.
 */
const KPI_ALLOWED_KEYS = new Set([
  "label",
  "value",
  "delta",
  "trend",
  "caption",
  "format",
  "currency",
  "unit",
]);

export function recalculatePageDataBlocks(
  document: PageDocument,
  tasksByProject: (projectId: string) => readonly ProjectTaskSnapshot[],
  onlyBlockIds?: readonly string[],
  options?: { locale?: "pt-BR" | "en" },
): { changed: boolean; document: PageDocument } {
  const filterIds = onlyBlockIds?.length ? new Set(onlyBlockIds) : null;
  const locale = options?.locale === "en" ? "en" : "pt-BR";
  let changed = false;

  const updateBlock = (block: PageBlock): PageBlock => {
    let nextBlock = block;
    if (block.dataSource && (!filterIds || filterIds.has(block.id))) {
      const tasks = tasksByProject(block.dataSource.projectId);
      if (block.dataSource.kind === "project_tasks_by_status") {
        const counts: Record<string, number> = {};
        for (const task of tasks) {
          counts[task.status] = (counts[task.status] ?? 0) + 1;
        }
        const statusFilter =
          "status" in block.dataSource &&
          typeof block.dataSource.status === "string"
            ? block.dataSource.status
            : undefined;
        const valueForKpi = statusFilter
          ? (counts[statusFilter] ?? 0)
          : tasks.length;
        let nextProps: Record<string, unknown>;
        if (block.component === "KpiCard") {
          // Strict KpiCard schema in shared/page-blocks.ts rejects unknown props.
          const preserved: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(block.props)) {
            if (KPI_ALLOWED_KEYS.has(k)) preserved[k] = v;
          }
          nextProps = {
            ...preserved,
            label:
              typeof preserved.label === "string" && preserved.label.trim()
                ? preserved.label
                : statusFilter
                  ? formatTaskStatusLabel(statusFilter, locale)
                  : locale === "en"
                    ? "Tasks"
                    : "Tarefas",
            value: valueForKpi,
          };
        } else if (block.component === "Chart") {
          const extraStatuses = Object.keys(counts)
            .filter(
              (s) =>
                !(CANONICAL_TASK_STATUSES as readonly string[]).includes(s),
            )
            .sort((a, b) => a.localeCompare(b));
          const orderedStatuses = [
            ...CANONICAL_TASK_STATUSES,
            ...extraStatuses,
          ];
          const data = orderedStatuses
            .filter((status) => (counts[status] ?? 0) > 0)
            .map((status) => ({
              status: formatTaskStatusLabel(status, locale),
              count: counts[status] ?? 0,
            }));
          nextProps = {
            ...block.props,
            chartType:
              typeof block.props.chartType === "string" &&
              block.props.chartType.trim()
                ? block.props.chartType
                : "bar",
            xKey: "status",
            series: [
              {
                key: "count",
                label: locale === "en" ? "Tasks" : "Tarefas",
              },
            ],
            data,
          };
        } else {
          const series = Object.entries(counts)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([status, count]) => ({ label: status, value: count }));
          const data = Object.entries(counts)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([status, count]) => ({
              status: formatTaskStatusLabel(status, locale),
              count,
            }));
          nextProps = {
            ...block.props,
            total: tasks.length,
            counts,
            series,
            data,
          };
        }
        if (JSON.stringify(nextProps) !== JSON.stringify(block.props)) {
          changed = true;
          nextBlock = { ...nextBlock, props: nextProps };
        }
      } else if (block.dataSource.kind === "project_tasks_table") {
        const statusFilter = block.dataSource.status;
        const filtered = tasks.filter(
          (t) => !statusFilter || t.status === statusFilter,
        );
        const columns =
          locale === "en"
            ? ["Task", "Assignee", "Status"]
            : ["Tarefa", "Responsável", "Status"];
        const rows = filtered.map((t) => [
          sanitizePlainText(t.title),
          sanitizePlainText(t.assigneeName ?? t.assigneeId ?? "") || "—",
          formatTaskStatusLabel(t.status, locale),
        ]);
        const rowTaskIds = filtered.map((t) => t.id);
        const nextProps = { ...block.props, columns, rows, rowTaskIds };
        if (JSON.stringify(nextProps) !== JSON.stringify(block.props)) {
          changed = true;
          nextBlock = { ...nextBlock, props: nextProps };
        }
      }
    }
    if (nextBlock.children?.length) {
      const nextChildren = nextBlock.children.map(updateBlock);
      if (nextChildren.some((c, idx) => c !== nextBlock.children?.[idx])) {
        nextBlock = { ...nextBlock, children: nextChildren };
      }
    }
    return nextBlock;
  };

  const nextBlocks = document.blocks.map(updateBlock);
  return {
    changed,
    document: changed ? { ...document, blocks: nextBlocks } : document,
  };
}

function matchesTrigger(
  automation: Pick<AutomationRecord, "triggerType" | "filter">,
  eventType: AutomationTriggerType,
): boolean {
  if (automation.triggerType === eventType) return true;
  if (automation.filter?.triggerTypes?.includes(eventType)) return true;
  return false;
}

function matchesFilter(
  filter: AutomationFilter,
  event: AutomationEvent,
): boolean {
  if (filter.projectId && event.projectId !== filter.projectId) return false;
  if (filter.agentId && event.agentId !== filter.agentId) return false;
  if (filter.fromStatus && event.fromStatus !== filter.fromStatus) return false;
  if (filter.toStatus && event.toStatus !== filter.toStatus) return false;
  return true;
}

function utcDayBounds(at: Date): { start: Date; end: Date; prefix: string } {
  const prefix = at.toISOString().slice(0, 10);
  const start = new Date(`${prefix}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 86_400_000);
  return { start, end, prefix };
}

function mapAutomationRow(
  row: typeof automations.$inferSelect,
): AutomationRecord {
  return {
    id: row.id,
    ownerUserId: row.ownerUserId,
    projectId: row.projectId ?? null,
    name: row.name,
    enabled: row.enabled,
    triggerType: row.triggerType,
    filter: row.filter ?? {},
    actions: row.actions ?? [],
    boardId: row.boardId ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapRunRow(
  row: typeof automationRuns.$inferSelect,
): AutomationRunRecord {
  return {
    id: row.id,
    automationId: row.automationId,
    eventId: row.eventId,
    eventType: row.eventType,
    actionKind: row.actionKind as AutomationRunRecord["actionKind"],
    outcome: row.outcome,
    summary: row.summary,
    tokensUsed: row.tokensUsed,
    costUsd: row.costMicroUsd / 1_000_000,
    at: row.createdAt.toISOString(),
  };
}

export type AutomationEngineDeps = {
  /** Optional Postgres Drizzle database. When omitted, falls back to in-memory storage for unit tests. */
  database?: Database;
  canAccessProject: (
    userId: string,
    projectId: string,
  ) => Promise<boolean> | boolean;
  readPage?: (
    pageId: string,
    options?: { projectId?: string | null; actorId?: string },
  ) => Promise<{
    version: number;
    document: PageDocument;
    projectId?: string | null;
  } | null>;
  savePageVersion?: (
    pageId: string,
    document: PageDocument,
    meta: {
      source: "event";
      tokensUsed: 0;
      reason: string;
      projectId?: string | null;
      actorId?: string;
    },
  ) => Promise<number>;
  listProjectTasks?: (
    projectId: string,
  ) => Promise<ProjectTaskSnapshot[]> | ProjectTaskSnapshot[];
  moveOrAssignTask?: (input: {
    taskId: string;
    toStatus?: string;
    assigneeId?: string | null;
    projectId?: string | null;
    actorId?: string;
  }) => Promise<void>;
  notifyPerson?: (input: {
    userId: string;
    message: string;
    eventId: string;
  }) => Promise<void>;
  callWebhook?: (input: {
    url: string;
    headers?: Record<string, string>;
    payload: unknown;
  }) => Promise<void>;
  askAgent?: (input: {
    agentId: string;
    instruction: string;
    model?: string;
    event: AutomationEvent;
    actorId?: string;
    automationId?: string;
  }) => Promise<{ summary: string; tokensUsed: number; costUsd?: number }>;
  /**
   * Optional debounce window (ms) for coalescing rapid bursts of `refresh_page_blocks` events on
   * the same `(automationId, pageId)` into a single page version. Defaults to 0 (immediate).
   */
  refreshCoalesceMs?: number;
  locale?: "pt-BR" | "en";
  now?: () => Date;
};

export function createAutomationEngine(deps: AutomationEngineDeps) {
  const now = deps.now ?? (() => new Date());
  const database = deps.database;
  const refreshCoalesceMs = Math.max(0, deps.refreshCoalesceMs ?? 0);
  const engineLocale = deps.locale ?? "pt-BR";

  // In-memory fallback used only when `database` is omitted (pure unit tests).
  const memAutomations = new Map<string, AutomationRecord>();
  const memRuns: AutomationRunRecord[] = [];
  const memProcessedKeys = new Set<string>();

  // Pending debounced `refresh_page_blocks` tasks keyed by `${automationId}:${pageId}`.
  const pendingPageRefreshes = new Map<
    string,
    {
      timer: ReturnType<typeof setTimeout>;
      execute: () => Promise<AutomationRunRecord | null>;
    }
  >();
  const activePageFlushes = new Set<Promise<unknown>>();

  async function canActorAccessRecord(
    actorId: string,
    record: Pick<AutomationRecord, "ownerUserId" | "projectId">,
  ): Promise<boolean> {
    if (record.ownerUserId === actorId) return true;
    if (record.projectId) {
      return Boolean(await deps.canAccessProject(actorId, record.projectId));
    }
    return false;
  }

  async function createAutomation(
    actorId: string,
    input: {
      name: string;
      projectId?: string | null;
      enabled?: boolean;
      triggerType: AutomationTriggerType;
      filter?: AutomationFilter;
      actions: AutomationAction[];
      boardId?: string | null;
    },
  ): Promise<AutomationRecord> {
    const targetProject = input.projectId ?? input.filter?.projectId ?? null;
    const projectsToCheck = new Set<string>();
    if (input.projectId) projectsToCheck.add(input.projectId);
    if (input.filter?.projectId) projectsToCheck.add(input.filter.projectId);
    for (const action of input.actions) {
      const actionProject =
        "projectId" in action &&
        typeof (action as { projectId?: unknown }).projectId === "string"
          ? (action as { projectId: string }).projectId
          : null;
      if (actionProject) projectsToCheck.add(actionProject);
      if (action.kind === "refresh_page_blocks" && deps.readPage) {
        const page = await deps.readPage(action.pageId, { actorId });
        if (page?.projectId) projectsToCheck.add(page.projectId);
      }
    }
    for (const pid of projectsToCheck) {
      const allowed = await deps.canAccessProject(actorId, pid);
      if (!allowed) {
        throw new Error("forbidden_project");
      }
    }
    const stampDate = now();
    const stamp = stampDate.toISOString();
    const id = randomUUID();
    const name = input.name.trim() || "Automação";
    const enabled = input.enabled ?? true;
    const filter: AutomationFilter = {
      ...(input.filter ?? {}),
      ...(targetProject ? { projectId: targetProject } : {}),
    };
    const boardId = input.boardId ?? null;

    if (database) {
      const [row] = await database
        .insert(automations)
        .values({
          id,
          ownerUserId: actorId,
          projectId: targetProject,
          name,
          enabled,
          triggerType: input.triggerType,
          filter,
          actions: input.actions,
          boardId,
          createdAt: stampDate,
          updatedAt: stampDate,
        })
        .returning();
      if (!row) throw new Error("Failed to insert automation");
      return mapAutomationRow(row);
    }

    const record: AutomationRecord = {
      id,
      ownerUserId: actorId,
      projectId: targetProject,
      name,
      enabled,
      triggerType: input.triggerType,
      filter,
      actions: input.actions,
      boardId,
      createdAt: stamp,
      updatedAt: stamp,
    };
    memAutomations.set(record.id, record);
    return record;
  }

  async function getAutomation(
    actorId: string,
    id: string,
  ): Promise<AutomationRecord | null> {
    if (database) {
      const [row] = await database
        .select()
        .from(automations)
        .where(eq(automations.id, id))
        .limit(1);
      if (!row) return null;
      const record = mapAutomationRow(row);
      return (await canActorAccessRecord(actorId, record)) ? record : null;
    }
    const existing = memAutomations.get(id);
    if (!existing) return null;
    return (await canActorAccessRecord(actorId, existing)) ? existing : null;
  }

  async function updateAutomation(
    actorId: string,
    id: string,
    patch: {
      name?: string;
      enabled?: boolean;
      filter?: AutomationFilter;
      actions?: AutomationAction[];
    },
  ): Promise<AutomationRecord | null> {
    const existing = await getAutomation(actorId, id);
    if (!existing) return null;

    const projectsToCheck = new Set<string>();
    if (patch.filter?.projectId) {
      projectsToCheck.add(patch.filter.projectId);
    }
    if (patch.actions) {
      for (const action of patch.actions) {
        const actionProject =
          "projectId" in action &&
          typeof (action as { projectId?: unknown }).projectId === "string"
            ? (action as { projectId: string }).projectId
            : null;
        if (actionProject) projectsToCheck.add(actionProject);
        if (action.kind === "refresh_page_blocks" && deps.readPage) {
          const page = await deps.readPage(action.pageId, { actorId });
          if (page?.projectId) projectsToCheck.add(page.projectId);
        }
      }
    }
    for (const pid of projectsToCheck) {
      const allowed = await deps.canAccessProject(actorId, pid);
      if (!allowed) {
        throw new Error("forbidden_project");
      }
    }

    const nextName =
      patch.name !== undefined
        ? patch.name.trim() || existing.name
        : existing.name;
    const nextEnabled =
      patch.enabled !== undefined ? patch.enabled : existing.enabled;
    const nextFilter: AutomationFilter =
      patch.filter !== undefined
        ? {
            ...patch.filter,
            ...(existing.projectId ? { projectId: existing.projectId } : {}),
          }
        : existing.filter;
    const nextActions =
      patch.actions !== undefined ? patch.actions : existing.actions;
    const stampDate = now();

    if (database) {
      const [row] = await database
        .update(automations)
        .set({
          name: nextName,
          enabled: nextEnabled,
          filter: nextFilter,
          actions: nextActions,
          updatedAt: stampDate,
        })
        .where(eq(automations.id, id))
        .returning();
      return row ? mapAutomationRow(row) : null;
    }

    const updated: AutomationRecord = {
      ...existing,
      name: nextName,
      enabled: nextEnabled,
      filter: nextFilter,
      actions: nextActions,
      updatedAt: stampDate.toISOString(),
    };
    memAutomations.set(id, updated);
    return updated;
  }

  async function deleteAutomation(
    actorId: string,
    id: string,
  ): Promise<boolean> {
    const existing = await getAutomation(actorId, id);
    if (!existing) return false;

    if (database) {
      const deleted = await database
        .delete(automations)
        .where(eq(automations.id, id))
        .returning({ id: automations.id });
      return deleted.length > 0;
    }

    return memAutomations.delete(id);
  }

  async function listAutomations(
    actorId: string,
    options?: { ownOnly?: boolean },
  ): Promise<AutomationRecord[]> {
    const candidates = database
      ? (
          await database
            .select()
            .from(automations)
            .orderBy(asc(automations.createdAt))
        ).map(mapAutomationRow)
      : [...memAutomations.values()];

    const visible: AutomationRecord[] = [];
    for (const candidate of candidates) {
      if (options?.ownOnly) {
        if (candidate.ownerUserId === actorId) visible.push(candidate);
        continue;
      }
      if (await canActorAccessRecord(actorId, candidate)) {
        visible.push(candidate);
      }
    }
    return visible;
  }

  function recordMemoryRun(
    entry: Omit<AutomationRunRecord, "id" | "at">,
  ): AutomationRunRecord {
    const rec: AutomationRunRecord = {
      id: randomUUID(),
      at: now().toISOString(),
      ...entry,
    };
    memRuns.push(rec);
    return rec;
  }

  async function countAiRunsToday(
    automationId: string,
    excludeRunId?: string,
  ): Promise<number> {
    const { start, end, prefix } = utcDayBounds(now());
    if (database) {
      const conditions = [
        eq(automationRuns.automationId, automationId),
        eq(automationRuns.actionKind, "ask_agent"),
        eq(automationRuns.outcome, "ok"),
        gte(automationRuns.createdAt, start),
        lt(automationRuns.createdAt, end),
      ];
      if (excludeRunId) {
        conditions.push(ne(automationRuns.id, excludeRunId));
      }
      const [row] = await database
        .select({ count: sql<number>`count(*)::int` })
        .from(automationRuns)
        .where(and(...conditions));
      return Number(row?.count ?? 0);
    }

    return memRuns.filter(
      (r) =>
        r.automationId === automationId &&
        r.actionKind === "ask_agent" &&
        r.outcome === "ok" &&
        r.at.startsWith(prefix) &&
        r.id !== excludeRunId,
    ).length;
  }

  async function executeSingleAction(
    action: AutomationAction,
    event: AutomationEvent,
    options?: {
      automationId?: string;
      excludeRunId?: string;
      projectId?: string | null;
      actorId?: string;
    },
  ): Promise<{
    outcome: AutomationRunOutcome;
    summary: string;
    tokensUsed: number;
    costUsd: number;
  }> {
    const scopedProjectId = options?.projectId ?? null;
    try {
      if (action.kind === "refresh_page_blocks") {
        if (!deps.readPage || !deps.savePageVersion) {
          return {
            outcome: "error",
            summary:
              "Dependência ausente: leitura/escrita de página não configurada.",
            tokensUsed: 0,
            costUsd: 0,
          };
        }
        const page = await deps.readPage(action.pageId, {
          projectId: scopedProjectId,
          actorId: options?.actorId,
        });
        if (!page) {
          return {
            outcome: "error",
            summary: "Página não encontrada.",
            tokensUsed: 0,
            costUsd: 0,
          };
        }
        if (
          scopedProjectId &&
          page.projectId &&
          page.projectId !== scopedProjectId
        ) {
          return {
            outcome: "error",
            summary: "Página não pertence ao projeto da automação.",
            tokensUsed: 0,
            costUsd: 0,
          };
        }
        const cache = new Map<string, ProjectTaskSnapshot[]>();
        const neededProjects = new Set<string>();
        const collect = (blocks: readonly PageBlock[]) => {
          for (const b of blocks) {
            if (b.dataSource) neededProjects.add(b.dataSource.projectId);
            if (b.children) collect(b.children);
          }
        };
        collect(page.document.blocks);
        for (const pid of neededProjects) {
          // Same rule as saving: a project page's blocks read only that project.
          if (page.projectId && pid !== page.projectId) {
            return {
              outcome: "error",
              summary: "Fonte de dados fora do projeto da página.",
              tokensUsed: 0,
              costUsd: 0,
            };
          }
          if (options?.actorId) {
            const allowed = await deps.canAccessProject(options.actorId, pid);
            if (!allowed) {
              return {
                outcome: "error",
                summary: "Sem acesso ao projeto da fonte de dados.",
                tokensUsed: 0,
                costUsd: 0,
              };
            }
          }
          cache.set(pid, (await deps.listProjectTasks?.(pid)) ?? []);
        }
        const recalc = recalculatePageDataBlocks(
          page.document,
          (pid) => cache.get(pid) ?? [],
          action.blockIds,
          { locale: engineLocale },
        );
        if (!recalc.changed) {
          return {
            outcome: "skipped_unchanged",
            summary: "Sem mudanças nos dados da página.",
            tokensUsed: 0,
            costUsd: 0,
          };
        }
        const nextVersion = await deps.savePageVersion(
          action.pageId,
          recalc.document,
          {
            source: "event",
            tokensUsed: 0,
            reason: `Evento ${event.type}`,
            projectId: scopedProjectId,
            actorId: options?.actorId,
          },
        );
        return {
          outcome: "ok",
          summary: `Página atualizada (v${nextVersion ?? page.version + 1}, 0 tokens).`,
          tokensUsed: 0,
          costUsd: 0,
        };
      }

      if (action.kind === "move_or_assign_task") {
        if (!deps.moveOrAssignTask) {
          return {
            outcome: "error",
            summary:
              "Dependência ausente: movimentação de tarefas não configurada.",
            tokensUsed: 0,
            costUsd: 0,
          };
        }
        const taskId = action.taskId ?? String(event.payload?.taskId ?? "");
        if (!taskId) {
          return {
            outcome: "error",
            summary: "Nenhuma tarefa informada para atualizar.",
            tokensUsed: 0,
            costUsd: 0,
          };
        }
        if (scopedProjectId) {
          if (!deps.listProjectTasks) {
            return {
              outcome: "error",
              summary: "Tarefa não pertence ao projeto da automação.",
              tokensUsed: 0,
              costUsd: 0,
            };
          }
          const projectTasks = await deps.listProjectTasks(scopedProjectId);
          if (!projectTasks.some((t) => t.id === taskId)) {
            return {
              outcome: "error",
              summary: "Tarefa não pertence ao projeto da automação.",
              tokensUsed: 0,
              costUsd: 0,
            };
          }
        }
        await deps.moveOrAssignTask({
          taskId,
          toStatus: action.toStatus,
          assigneeId: action.assigneeId,
          projectId: scopedProjectId,
          actorId: options?.actorId,
        });
        return {
          outcome: "ok",
          summary: "Tarefa atualizada sem IA.",
          tokensUsed: 0,
          costUsd: 0,
        };
      }

      if (action.kind === "notify_person") {
        if (!deps.notifyPerson) {
          return {
            outcome: "error",
            summary:
              "Dependência ausente: serviço de notificações não configurado.",
            tokensUsed: 0,
            costUsd: 0,
          };
        }
        await deps.notifyPerson({
          userId: action.userId,
          message: action.message,
          eventId: event.id,
        });
        return {
          outcome: "ok",
          summary: "Notificação enviada sem IA.",
          tokensUsed: 0,
          costUsd: 0,
        };
      }

      if (action.kind === "call_webhook") {
        if (!deps.callWebhook) {
          return {
            outcome: "error",
            summary: "Dependência ausente: webhook de saída não configurado.",
            tokensUsed: 0,
            costUsd: 0,
          };
        }
        await deps.callWebhook({
          url: action.url,
          headers: action.headers,
          payload: event,
        });
        return {
          outcome: "ok",
          summary: "Webhook de saída chamado sem IA.",
          tokensUsed: 0,
          costUsd: 0,
        };
      }

      if (action.kind === "ask_agent") {
        if (!deps.askAgent) {
          return {
            outcome: "error",
            summary: "Dependência ausente: executor de agente não configurado.",
            tokensUsed: 0,
            costUsd: 0,
          };
        }
        const cap = action.maxRunsPerDay ?? DEFAULT_ASK_AGENT_MAX_PER_DAY;
        if (options?.automationId) {
          const usedToday = await countAiRunsToday(
            options.automationId,
            options.excludeRunId,
          );
          if (usedToday >= cap) {
            return {
              outcome: "skipped_daily_cap",
              summary: `Teto diário atingido (${cap}/dia).`,
              tokensUsed: 0,
              costUsd: 0,
            };
          }
        }
        const answer = await deps.askAgent({
          agentId: action.agentId,
          instruction: action.instruction,
          model: action.model,
          event,
          actorId: options?.actorId,
          automationId: options?.automationId,
        });
        return {
          outcome: "ok",
          summary: answer.summary ?? "Agente executado.",
          tokensUsed: answer.tokensUsed ?? 0,
          costUsd: answer.costUsd ?? 0,
        };
      }

      return {
        outcome: "error",
        summary: "Ação desconhecida.",
        tokensUsed: 0,
        costUsd: 0,
      };
    } catch (err) {
      return {
        outcome: "error",
        summary: err instanceof Error ? err.message : "Erro na ação.",
        tokensUsed: 0,
        costUsd: 0,
      };
    }
  }

  async function runActionWithIdempotency(
    automation: AutomationRecord,
    action: AutomationAction,
    event: AutomationEvent,
  ): Promise<AutomationRunRecord> {
    const stampDate = now();
    if (database) {
      const runId = randomUUID();
      const [claimed] = await database
        .insert(automationRuns)
        .values({
          id: runId,
          automationId: automation.id,
          eventId: event.id,
          eventType: event.type,
          actionKind: action.kind,
          outcome: "ok",
          summary: "Em execução...",
          tokensUsed: 0,
          costMicroUsd: 0,
          createdAt: stampDate,
        })
        .onConflictDoNothing({
          target: [
            automationRuns.automationId,
            automationRuns.eventId,
            automationRuns.actionKind,
          ],
        })
        .returning({ id: automationRuns.id });

      if (!claimed) {
        return {
          id: randomUUID(),
          automationId: automation.id,
          eventId: event.id,
          eventType: event.type,
          actionKind: action.kind,
          outcome: "skipped_duplicate",
          summary: "Evento já processado (idempotência).",
          tokensUsed: 0,
          costUsd: 0,
          at: stampDate.toISOString(),
        };
      }

      const result = await executeSingleAction(action, event, {
        automationId: automation.id,
        excludeRunId: runId,
        projectId: automation.projectId,
        actorId: automation.ownerUserId,
      });
      const costMicroUsd = Math.round((result.costUsd ?? 0) * 1_000_000);
      const [updatedRow] = await database
        .update(automationRuns)
        .set({
          outcome: result.outcome,
          summary: result.summary,
          tokensUsed: result.tokensUsed,
          costMicroUsd,
        })
        .where(eq(automationRuns.id, runId))
        .returning();

      return updatedRow
        ? mapRunRow(updatedRow)
        : {
            id: runId,
            automationId: automation.id,
            eventId: event.id,
            eventType: event.type,
            actionKind: action.kind,
            outcome: result.outcome,
            summary: result.summary,
            tokensUsed: result.tokensUsed,
            costUsd: result.costUsd,
            at: stampDate.toISOString(),
          };
    }

    const dedupKey = `${automation.id}:${event.id}:${action.kind}`;
    if (memProcessedKeys.has(dedupKey)) {
      return recordMemoryRun({
        automationId: automation.id,
        eventId: event.id,
        eventType: event.type,
        actionKind: action.kind,
        outcome: "skipped_duplicate",
        summary: "Evento já processado (idempotência).",
        tokensUsed: 0,
        costUsd: 0,
      });
    }
    memProcessedKeys.add(dedupKey);

    const result = await executeSingleAction(action, event, {
      automationId: automation.id,
      projectId: automation.projectId,
      actorId: automation.ownerUserId,
    });
    return recordMemoryRun({
      automationId: automation.id,
      eventId: event.id,
      eventType: event.type,
      actionKind: action.kind,
      outcome: result.outcome,
      summary: result.summary,
      tokensUsed: result.tokensUsed,
      costUsd: result.costUsd,
    });
  }

  function scheduleCoalescedPageRefresh(
    automation: AutomationRecord,
    action: Extract<AutomationAction, { kind: "refresh_page_blocks" }>,
    event: AutomationEvent,
  ): void {
    const key = `${automation.id}:${action.pageId}`;
    const existing = pendingPageRefreshes.get(key);
    if (existing) {
      clearTimeout(existing.timer);
    }
    const execute = async () => {
      pendingPageRefreshes.delete(key);
      return runActionWithIdempotency(automation, action, event);
    };
    const timer = setTimeout(() => {
      const task = execute().catch(() => null);
      activePageFlushes.add(task);
      void task.finally(() => activePageFlushes.delete(task));
    }, refreshCoalesceMs);
    if (typeof (timer as { unref?: () => void }).unref === "function") {
      (timer as { unref: () => void }).unref();
    }
    pendingPageRefreshes.set(key, { timer, execute });
  }

  async function flushPageRefreshes(): Promise<void> {
    const entries = [...pendingPageRefreshes.entries()];
    pendingPageRefreshes.clear();
    const tasks: Promise<unknown>[] = [];
    for (const [, entry] of entries) {
      clearTimeout(entry.timer);
      const task = entry.execute().catch(() => null);
      activePageFlushes.add(task);
      void task.finally(() => activePageFlushes.delete(task));
      tasks.push(task);
    }
    await Promise.all([...tasks, ...activePageFlushes]);
  }

  async function dispatchEvent(
    event: AutomationEvent,
  ): Promise<AutomationRunRecord[]> {
    const emitted: AutomationRunRecord[] = [];
    const matchingAutomations = database
      ? (
          await database
            .select()
            .from(automations)
            .where(
              or(
                eq(automations.triggerType, event.type),
                sql`${automations.filter}->'triggerTypes' ? ${event.type}`,
              ),
            )
        ).map(mapAutomationRow)
      : [...memAutomations.values()].filter((a) =>
          matchesTrigger(a, event.type),
        );

    for (const automation of matchingAutomations) {
      if (!matchesFilter(automation.filter, event)) continue;

      if (!automation.enabled) {
        const stampDate = now();
        if (database) {
          const runId = randomUUID();
          await database
            .insert(automationRuns)
            .values({
              id: runId,
              automationId: automation.id,
              eventId: event.id,
              eventType: event.type,
              actionKind: "trigger",
              outcome: "skipped_disabled",
              summary: "Fluxo pausado (desligado).",
              tokensUsed: 0,
              costMicroUsd: 0,
              createdAt: stampDate,
            })
            .onConflictDoNothing({
              target: [
                automationRuns.automationId,
                automationRuns.eventId,
                automationRuns.actionKind,
              ],
            });
          emitted.push({
            id: runId,
            automationId: automation.id,
            eventId: event.id,
            eventType: event.type,
            actionKind: "trigger",
            outcome: "skipped_disabled",
            summary: "Fluxo pausado (desligado).",
            tokensUsed: 0,
            costUsd: 0,
            at: stampDate.toISOString(),
          });
        } else {
          emitted.push(
            recordMemoryRun({
              automationId: automation.id,
              eventId: event.id,
              eventType: event.type,
              actionKind: "trigger",
              outcome: "skipped_disabled",
              summary: "Fluxo pausado (desligado).",
              tokensUsed: 0,
              costUsd: 0,
            }),
          );
        }
        continue;
      }

      for (const action of automation.actions) {
        if (action.kind === "refresh_page_blocks" && refreshCoalesceMs > 0) {
          scheduleCoalescedPageRefresh(automation, action, event);
          continue;
        }
        emitted.push(await runActionWithIdempotency(automation, action, event));
      }
    }
    return emitted;
  }

  async function getRuns(automationId: string): Promise<AutomationRunRecord[]> {
    if (database) {
      const rows = await database
        .select()
        .from(automationRuns)
        .where(eq(automationRuns.automationId, automationId))
        .orderBy(asc(automationRuns.createdAt));
      return rows.map(mapRunRow);
    }
    return memRuns.filter((r) => r.automationId === automationId);
  }

  async function getStatsToday(
    automationId: string,
  ): Promise<AutomationStatsToday> {
    const { prefix } = utcDayBounds(now());
    const list = await getRuns(automationId);
    const today = list.filter(
      (r) => r.at.startsWith(prefix) && r.outcome === "ok",
    );
    const last = list[list.length - 1] ?? null;
    return {
      runsToday: today.length,
      runsWithAiToday: today.filter((r) => r.actionKind === "ask_agent").length,
      totalRuns: list.length,
      lastStatus: last ? last.outcome : null,
      lastRunAt: last ? last.at : null,
      lastRun: last
        ? {
            at: last.at,
            status: last.outcome,
            summary: last.summary,
            tokensUsed: last.tokensUsed,
          }
        : null,
    };
  }

  async function executeAction(
    action: AutomationAction,
    event: AutomationEvent,
    options?: {
      automationId?: string;
      projectId?: string | null;
      actorId?: string;
      recordRun?: boolean;
    },
  ) {
    const result = await executeSingleAction(action, event, options);
    if (options?.recordRun && options.automationId) {
      const stampDate = now();
      if (database) {
        await database
          .insert(automationRuns)
          .values({
            id: randomUUID(),
            automationId: options.automationId,
            eventId: event.id,
            eventType: event.type,
            actionKind: action.kind,
            outcome: result.outcome,
            summary: result.summary,
            tokensUsed: result.tokensUsed,
            costMicroUsd: Math.round((result.costUsd ?? 0) * 1_000_000),
            createdAt: stampDate,
          })
          .onConflictDoNothing({
            target: [
              automationRuns.automationId,
              automationRuns.eventId,
              automationRuns.actionKind,
            ],
          });
      } else {
        recordMemoryRun({
          automationId: options.automationId,
          eventId: event.id,
          eventType: event.type,
          actionKind: action.kind,
          outcome: result.outcome,
          summary: result.summary,
          tokensUsed: result.tokensUsed,
          costUsd: result.costUsd,
        });
      }
    }
    return result;
  }

  return {
    createAutomation,
    getAutomation,
    updateAutomation,
    deleteAutomation,
    listAutomations,
    dispatchEvent,
    executeAction,
    flushPageRefreshes,
    getRuns,
    getStatsToday,
  };
}

export type AutomationEngine = ReturnType<typeof createAutomationEngine>;
