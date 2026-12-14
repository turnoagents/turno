/**
 * Persistent Postgres store for Live Pages (#774).
 *
 * Guarantees:
 * - Append-only versions (`page_versions`): restoring v1 appends v3 with v1's document.
 * - Optimistic concurrency (`expectedVersion`): stale writes fail with `PageVersionConflictError` (409).
 * - Every write runs through `sanitizePageDocument`.
 * - Project pages inherit project membership / owner / admin rules; unauthorized access raises 404.
 * - Agents may only create or edit project pages for projects they belong to (`project_agents`).
 * - Approvals block ("Precisa do seu OK") is strictly read-only and filtered to the requesting actor.
 */

import {
  MAX_PAGE_COMMENT_CHARS,
  MAX_PAGE_TITLE_CHARS,
  type PageApprovalItem,
  type PageAuthorKind,
  type PageCommentRecord,
  type PageDetail,
  type PageDocument,
  type PageOwnerScope,
  type PageRefreshSchedule,
  type PageSummary,
  type PageVersionRecord,
} from "@openbot/shared/pages";
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { ApprovalRecord } from "../approvals/types";
import {
  type ProjectTaskSnapshot,
  recalculatePageDataBlocks,
} from "../automations/engine";
import { emitInternalAutomationEvent } from "../automations/events";
import type { Database } from "../db/client";
import {
  agents,
  channelMemberships,
  intelligenceChannelMappings,
  pageComments,
  pages,
  pageVersions,
  projectAgents,
  projectMembers,
  projects,
  routineRuns,
  routines,
  users,
} from "../db/schema";
import { serializePageDocumentText } from "../learning/draft-edits";
import {
  PageNotFoundError,
  PagePermissionError,
  PageValidationError,
  PageVersionConflictError,
} from "./errors";
import {
  collectDataSourceProjectIds,
  collectDocumentSources,
  findBlockById,
  hasDataSourceBlocks,
  rewriteDataSourceProjectId,
  sanitizePageDocument,
} from "./sanitize";

export type PageActor = {
  id: string;
  role: "admin" | "user";
};

export type PageApprovalsReader = (
  ownerUserId: string,
) => Promise<readonly ApprovalRecord[]>;

type PageRow = typeof pages.$inferSelect;
type PageVersionRow = typeof pageVersions.$inferSelect;
type PageCommentRow = typeof pageComments.$inferSelect;

function toPageSummary(row: PageRow): PageSummary {
  return {
    id: row.id,
    ownerScope: row.ownerScope,
    projectId: row.projectId,
    status: row.status ?? (row.ownerScope === "draft" ? "draft" : "saved"),
    channelId: row.channelId ?? null,
    threadId: row.threadId ?? null,
    automationId: row.automationId ?? null,
    title: row.title,
    currentVersion: row.currentVersion,
    createdByKind: row.createdByKind,
    createdById: row.createdById,
    ownerAgentId: row.ownerAgentId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
  };
}

function toVersionRecord(row: PageVersionRow): PageVersionRecord {
  const source =
    row.source ??
    (row.authorKind === "routine"
      ? "schedule"
      : row.authorKind === "agent"
        ? "agent"
        : "person");
  return {
    id: row.id,
    pageId: row.pageId,
    version: row.version,
    document: row.document,
    authorKind: row.authorKind,
    authorId: row.authorId,
    source,
    actorId: row.actorId || row.authorId,
    tokensUsed: row.tokensUsed ?? 0,
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
  };
}

function toCommentRecord(row: PageCommentRow): PageCommentRecord {
  return {
    id: row.id,
    pageId: row.pageId,
    blockId: row.blockId,
    authorId: row.authorId,
    text: row.text,
    status: row.status,
    appliedVersion: row.appliedVersion,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function validTitle(raw: string): string {
  const title = raw.replace(/\s+/g, " ").trim();
  if (!title) {
    throw new PageValidationError(
      "A página precisa de um título.",
      "missing_title",
    );
  }
  if (Array.from(title).length > MAX_PAGE_TITLE_CHARS) {
    throw new PageValidationError(
      `O título pode ter no máximo ${MAX_PAGE_TITLE_CHARS} caracteres.`,
      "title_too_long",
    );
  }
  return title;
}

/**
 * Filters raw approval requests to the read-only items the requesting person is allowed to see.
 * Never exposes execution continuations or lets the page approve/deny directly.
 */
export function filterVisibleApprovals(
  actorId: string,
  records: readonly ApprovalRecord[],
  options: { botIds?: ReadonlySet<string> } = {},
): PageApprovalItem[] {
  return records
    .filter((record) => {
      if (record.ownerUserId !== actorId) return false;
      if (record.status !== "pending") return false;
      if (
        options.botIds &&
        options.botIds.size > 0 &&
        !options.botIds.has(record.action.botId)
      ) {
        return false;
      }
      return true;
    })
    .map((record) => ({
      id: record.id,
      status: record.status,
      botId: record.action.botId,
      toolRef: record.action.toolRef,
      effect: record.action.effect,
      scope: record.action.scope,
      threadId: record.action.threadId,
      ...(record.action.policy?.reason
        ? { reason: record.action.policy.reason }
        : {}),
      createdAt:
        record.createdAt instanceof Date
          ? record.createdAt.toISOString()
          : String(record.createdAt),
    }));
}

export type PageStore = ReturnType<typeof createPageStore>;

export function createPageStore(
  database: Database,
  options: {
    listApprovals?: PageApprovalsReader;
    onDraftEdited?: (edit: {
      ownerUserId: string;
      agentId?: string | null;
      draftType: "page";
      agentDraft: string;
      humanFinal: string;
    }) => void | Promise<void>;
    listProjectTasks?: (
      projectId: string,
    ) => Promise<readonly ProjectTaskSnapshot[]>;
    canAccessConversation?: (
      actor: PageActor,
      channelId: string | null,
      threadId: string | null,
    ) => Promise<boolean>;
    onPageArchived?: (args: {
      pageId: string;
      automationId: string | null;
    }) => Promise<void> | void;
    locale?: "pt-BR" | "en";
  } = {},
) {
  const storeLocale = options.locale ?? "pt-BR";
  async function actorCanAccessProject(
    actor: PageActor,
    projectId: string,
  ): Promise<boolean> {
    if (actor.role === "admin") {
      const [proj] = await database
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, projectId))
        .limit(1);
      return Boolean(proj);
    }
    const [member] = await database
      .select({ projectId: projectMembers.projectId })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, actor.id),
        ),
      )
      .limit(1);
    if (member) return true;
    const [owned] = await database
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(eq(projects.id, projectId), eq(projects.ownerUserId, actor.id)),
      )
      .limit(1);
    return Boolean(owned);
  }

  async function agentCanAccessProject(
    agentId: string,
    projectId: string,
  ): Promise<boolean> {
    const [row] = await database
      .select({ projectId: projectAgents.projectId })
      .from(projectAgents)
      .where(
        and(
          eq(projectAgents.projectId, projectId),
          eq(projectAgents.agentId, agentId),
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  async function actorProjectIds(actor: PageActor): Promise<Set<string>> {
    if (actor.role === "admin") {
      const all = await database.select({ id: projects.id }).from(projects);
      return new Set(all.map((p) => p.id));
    }
    const [memberships, owned] = await Promise.all([
      database
        .select({ projectId: projectMembers.projectId })
        .from(projectMembers)
        .where(eq(projectMembers.userId, actor.id)),
      database
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.ownerUserId, actor.id)),
    ]);
    const ids = new Set<string>();
    for (const m of memberships) ids.add(m.projectId);
    for (const p of owned) ids.add(p.id);
    return ids;
  }

  async function actorCanAccessConversation(
    actor: PageActor,
    channelId: string | null,
    threadId: string | null,
  ): Promise<boolean> {
    if (options.canAccessConversation) {
      return await options.canAccessConversation(actor, channelId, threadId);
    }
    if (!channelId && !threadId) return false;
    if (channelId) {
      const [membership] = await database
        .select({ channelId: channelMemberships.channelId })
        .from(channelMemberships)
        .where(
          and(
            eq(channelMemberships.channelId, channelId),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .limit(1);
      if (membership) return true;
      const [mapping] = await database
        .select({ channelId: intelligenceChannelMappings.channelId })
        .from(intelligenceChannelMappings)
        .where(
          and(
            eq(intelligenceChannelMappings.channelId, channelId),
            eq(intelligenceChannelMappings.userId, actor.id),
          ),
        )
        .limit(1);
      if (mapping) return true;
    }
    if (threadId) {
      const [mapping] = await database
        .select({ threadId: intelligenceChannelMappings.threadId })
        .from(intelligenceChannelMappings)
        .where(
          and(
            eq(intelligenceChannelMappings.threadId, threadId),
            eq(intelligenceChannelMappings.userId, actor.id),
          ),
        )
        .limit(1);
      if (mapping) return true;
    }
    return false;
  }

  async function assertDataSourceAccess(input: {
    document: PageDocument;
    actor?: PageActor;
    agentId?: string;
    pageProjectId?: string | null;
  }): Promise<void> {
    const dsProjectIds = collectDataSourceProjectIds(input.document);
    for (const dsProjectId of dsProjectIds) {
      if (
        input.actor &&
        !(await actorCanAccessProject(input.actor, dsProjectId))
      ) {
        throw new PageNotFoundError();
      }
      if (
        input.agentId &&
        !(await agentCanAccessProject(input.agentId, dsProjectId))
      ) {
        throw new PagePermissionError(
          "Este agente não tem acesso ao projeto referenciado nos dados vivos.",
        );
      }
      // A project page shows its blocks to every member of that project, so a
      // block may only read that same project: another project's tasks would
      // reach people who cannot open that project.
      if (input.pageProjectId && dsProjectId !== input.pageProjectId) {
        throw new PagePermissionError(
          "Um bloco de dados vivos só pode ler as tarefas do projeto da página.",
        );
      }
    }
  }

  async function populateDocumentDataSources(
    document: PageDocument,
    fallbackProjectId: string | null,
  ): Promise<PageDocument> {
    if (!options.listProjectTasks || !hasDataSourceBlocks(document)) {
      return document;
    }
    const targetProjects = new Set<string>(
      collectDataSourceProjectIds(document),
    );
    if (fallbackProjectId) targetProjects.add(fallbackProjectId);
    if (targetProjects.size === 0) return document;
    const cache = new Map<string, readonly ProjectTaskSnapshot[]>();
    for (const pid of targetProjects) {
      cache.set(pid, await options.listProjectTasks(pid));
    }
    const result = recalculatePageDataBlocks(
      document,
      (pid) => cache.get(pid) ?? [],
      undefined,
      { locale: storeLocale },
    );
    return result.changed ? result.document : document;
  }

  async function resolveActorNames(
    rows: readonly PageVersionRow[],
  ): Promise<Map<string, string>> {
    const lookupIds = new Set<string>();
    for (const row of rows) {
      const source =
        row.source ??
        (row.authorKind === "routine"
          ? "schedule"
          : row.authorKind === "agent"
            ? "agent"
            : "person");
      if (source === "event" || source === "schedule") continue;
      const id = row.actorId || row.authorId;
      if (id) lookupIds.add(id);
    }
    const map = new Map<string, string>();
    if (lookupIds.size === 0) return map;
    const ids = [...lookupIds];
    const [userRows, agentRows] = await Promise.all([
      database
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, ids)),
      database
        .select({ id: agents.id, name: agents.name })
        .from(agents)
        .where(inArray(agents.id, ids)),
    ]);
    for (const u of userRows) {
      if (u.name) map.set(u.id, u.name);
    }
    for (const a of agentRows) {
      if (a.name && !map.has(a.id)) map.set(a.id, a.name);
    }
    return map;
  }

  function actorNameForVersion(
    row: PageVersionRow,
    names: ReadonlyMap<string, string>,
  ): string {
    const source =
      row.source ??
      (row.authorKind === "routine"
        ? "schedule"
        : row.authorKind === "agent"
          ? "agent"
          : "person");
    if (source === "event") {
      return storeLocale === "en" ? "By event" : "Por evento";
    }
    if (source === "schedule") {
      return storeLocale === "en" ? "By schedule" : "Por horário";
    }
    const id = row.actorId || row.authorId;
    return names.get(id) ?? id;
  }

  async function enrichPageSummaries(
    rows: readonly PageRow[],
  ): Promise<PageSummary[]> {
    if (rows.length === 0) return [];
    const pageIds = rows.map((r) => r.id);
    const [routineRows, commentCounts] = await Promise.all([
      database
        .select({
          pageId: routines.pageId,
          cron: routines.cron,
          timezone: routines.timezone,
          enabled: routines.enabled,
          createdAt: routines.createdAt,
        })
        .from(routines)
        .where(inArray(routines.pageId, pageIds))
        .orderBy(desc(routines.createdAt)),
      database
        .select({
          pageId: pageComments.pageId,
          count: sql<number>`count(*)::int`,
        })
        .from(pageComments)
        .where(
          and(
            inArray(pageComments.pageId, pageIds),
            eq(pageComments.status, "applied"),
          ),
        )
        .groupBy(pageComments.pageId),
    ]);
    const refreshByPage = new Map<
      string,
      { cron: string; timezone: string; enabled: boolean }
    >();
    for (const r of routineRows) {
      if (r.pageId && !refreshByPage.has(r.pageId)) {
        refreshByPage.set(r.pageId, {
          cron: r.cron,
          timezone: r.timezone,
          enabled: r.enabled,
        });
      }
    }
    // The oldest routine still on is the schedule a list shows as refreshCron.
    const enabledCronByPage = new Map<string, string>();
    for (const r of [...routineRows].reverse()) {
      if (r.pageId && r.enabled && !enabledCronByPage.has(r.pageId)) {
        enabledCronByPage.set(r.pageId, r.cron);
      }
    }
    const appliedByPage = new Map<string, number>();
    for (const c of commentCounts) {
      appliedByPage.set(c.pageId, Number(c.count ?? 0));
    }
    return rows.map((row) => ({
      ...toPageSummary(row),
      refreshCron: enabledCronByPage.get(row.id) ?? null,
      refresh: refreshByPage.get(row.id) ?? null,
      appliedComments: appliedByPage.get(row.id) ?? 0,
    }));
  }

  async function loadPageForActor(
    actor: PageActor,
    pageId: string,
  ): Promise<PageRow> {
    const [row] = await database
      .select()
      .from(pages)
      .where(eq(pages.id, pageId))
      .limit(1);
    if (!row) throw new PageNotFoundError();
    if (row.ownerScope === "draft") {
      if (row.createdById === actor.id) {
        return row;
      }
      if (
        (row.channelId || row.threadId) &&
        (await actorCanAccessConversation(actor, row.channelId, row.threadId))
      ) {
        return row;
      }
      throw new PageNotFoundError();
    }
    if (row.ownerScope === "business") {
      const isBusinessAllowed =
        actor.role === "admin" || row.createdById === actor.id;
      if (!isBusinessAllowed) {
        throw new PageNotFoundError();
      }
      return row;
    }
    if (row.ownerScope === "project") {
      if (
        !row.projectId ||
        !(await actorCanAccessProject(actor, row.projectId))
      ) {
        throw new PageNotFoundError();
      }
    }
    return row;
  }

  async function loadPageForAgent(
    agentId: string,
    pageId: string,
  ): Promise<PageRow> {
    const [row] = await database
      .select()
      .from(pages)
      .where(eq(pages.id, pageId))
      .limit(1);
    if (!row) throw new PageNotFoundError();
    if (row.ownerScope === "project") {
      if (
        !row.projectId ||
        !(await agentCanAccessProject(agentId, row.projectId))
      ) {
        throw new PagePermissionError(
          "Este agente não tem acesso ao projeto desta página.",
        );
      }
    }
    return row;
  }

  async function refreshScheduleFor(
    pageId: string,
  ): Promise<PageRefreshSchedule | null> {
    const [routine] = await database
      .select({
        id: routines.id,
        cron: routines.cron,
        timezone: routines.timezone,
        enabled: routines.enabled,
        nextRunAt: routines.nextRunAt,
        lastRunAt: routines.lastRunAt,
      })
      .from(routines)
      .where(eq(routines.pageId, pageId))
      .orderBy(desc(routines.createdAt))
      .limit(1);
    if (!routine) return null;
    const [inFlight] = await database
      .select({ id: routineRuns.id })
      .from(routineRuns)
      .where(
        and(eq(routineRuns.routineId, routine.id), isNull(routineRuns.status)),
      )
      .limit(1);
    return {
      routineId: routine.id,
      cron: routine.cron,
      timezone: routine.timezone,
      enabled: routine.enabled,
      nextRunAt: routine.nextRunAt ? routine.nextRunAt.toISOString() : null,
      lastRunAt: routine.lastRunAt ? routine.lastRunAt.toISOString() : null,
      updating: Boolean(inFlight),
    };
  }

  async function projectBotIds(projectId: string | null): Promise<Set<string>> {
    if (!projectId) return new Set();
    const rows = await database
      .select({ agentId: projectAgents.agentId })
      .from(projectAgents)
      .where(eq(projectAgents.projectId, projectId));
    return new Set(rows.map((r) => r.agentId));
  }

  return {
    actorCanAccessProject,
    agentCanAccessProject,

    async listPages(
      actor: PageActor,
      filters: { projectId?: string; includeArchived?: boolean } = {},
    ): Promise<PageSummary[]> {
      if (filters.projectId) {
        if (!(await actorCanAccessProject(actor, filters.projectId))) {
          throw new PageNotFoundError();
        }
        const conditions = [eq(pages.projectId, filters.projectId)];
        if (!filters.includeArchived) conditions.push(isNull(pages.archivedAt));
        const rows = await database
          .select()
          .from(pages)
          .where(and(...conditions))
          .orderBy(desc(pages.updatedAt));
        return await enrichPageSummaries(rows);
      }

      const allowedProjects = await actorProjectIds(actor);
      const scopeCondition =
        allowedProjects.size > 0
          ? or(
              eq(pages.ownerScope, "business"),
              inArray(pages.projectId, [...allowedProjects]),
            )
          : eq(pages.ownerScope, "business");

      const conditions = [scopeCondition];
      if (!filters.includeArchived) conditions.push(isNull(pages.archivedAt));
      const rows = await database
        .select()
        .from(pages)
        .where(and(...conditions))
        .orderBy(desc(pages.updatedAt));
      return await enrichPageSummaries(rows);
    },

    async createPage(input: {
      ownerScope: PageOwnerScope;
      projectId?: string | null;
      channelId?: string | null;
      threadId?: string | null;
      title: string;
      document: unknown;
      createdByKind: PageAuthorKind;
      createdById: string;
      source?: import("@openbot/shared/pages").PageVersionSource;
      tokensUsed?: number;
      ownerAgentId?: string | null;
      reason?: string | null;
      actor?: PageActor;
      agentId?: string;
    }): Promise<{ page: PageSummary; version: PageVersionRecord }> {
      const title = validTitle(input.title);
      const projectId =
        input.ownerScope === "project"
          ? (input.projectId?.trim() ?? null)
          : null;
      if (input.ownerScope === "project" && !projectId) {
        throw new PageValidationError(
          'Páginas de escopo "project" exigem projectId.',
          "missing_project_id",
        );
      }
      if (projectId) {
        if (
          input.actor &&
          !(await actorCanAccessProject(input.actor, projectId))
        ) {
          throw new PageNotFoundError();
        }
        if (
          input.agentId &&
          !(await agentCanAccessProject(input.agentId, projectId))
        ) {
          throw new PagePermissionError(
            "Este agente não tem acesso ao projeto informado.",
          );
        }
        const ownerAgentId = input.ownerAgentId?.trim() || null;
        if (
          ownerAgentId &&
          ownerAgentId !== input.agentId &&
          !(await agentCanAccessProject(ownerAgentId, projectId))
        ) {
          throw new PagePermissionError(
            "Este agente não tem acesso ao projeto informado.",
          );
        }
      }

      const channelId = input.channelId?.trim() || null;
      const threadId = input.threadId?.trim() || null;
      if (input.actor && (channelId || threadId)) {
        const canJoin = await actorCanAccessConversation(
          input.actor,
          channelId,
          threadId,
        );
        if (!canJoin) {
          throw new PageNotFoundError();
        }
      }

      const sanitized = sanitizePageDocument(input.document);
      await assertDataSourceAccess({
        document: sanitized,
        pageProjectId: projectId,
        ...(input.actor ? { actor: input.actor } : {}),
        ...(input.agentId ? { agentId: input.agentId } : {}),
      });
      const document = await populateDocumentDataSources(sanitized, projectId);
      const pageId = `page_${crypto.randomUUID()}`;
      const versionId = `page_ver_${crypto.randomUUID()}`;
      const source =
        input.source ??
        (input.createdByKind === "routine"
          ? "schedule"
          : input.createdByKind === "agent"
            ? "agent"
            : "person");
      const tokensUsed = input.tokensUsed ?? 0;

      const result = await database.transaction(async (tx) => {
        const [pageRow] = await tx
          .insert(pages)
          .values({
            id: pageId,
            ownerScope: input.ownerScope,
            projectId,
            status: input.ownerScope === "draft" ? "draft" : "saved",
            channelId,
            threadId,
            title,
            currentVersion: 1,
            createdByKind: input.createdByKind,
            createdById: input.createdById,
            ownerAgentId:
              input.ownerAgentId ??
              (input.createdByKind === "agent" ? input.createdById : null),
          })
          .returning();
        const [versionRow] = await tx
          .insert(pageVersions)
          .values({
            id: versionId,
            pageId,
            version: 1,
            document,
            authorKind: input.createdByKind,
            authorId: input.createdById,
            source,
            actorId: input.createdById,
            tokensUsed,
            reason: input.reason ?? "criação inicial",
          })
          .returning();
        if (!pageRow || !versionRow) {
          throw new Error("creating live page returned no row");
        }
        return {
          page: toPageSummary(pageRow),
          version: toVersionRecord(versionRow),
        };
      });
      return result;
    },

    async saveDraftToProject(input: {
      actor: PageActor;
      pageId: string;
      title: string;
      projectId: string;
      automationId?: string | null;
    }): Promise<PageSummary> {
      const existing = await loadPageForActor(input.actor, input.pageId);
      if (!(await actorCanAccessProject(input.actor, input.projectId))) {
        throw new PageNotFoundError();
      }
      const title = validTitle(input.title);
      const [currentVersionRow] = await database
        .select()
        .from(pageVersions)
        .where(
          and(
            eq(pageVersions.pageId, existing.id),
            eq(pageVersions.version, existing.currentVersion),
          ),
        )
        .limit(1);

      let nextDocument: PageDocument | null = null;
      if (
        currentVersionRow &&
        hasDataSourceBlocks(currentVersionRow.document)
      ) {
        const rewritten = rewriteDataSourceProjectId(
          currentVersionRow.document,
          input.projectId,
        );
        const recomputed = await populateDocumentDataSources(
          rewritten,
          input.projectId,
        );
        if (
          JSON.stringify(recomputed) !==
          JSON.stringify(currentVersionRow.document)
        ) {
          nextDocument = recomputed;
        }
      }

      const updated = await database.transaction(async (tx) => {
        const nextVersion = nextDocument
          ? existing.currentVersion + 1
          : existing.currentVersion;
        if (nextDocument) {
          await tx.insert(pageVersions).values({
            id: `page_ver_${crypto.randomUUID()}`,
            pageId: existing.id,
            version: nextVersion,
            document: nextDocument,
            authorKind: "person",
            authorId: input.actor.id,
            source: "event",
            actorId: input.actor.id,
            tokensUsed: 0,
            reason: "dados vinculados ao projeto de destino",
          });
        }
        const [row] = await tx
          .update(pages)
          .set({
            ownerScope: "project",
            projectId: input.projectId,
            status: "saved",
            title,
            currentVersion: nextVersion,
            automationId: input.automationId ?? existing.automationId ?? null,
            updatedAt: new Date(),
          })
          .where(eq(pages.id, existing.id))
          .returning();
        return row;
      });
      if (!updated) throw new PageNotFoundError();
      return toPageSummary(updated);
    },

    async archivePage(actor: PageActor, pageId: string): Promise<PageSummary> {
      const existing = await loadPageForActor(actor, pageId);
      const now = new Date();
      const [updated] = await database
        .update(pages)
        .set({
          archivedAt: now,
          updatedAt: now,
        })
        .where(eq(pages.id, existing.id))
        .returning();
      if (!updated) throw new PageNotFoundError();
      if (existing.automationId && options.onPageArchived) {
        await options.onPageArchived({
          pageId: existing.id,
          automationId: existing.automationId,
        });
      }
      return toPageSummary(updated);
    },

    async getPage(actor: PageActor, pageId: string): Promise<PageDetail> {
      const row = await loadPageForActor(actor, pageId);
      const [[versionRow], commentRows, refresh, botIds, rawApprovals] =
        await Promise.all([
          database
            .select()
            .from(pageVersions)
            .where(
              and(
                eq(pageVersions.pageId, row.id),
                eq(pageVersions.version, row.currentVersion),
              ),
            )
            .limit(1),
          database
            .select()
            .from(pageComments)
            .where(eq(pageComments.pageId, row.id))
            .orderBy(desc(pageComments.createdAt)),
          refreshScheduleFor(row.id),
          projectBotIds(row.projectId),
          options.listApprovals
            ? options.listApprovals(actor.id).catch(() => [])
            : Promise.resolve([]),
        ]);
      if (!versionRow) throw new PageNotFoundError();
      const approvals = filterVisibleApprovals(actor.id, rawApprovals, {
        ...(row.ownerScope === "project" && botIds.size > 0
          ? { botIds }
          : row.ownerAgentId
            ? { botIds: new Set([row.ownerAgentId]) }
            : {}),
      });
      const names = await resolveActorNames([versionRow]);
      const mappedVersion = toVersionRecord(versionRow);
      return {
        ...toPageSummary(row),
        document: versionRow.document,
        sources: collectDocumentSources(versionRow.document),
        refresh,
        approvals,
        comments: commentRows.map(toCommentRecord),
        lastVersion: {
          version: mappedVersion.version,
          source: mappedVersion.source,
          actorId: mappedVersion.actorId,
          actorName: actorNameForVersion(versionRow, names),
          tokensUsed: mappedVersion.tokensUsed,
          updatedAt: mappedVersion.createdAt,
        },
      };
    },

    async getPageForAgent(
      agentId: string,
      pageId: string,
    ): Promise<{ page: PageSummary; document: PageDocument }> {
      const row = await loadPageForAgent(agentId, pageId);
      const [versionRow] = await database
        .select()
        .from(pageVersions)
        .where(
          and(
            eq(pageVersions.pageId, row.id),
            eq(pageVersions.version, row.currentVersion),
          ),
        )
        .limit(1);
      if (!versionRow) throw new PageNotFoundError();
      return {
        page: toPageSummary(row),
        document: versionRow.document,
      };
    },

    async updateDocument(input: {
      pageId: string;
      expectedVersion: number;
      document: unknown;
      title?: string;
      authorKind: PageAuthorKind;
      authorId: string;
      source?: import("@openbot/shared/pages").PageVersionSource;
      tokensUsed?: number;
      reason?: string | null;
      actor?: PageActor;
      agentId?: string;
    }): Promise<{ page: PageSummary; version: PageVersionRecord }> {
      let pageProjectId: string | null = null;
      if (input.actor) {
        pageProjectId = (await loadPageForActor(input.actor, input.pageId))
          .projectId;
      } else if (input.agentId) {
        pageProjectId = (await loadPageForAgent(input.agentId, input.pageId))
          .projectId;
      } else {
        const [own] = await database
          .select({ projectId: pages.projectId })
          .from(pages)
          .where(eq(pages.id, input.pageId))
          .limit(1);
        pageProjectId = own?.projectId ?? null;
      }

      const document = sanitizePageDocument(input.document);
      await assertDataSourceAccess({
        document,
        pageProjectId,
        ...(input.actor ? { actor: input.actor } : {}),
        ...(input.agentId ? { agentId: input.agentId } : {}),
      });
      const nextTitle =
        input.title !== undefined ? validTitle(input.title) : undefined;
      const source =
        input.source ??
        (input.authorKind === "routine"
          ? "schedule"
          : input.authorKind === "agent"
            ? "agent"
            : "person");
      const tokensUsed = input.tokensUsed ?? 0;

      let previousAgentDraft: {
        agentId: string | null;
        text: string;
      } | null = null;
      const result = await database.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(pages)
          .where(eq(pages.id, input.pageId))
          .for("update")
          .limit(1);
        if (!locked) throw new PageNotFoundError();
        if (locked.currentVersion !== input.expectedVersion) {
          throw new PageVersionConflictError(
            input.expectedVersion,
            locked.currentVersion,
          );
        }

        if (options.onDraftEdited && input.authorKind === "person") {
          const [prevVersion] = await tx
            .select()
            .from(pageVersions)
            .where(
              and(
                eq(pageVersions.pageId, locked.id),
                eq(pageVersions.version, locked.currentVersion),
              ),
            )
            .limit(1);
          if (prevVersion && prevVersion.authorKind === "agent") {
            previousAgentDraft = {
              agentId: prevVersion.authorId ?? locked.ownerAgentId ?? null,
              text: serializePageDocumentText(prevVersion.document),
            };
          }
        }

        const nextVersion = locked.currentVersion + 1;
        const [versionRow] = await tx
          .insert(pageVersions)
          .values({
            id: `page_ver_${crypto.randomUUID()}`,
            pageId: locked.id,
            version: nextVersion,
            document,
            authorKind: input.authorKind,
            authorId: input.authorId,
            source,
            actorId: input.authorId,
            tokensUsed,
            reason: input.reason ?? null,
          })
          .returning();
        const [updatedPage] = await tx
          .update(pages)
          .set({
            currentVersion: nextVersion,
            ...(nextTitle !== undefined ? { title: nextTitle } : {}),
            updatedAt: new Date(),
          })
          .where(eq(pages.id, locked.id))
          .returning();
        if (!versionRow || !updatedPage) {
          throw new Error("updating live page returned no row");
        }
        return {
          page: toPageSummary(updatedPage),
          version: toVersionRecord(versionRow),
        };
      });
      const captured = previousAgentDraft as {
        agentId: string | null;
        text: string;
      } | null;
      if (captured && options.onDraftEdited) {
        void Promise.resolve(
          options.onDraftEdited({
            ownerUserId: input.authorId,
            agentId: captured.agentId,
            draftType: "page",
            agentDraft: captured.text,
            humanFinal: serializePageDocumentText(document),
          }),
        ).catch(() => undefined);
      }
      return result;
    },

    async listVersions(
      actor: PageActor,
      pageId: string,
    ): Promise<PageVersionRecord[]> {
      await loadPageForActor(actor, pageId);
      const rows = await database
        .select()
        .from(pageVersions)
        .where(eq(pageVersions.pageId, pageId))
        .orderBy(desc(pageVersions.version));
      const names = await resolveActorNames(rows);
      return rows.map((row) => ({
        ...toVersionRecord(row),
        actorName: actorNameForVersion(row, names),
      }));
    },

    async listVersionsPage(
      actor: PageActor,
      pageId: string,
      query: { before?: number; limit?: number } = {},
    ): Promise<{
      versions: PageVersionRecord[];
      nextBefore: number | null;
      hasMore: boolean;
    }> {
      await loadPageForActor(actor, pageId);
      const limit = Math.min(100, Math.max(1, Math.floor(query.limit ?? 50)));
      const conditions = [eq(pageVersions.pageId, pageId)];
      if (
        typeof query.before === "number" &&
        Number.isInteger(query.before) &&
        query.before > 0
      ) {
        conditions.push(lt(pageVersions.version, query.before));
      }
      const rows = await database
        .select()
        .from(pageVersions)
        .where(and(...conditions))
        .orderBy(desc(pageVersions.version))
        .limit(limit + 1);
      const hasMore = rows.length > limit;
      const slice = hasMore ? rows.slice(0, limit) : rows;
      const names = await resolveActorNames(slice);
      const versions = slice.map((row) => ({
        ...toVersionRecord(row),
        actorName: actorNameForVersion(row, names),
      }));
      const nextBefore =
        hasMore && slice.length > 0
          ? (slice[slice.length - 1]?.version ?? null)
          : null;
      return { versions, nextBefore, hasMore };
    },

    async restoreVersion(
      actor: PageActor,
      pageId: string,
      targetVersion: number,
    ): Promise<{ page: PageSummary; version: PageVersionRecord }> {
      await loadPageForActor(actor, pageId);
      if (!Number.isInteger(targetVersion) || targetVersion < 1) {
        throw new PageValidationError(
          "Número de versão inválido para restauração.",
          "invalid_version",
        );
      }

      return await database.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(pages)
          .where(eq(pages.id, pageId))
          .for("update")
          .limit(1);
        if (!locked) throw new PageNotFoundError();

        const [target] = await tx
          .select()
          .from(pageVersions)
          .where(
            and(
              eq(pageVersions.pageId, pageId),
              eq(pageVersions.version, targetVersion),
            ),
          )
          .limit(1);
        if (!target) {
          throw new PageNotFoundError(
            `Versão v${targetVersion} não encontrada nesta página.`,
          );
        }

        const sanitized = sanitizePageDocument(target.document);
        const nextVersion = locked.currentVersion + 1;
        const [versionRow] = await tx
          .insert(pageVersions)
          .values({
            id: `page_ver_${crypto.randomUUID()}`,
            pageId: locked.id,
            version: nextVersion,
            document: sanitized,
            authorKind: "person",
            authorId: actor.id,
            source: "person",
            actorId: actor.id,
            tokensUsed: 0,
            reason: `restaurada da versão v${targetVersion}`,
          })
          .returning();
        const [updatedPage] = await tx
          .update(pages)
          .set({
            currentVersion: nextVersion,
            updatedAt: new Date(),
          })
          .where(eq(pages.id, locked.id))
          .returning();
        if (!versionRow || !updatedPage) {
          throw new Error("restoring live page version returned no row");
        }
        return {
          page: toPageSummary(updatedPage),
          version: toVersionRecord(versionRow),
        };
      });
    },

    async createComment(
      actor: PageActor,
      input: { pageId: string; blockId: string; text: string },
    ): Promise<{
      comment: PageCommentRecord;
      page: PageSummary;
      document: PageDocument;
    }> {
      const pageRow = await loadPageForActor(actor, input.pageId);
      const text = input.text.trim();
      if (!text) {
        throw new PageValidationError(
          "O comentário não pode ficar vazio.",
          "empty_comment",
        );
      }
      if (Array.from(text).length > MAX_PAGE_COMMENT_CHARS) {
        throw new PageValidationError(
          `O comentário pode ter no máximo ${MAX_PAGE_COMMENT_CHARS} caracteres.`,
          "comment_too_long",
        );
      }

      const [versionRow] = await database
        .select()
        .from(pageVersions)
        .where(
          and(
            eq(pageVersions.pageId, pageRow.id),
            eq(pageVersions.version, pageRow.currentVersion),
          ),
        )
        .limit(1);
      if (!versionRow) throw new PageNotFoundError();
      if (!findBlockById(versionRow.document.blocks, input.blockId)) {
        throw new PageValidationError(
          `Bloco "${input.blockId}" não encontrado na página.`,
          "block_not_found",
        );
      }

      const [commentRow] = await database
        .insert(pageComments)
        .values({
          id: `page_comment_${crypto.randomUUID()}`,
          pageId: pageRow.id,
          blockId: input.blockId,
          authorId: actor.id,
          text,
          status: "applying",
        })
        .returning();
      if (!commentRow)
        throw new Error("inserting page comment returned no row");
      emitInternalAutomationEvent({
        id: `page_comment_${commentRow.id}`,
        type: "page.commented",
        projectId: pageRow.projectId ?? null,
        agentId: pageRow.ownerAgentId ?? null,
        payload: {
          pageId: pageRow.id,
          commentId: commentRow.id,
          blockId: input.blockId,
          authorId: actor.id,
        },
      });
      return {
        comment: toCommentRecord(commentRow),
        page: toPageSummary(pageRow),
        document: versionRow.document,
      };
    },

    async finishComment(
      commentId: string,
      update: {
        status: "applied" | "failed";
        appliedVersion?: number | null;
        error?: string | null;
      },
    ): Promise<PageCommentRecord> {
      const [row] = await database
        .update(pageComments)
        .set({
          status: update.status,
          appliedVersion: update.appliedVersion ?? null,
          error: update.error ?? null,
          updatedAt: new Date(),
        })
        .where(eq(pageComments.id, commentId))
        .returning();
      if (!row) throw new PageNotFoundError("Comentário não encontrado.");
      return toCommentRecord(row);
    },
  };
}
