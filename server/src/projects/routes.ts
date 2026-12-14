import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AgentProfileStore } from "../agents/profile-store";
import type { AgentActor, AgentProfile } from "../agents/profile-types";
import {
  type AuditEventType,
  type AuditStore,
  recordAuditEvent,
} from "../audit";
import type { AppVariables } from "../auth/guards";
import { type ChannelStore, channelSummaryDto } from "../channels/routes";
import type { Database } from "../db/client";
import {
  agents,
  attachments,
  boards,
  channelMemberships,
  channels,
  pages,
  projectAgents,
  projectMembers,
  projects,
  revokedAccess,
  users,
} from "../db/schema";
import { parsePageLimit } from "../paging";

/**
 * The icon ids the project picker offers. The browser repeats this list; the server refuses
 * anything else so a project cannot hold a name the picker cannot draw.
 */
export const PROJECT_ICONS = [
  "folder",
  "briefcase",
  "home",
  "lightbulb",
  "rocket",
  "palette",
  "flask",
  "book",
  "sprout",
  "star",
  "wrench",
] as const;

export type ProjectIcon = (typeof PROJECT_ICONS)[number];

const MAX_NAME = 80;
const MAX_DESCRIPTION = 300;
const MAX_INSTRUCTIONS = 4000;
const DEFAULT_FILE_PAGE = 50;
const MAX_FILE_PAGE = 200;

export type ProjectRoutesDeps = {
  database: Database;
  profiles: AgentProfileStore;
  channels: ChannelStore;
  auditStore?: AuditStore;
  /**
   * Whether an id is a person of this deployment (#409). A project member has to be somebody who can
   * sign in here; without this, adding a member would accept any string and a typo would sit in the
   * table looking like a person.
   */
  personExists?: (userId: string) => Promise<boolean>;
};

type ProjectRow = {
  id: string;
  name: string;
  icon: string | null;
  description: string;
  instructions: string;
  ownerUserId: string | null;
  ownerName: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type ProjectSummary = {
  id: string;
  name: string;
  icon: ProjectIcon | null;
  description: string;
  owner: { id: string; name: string } | null;
  agentCount: number;
  channelCount: number;
  fileCount: number;
  lastActivityAt: string | null;
  canManage: boolean;
};

type ProjectAgent = {
  id: string;
  name: string;
  title: string;
  avatarSeed: string;
  avatarImageUrl: string | null;
};

type ProjectDetail = ProjectSummary & {
  instructions: string;
  agents: ProjectAgent[];
};

type ProjectFile = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  channelId: string;
  channelName: string;
  uploadedBy: { id: string; name: string } | null;
};

class ProjectNotFoundError extends Error {
  constructor() {
    super("Project not found.");
    this.name = "ProjectNotFoundError";
  }
}

class ProjectManageForbiddenError extends Error {
  constructor() {
    super("Only the project's owner or an administrator can manage it.");
    this.name = "ProjectManageForbiddenError";
  }
}

function isIcon(value: unknown): value is ProjectIcon {
  return (
    typeof value === "string" &&
    (PROJECT_ICONS as readonly string[]).includes(value)
  );
}

/** Trimmed name, or the error code. A name is required and bounded like a conversation title. */
function readName(value: unknown): { ok: true; value: string } | { ok: false } {
  if (typeof value !== "string") return { ok: false };
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_NAME) return { ok: false };
  return { ok: true, value: trimmed };
}

function readText(
  value: unknown,
  max: number,
): { ok: true; value: string } | { ok: false } {
  if (typeof value !== "string" || value.length > max) return { ok: false };
  return { ok: true, value };
}

function canManage(actor: AgentActor, ownerUserId: string | null): boolean {
  return actor.role === "admin" || actor.id === ownerUserId;
}

function ownerOf(row: ProjectRow): { id: string; name: string } | null {
  return row.ownerUserId
    ? { id: row.ownerUserId, name: row.ownerName ?? row.ownerUserId }
    : null;
}

function iconOf(value: string | null): ProjectIcon | null {
  return isIcon(value) ? value : null;
}

function mapAgent(profile: AgentProfile): ProjectAgent {
  return {
    id: profile.id,
    name: profile.name,
    title: profile.title,
    avatarSeed: profile.avatarSeed,
    avatarImageUrl: profile.avatarImageUrl ?? null,
  };
}

function projectError(
  context: Context<{ Variables: AppVariables }>,
  error: unknown,
): Response {
  if (error instanceof ProjectNotFoundError)
    return context.json({ error: "project_not_found" }, 404);
  if (error instanceof ProjectManageForbiddenError)
    return context.json({ error: "project_manage_forbidden" }, 403);
  throw error;
}

function encodeFileCursor(cursor: { at: string; id: string }): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeFileCursor(
  value: string | undefined,
): { at: string; id: string } | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as { at?: unknown; id?: unknown };
    if (typeof parsed.at !== "string" || Number.isNaN(Date.parse(parsed.at)))
      return undefined;
    if (typeof parsed.id !== "string" || parsed.id.length === 0)
      return undefined;
    return { at: parsed.at, id: parsed.id };
  } catch {
    return undefined;
  }
}

export function createProjectRoutes(
  deps: ProjectRoutesDeps,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const { database, profiles, channels: channelStore } = deps;
  const routes = new Hono<{ Variables: AppVariables }>();

  const record = async (
    actor: AgentActor,
    eventType: AuditEventType,
    project: { id: string; name: string },
    payload: Record<string, unknown> = {},
  ) => {
    if (!deps.auditStore) return;
    try {
      await recordAuditEvent(deps.auditStore, {
        eventType,
        targetType: "project",
        targetId: project.id,
        actorUserId: actor.id,
        payload: { name: project.name, ...payload },
      });
    } catch (error) {
      // The change already happened. A trail that is briefly unavailable must not turn it into a
      // failed request the person would retry.
      console.error(
        JSON.stringify({
          type: "project-audit-write-failed",
          eventType,
          projectId: project.id,
          error: String(error),
        }),
      );
    }
  };

  const rowsById = async (ids: string[]): Promise<ProjectRow[]> => {
    if (ids.length === 0) return [];
    return database
      .select({
        id: projects.id,
        name: projects.name,
        icon: projects.icon,
        description: projects.description,
        instructions: projects.instructions,
        ownerUserId: projects.ownerUserId,
        ownerName: users.name,
        createdAt: projects.createdAt,
        updatedAt: projects.updatedAt,
      })
      .from(projects)
      .leftJoin(users, eq(users.id, projects.ownerUserId))
      .where(inArray(projects.id, ids));
  };

  /**
   * The counts and the last activity a project shows, all narrowed to what the caller can see.
   *
   * A project is installation-wide, but its conversations are not: every number on the card is a
   * count over the caller's own channel memberships, so a project cannot reveal that somebody else
   * is working in a conversation the caller is not part of.
   */
  const statsFor = async (actor: AgentActor, projectIds: string[]) => {
    const visible = new Set((await profiles.list(actor)).map((bot) => bot.id));
    const empty = new Map<
      string,
      {
        agentCount: number;
        channelCount: number;
        fileCount: number;
        lastActivityAt: string | null;
      }
    >();
    for (const id of projectIds)
      empty.set(id, {
        agentCount: 0,
        channelCount: 0,
        fileCount: 0,
        lastActivityAt: null,
      });
    if (projectIds.length === 0) return empty;

    const roster = await database
      .select({
        projectId: projectAgents.projectId,
        agentId: projectAgents.agentId,
      })
      .from(projectAgents)
      .where(inArray(projectAgents.projectId, projectIds));

    const channelStats = await database
      .select({
        projectId: channels.projectId,
        count: sql<number>`count(*)::int`,
        last: sql<Date | null>`max(coalesce(${channels.lastMessageAt}, ${channels.createdAt}))`,
      })
      .from(channels)
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channels.id),
          eq(channelMemberships.userId, actor.id),
        ),
      )
      .where(
        and(
          inArray(channels.projectId, projectIds),
          isNull(channels.deletedAt),
        ),
      )
      .groupBy(channels.projectId);

    const fileStats = await database
      .select({
        projectId: channels.projectId,
        count: sql<number>`count(*)::int`,
      })
      .from(attachments)
      .innerJoin(channels, eq(channels.id, attachments.channelId))
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channels.id),
          eq(channelMemberships.userId, actor.id),
        ),
      )
      .where(
        and(
          inArray(channels.projectId, projectIds),
          isNull(channels.deletedAt),
          sql`${attachments.attachedAt} is not null`,
        ),
      )
      .groupBy(channels.projectId);

    for (const row of roster) {
      const entry = empty.get(row.projectId);
      if (entry && visible.has(row.agentId)) entry.agentCount += 1;
    }
    for (const row of channelStats) {
      if (!row.projectId) continue;
      const entry = empty.get(row.projectId);
      if (!entry) continue;
      entry.channelCount = row.count;
      entry.lastActivityAt = row.last ? row.last.toISOString() : null;
    }
    for (const row of fileStats) {
      if (!row.projectId) continue;
      const entry = empty.get(row.projectId);
      if (entry) entry.fileCount = row.count;
    }
    return empty;
  };

  const summaryOf = (
    row: ProjectRow,
    actor: AgentActor,
    stats: {
      agentCount: number;
      channelCount: number;
      fileCount: number;
      lastActivityAt: string | null;
    },
  ): ProjectSummary => ({
    id: row.id,
    name: row.name,
    icon: iconOf(row.icon),
    description: row.description,
    owner: ownerOf(row),
    agentCount: stats.agentCount,
    channelCount: stats.channelCount,
    fileCount: stats.fileCount,
    lastActivityAt: stats.lastActivityAt,
    canManage: canManage(actor, row.ownerUserId),
  });

  const detailOf = async (
    actor: AgentActor,
    row: ProjectRow,
  ): Promise<ProjectDetail> => {
    const stats = await statsFor(actor, [row.id]);
    const roster = await database
      .select({ agentId: projectAgents.agentId })
      .from(projectAgents)
      .where(eq(projectAgents.projectId, row.id));
    const visible = new Map(
      (await profiles.list(actor)).map((profile) => [profile.id, profile]),
    );
    return {
      ...summaryOf(
        row,
        actor,
        stats.get(row.id) ?? {
          agentCount: 0,
          channelCount: 0,
          fileCount: 0,
          lastActivityAt: null,
        },
      ),
      instructions: row.instructions,
      agents: roster
        .map((entry) => visible.get(entry.agentId))
        .filter((profile): profile is AgentProfile => profile !== undefined)
        .map(mapAgent),
    };
  };

  /**
   * The projects this person may READ (#409).
   *
   * Private, with an invitation: the owner, the people the owner added, and administrators. The
   * owner is also a `project_members` row, so this is one query and not a union; `projects` with no
   * owner at all (an old row whose owner was deleted) is visible to administrators only, which is
   * the same answer `canManage` gives for it.
   */
  const readableIds = async (
    actor: AgentActor,
  ): Promise<Set<string> | null> => {
    if (actor.role === "admin") return null; // every project, without a query.
    const rows = await database
      .select({ projectId: projectMembers.projectId })
      .from(projectMembers)
      .where(eq(projectMembers.userId, actor.id));
    return new Set(rows.map((row) => row.projectId));
  };

  /** Reads one project, refusing with the 404 an unknown id gets when it is not this person's. */
  const findReadableRow = async (
    actor: AgentActor,
    projectId: string,
  ): Promise<ProjectRow> => {
    const readable = await readableIds(actor);
    if (readable && !readable.has(projectId)) throw new ProjectNotFoundError();
    return findRow(projectId);
  };

  const findRow = async (projectId: string): Promise<ProjectRow> => {
    const [row] = await rowsById([projectId]);
    if (!row) throw new ProjectNotFoundError();
    return row;
  };

  /**
   * Reading is open to every signed-in person: a project is the installation's grouping, and what
   * it reveals about conversations and files is decided by channel membership in `statsFor`.
   */
  routes.get("/", requireUser, async (context) => {
    try {
      const readable = await readableIds(context.var.actor);
      const rows = await database
        .select({
          id: projects.id,
          name: projects.name,
          icon: projects.icon,
          description: projects.description,
          instructions: projects.instructions,
          ownerUserId: projects.ownerUserId,
          ownerName: users.name,
          createdAt: projects.createdAt,
          updatedAt: projects.updatedAt,
        })
        .from(projects)
        .leftJoin(users, eq(users.id, projects.ownerUserId))
        // Administrators read every project; everybody else reads the ones they belong to (#409).
        .where(readable ? inArray(projects.id, [...readable]) : undefined);
      const stats = await statsFor(
        context.var.actor,
        rows.map((row) => row.id),
      );
      const list = rows
        .map((row) =>
          summaryOf(
            row,
            context.var.actor,
            stats.get(row.id) ?? {
              agentCount: 0,
              channelCount: 0,
              fileCount: 0,
              lastActivityAt: null,
            },
          ),
        )
        .sort((a, b) => {
          const at = a.lastActivityAt ?? "";
          const bt = b.lastActivityAt ?? "";
          if (at !== bt) return bt.localeCompare(at);
          return a.name.localeCompare(b.name);
        });
      return context.json({ projects: list });
    } catch (error) {
      return projectError(context, error);
    }
  });

  routes.post("/", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (body === null || typeof body !== "object")
      return context.json({ error: "invalid_project_name" }, 400);
    const name = readName(body.name);
    if (!name.ok) return context.json({ error: "invalid_project_name" }, 400);
    if (body.icon !== undefined && body.icon !== null && !isIcon(body.icon))
      return context.json({ error: "invalid_project_icon" }, 400);
    const description = readText(body.description ?? "", MAX_DESCRIPTION);
    if (!description.ok)
      return context.json({ error: "invalid_description" }, 400);
    const instructions = readText(body.instructions ?? "", MAX_INSTRUCTIONS);
    if (!instructions.ok)
      return context.json({ error: "invalid_instructions" }, 400);

    const id = `project_${crypto.randomUUID()}`;
    const actor = context.var.actor;
    /*
     * THE OWNER IS ALSO A MEMBER ROW (#409). One insert would leave a project nobody can read: the
     * list and the detail ask `project_members`, so the same transaction writes the row that makes
     * the creator able to open what they just made.
     */
    await database.transaction(async (transaction) => {
      await transaction.insert(projects).values({
        id,
        name: name.value,
        icon: isIcon(body.icon) ? body.icon : null,
        description: description.value,
        instructions: instructions.value,
        ownerUserId: actor.id,
      });
      await transaction
        .insert(projectMembers)
        .values({ projectId: id, userId: actor.id, role: "owner" })
        .onConflictDoNothing();
    });
    const row = await findRow(id);
    await record(actor, "project.created", { id, name: row.name });
    return context.json({ project: await detailOf(actor, row) }, 201);
  });

  routes.get("/:projectId", requireUser, async (context) => {
    try {
      const row = await findReadableRow(
        context.var.actor,
        context.req.param("projectId"),
      );
      return context.json({
        project: await detailOf(context.var.actor, row),
      });
    } catch (error) {
      return projectError(context, error);
    }
  });

  routes.get("/:projectId/summary", requireUser, async (context) => {
    try {
      const actor = context.var.actor;
      const row = await findReadableRow(actor, context.req.param("projectId"));
      const detail = await detailOf(actor, row);
      const recentChannelPage = await channelStore.list(actor, {
        projectId: row.id,
        limit: 5,
      });
      const recentFileRows = await database
        .select({
          id: attachments.id,
          name: attachments.name,
          mimeType: attachments.mimeType,
          sizeBytes: attachments.sizeBytes,
          createdAt: attachments.attachedAt,
          channelId: attachments.channelId,
          channelName: sql<string>`coalesce(${channels.title}, ${channels.summary}, ${channels.name})`,
          uploaderId: users.id,
          uploaderName: users.name,
        })
        .from(attachments)
        .innerJoin(channels, eq(channels.id, attachments.channelId))
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .leftJoin(users, eq(users.id, attachments.uploadedBy))
        .where(
          and(
            eq(channels.projectId, row.id),
            isNull(channels.deletedAt),
            sql`${attachments.attachedAt} is not null`,
          ),
        )
        .orderBy(desc(attachments.attachedAt), desc(attachments.id))
        .limit(5);
      return context.json({
        summary: {
          id: detail.id,
          name: detail.name,
          icon: detail.icon,
          description: detail.description,
          owner: detail.owner,
          agentCount: detail.agentCount,
          channelCount: detail.channelCount,
          fileCount: detail.fileCount,
          lastActivityAt: detail.lastActivityAt,
          canManage: detail.canManage,
          agents: detail.agents,
          recentChannels: recentChannelPage.channels.map((channel) =>
            channelSummaryDto(channel, []),
          ),
          recentFiles: recentFileRows.map((file) => ({
            id: file.id,
            name: file.name,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
            createdAt: (file.createdAt ?? new Date(0)).toISOString(),
            channelId: file.channelId,
            channelName: file.channelName,
            uploadedBy: file.uploaderId
              ? {
                  id: file.uploaderId,
                  name: file.uploaderName ?? file.uploaderId,
                }
              : null,
          })),
        },
      });
    } catch (error) {
      return projectError(context, error);
    }
  });

  /** P4: Project sidebar counts (`{ pages, boards }`), respecting project membership (404 non-member). */
  routes.get("/:projectId/counts", requireUser, async (context) => {
    try {
      const row = await findReadableRow(
        context.var.actor,
        context.req.param("projectId"),
      );
      const [[pageRow], [boardRow]] = await Promise.all([
        database
          .select({ count: sql<number>`count(*)::int` })
          .from(pages)
          .where(and(eq(pages.projectId, row.id), isNull(pages.archivedAt))),
        database
          .select({ count: sql<number>`count(*)::int` })
          .from(boards)
          .where(and(eq(boards.projectId, row.id), isNull(boards.archivedAt))),
      ]);
      return context.json({
        pages: pageRow?.count ?? 0,
        boards: boardRow?.count ?? 0,
      });
    } catch (error) {
      return projectError(context, error);
    }
  });

  routes.patch("/:projectId", requireUser, async (context) => {
    try {
      const row = await findReadableRow(
        context.var.actor,
        context.req.param("projectId"),
      );
      const actor = context.var.actor;
      if (!canManage(actor, row.ownerUserId))
        throw new ProjectManageForbiddenError();
      const body = (await context.req.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      if (body === null || typeof body !== "object")
        return context.json({ error: "no_project_fields" }, 400);
      const fields: Partial<{
        name: string;
        icon: ProjectIcon | null;
        description: string;
        instructions: string;
      }> = {};
      if (body.name !== undefined) {
        const name = readName(body.name);
        if (!name.ok)
          return context.json({ error: "invalid_project_name" }, 400);
        fields.name = name.value;
      }
      if (body.icon !== undefined) {
        if (body.icon !== null && !isIcon(body.icon))
          return context.json({ error: "invalid_project_icon" }, 400);
        fields.icon = isIcon(body.icon) ? body.icon : null;
      }
      if (body.description !== undefined) {
        const description = readText(body.description, MAX_DESCRIPTION);
        if (!description.ok)
          return context.json({ error: "invalid_description" }, 400);
        fields.description = description.value;
      }
      if (body.instructions !== undefined) {
        const instructions = readText(body.instructions, MAX_INSTRUCTIONS);
        if (!instructions.ok)
          return context.json({ error: "invalid_instructions" }, 400);
        fields.instructions = instructions.value;
      }
      if (Object.keys(fields).length === 0)
        return context.json({ error: "no_project_fields" }, 400);

      await database
        .update(projects)
        .set({ ...fields, updatedAt: new Date() })
        .where(eq(projects.id, row.id));
      const updated = await findRow(row.id);
      await record(actor, "project.updated", updated, {
        fields: Object.keys(fields),
      });
      return context.json({ project: await detailOf(actor, updated) });
    } catch (error) {
      return projectError(context, error);
    }
  });

  routes.delete("/:projectId", requireUser, async (context) => {
    try {
      const row = await findReadableRow(
        context.var.actor,
        context.req.param("projectId"),
      );
      const actor = context.var.actor;
      if (!canManage(actor, row.ownerUserId))
        throw new ProjectManageForbiddenError();
      await database.transaction(
        async (transaction) => {
          // Grouping only: the conversations, messages and attachments stay exactly where they are.
          await transaction
            .update(channels)
            .set({ projectId: null, updatedAt: new Date() })
            .where(eq(channels.projectId, row.id));
          await transaction.delete(projects).where(eq(projects.id, row.id));
        },
        { isolationLevel: "read committed" },
      );
      await record(actor, "project.deleted", row);
      return context.body(null, 204);
    } catch (error) {
      return projectError(context, error);
    }
  });

  routes.post("/:projectId/agents", requireUser, async (context) => {
    try {
      const row = await findReadableRow(
        context.var.actor,
        context.req.param("projectId"),
      );
      const actor = context.var.actor;
      if (!canManage(actor, row.ownerUserId))
        throw new ProjectManageForbiddenError();
      const body = (await context.req.json().catch(() => null)) as {
        agentId?: unknown;
      } | null;
      if (typeof body?.agentId !== "string" || body.agentId.trim().length === 0)
        return context.json({ error: "agent_not_found" }, 404);
      const agentId = body.agentId.trim();
      const profile = await profiles.get(actor, agentId);
      if (!profile) {
        // Distinguish "there is no such Bot" from "it exists but this person cannot see it" without
        // revealing anything about it beyond that distinction.
        const [exists] = await database
          .select({ id: agents.id })
          .from(agents)
          .where(eq(agents.id, agentId))
          .limit(1);
        return context.json(
          { error: exists ? "agent_not_visible" : "agent_not_found" },
          exists ? 422 : 404,
        );
      }
      await database
        .insert(projectAgents)
        .values({
          projectId: row.id,
          agentId,
          addedByUserId: actor.id,
        })
        .onConflictDoNothing();
      await record(actor, "project.agent_added", row, { agentId });
      const detail = await detailOf(actor, row);
      return context.json({ agents: detail.agents });
    } catch (error) {
      return projectError(context, error);
    }
  });

  routes.delete("/:projectId/agents/:agentId", requireUser, async (context) => {
    try {
      const row = await findReadableRow(
        context.var.actor,
        context.req.param("projectId"),
      );
      const actor = context.var.actor;
      if (!canManage(actor, row.ownerUserId))
        throw new ProjectManageForbiddenError();
      const agentId = context.req.param("agentId");
      const removed = await database
        .delete(projectAgents)
        .where(
          and(
            eq(projectAgents.projectId, row.id),
            eq(projectAgents.agentId, agentId),
          ),
        )
        .returning({ agentId: projectAgents.agentId });
      if (removed.length === 0)
        return context.json({ error: "agent_not_found" }, 404);
      await record(actor, "project.agent_removed", row, { agentId });
      return context.body(null, 204);
    } catch (error) {
      return projectError(context, error);
    }
  });

  routes.get("/:projectId/channels", requireUser, async (context) => {
    try {
      const row = await findReadableRow(
        context.var.actor,
        context.req.param("projectId"),
      );
      const url = new URL(context.req.url);
      const parsed = parsePageLimit(url.searchParams.get("limit"), 200);
      if (!parsed.ok) return context.json({ error: parsed.error }, 400);
      const page = await channelStore.list(context.var.actor, {
        projectId: row.id,
        ...(url.searchParams.get("cursor")
          ? { cursor: url.searchParams.get("cursor") as string }
          : {}),
        ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
      });
      return context.json({
        channels: page.channels.map((channel) =>
          channelSummaryDto(channel, []),
        ),
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      return projectError(context, error);
    }
  });

  routes.get("/:projectId/files", requireUser, async (context) => {
    try {
      const row = await findReadableRow(
        context.var.actor,
        context.req.param("projectId"),
      );
      const url = new URL(context.req.url);
      const parsed = parsePageLimit(
        url.searchParams.get("limit"),
        MAX_FILE_PAGE,
      );
      if (!parsed.ok) return context.json({ error: parsed.error }, 400);
      const limit = parsed.limit ?? DEFAULT_FILE_PAGE;
      const cursor = decodeFileCursor(
        url.searchParams.get("cursor") ?? undefined,
      );
      const rows = await database
        .select({
          id: attachments.id,
          name: attachments.name,
          mimeType: attachments.mimeType,
          sizeBytes: attachments.sizeBytes,
          createdAt: attachments.attachedAt,
          channelId: attachments.channelId,
          channelName: sql<string>`coalesce(${channels.title}, ${channels.summary}, ${channels.name})`,
          uploaderId: users.id,
          uploaderName: users.name,
        })
        .from(attachments)
        .innerJoin(channels, eq(channels.id, attachments.channelId))
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, context.var.actor.id),
          ),
        )
        .leftJoin(users, eq(users.id, attachments.uploadedBy))
        .where(
          and(
            eq(channels.projectId, row.id),
            isNull(channels.deletedAt),
            sql`${attachments.attachedAt} is not null`,
            cursor
              ? or(
                  lt(attachments.attachedAt, new Date(cursor.at)),
                  and(
                    eq(attachments.attachedAt, new Date(cursor.at)),
                    lt(attachments.id, cursor.id),
                  ),
                )
              : undefined,
          ),
        )
        .orderBy(desc(attachments.attachedAt), desc(attachments.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const nextCursor =
        rows.length > limit && last?.createdAt
          ? encodeFileCursor({
              at: last.createdAt.toISOString(),
              id: last.id,
            })
          : null;
      const files: ProjectFile[] = page.map((file) => ({
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        createdAt: (file.createdAt ?? new Date(0)).toISOString(),
        channelId: file.channelId,
        channelName: file.channelName,
        uploadedBy: file.uploaderId
          ? { id: file.uploaderId, name: file.uploaderName ?? file.uploaderId }
          : null,
      }));
      return context.json({ files, nextCursor });
    } catch (error) {
      return projectError(context, error);
    }
  });

  /*
   * WHO COULD BE ADDED (#409b).
   *
   * The members screen cannot use `/api/admin/people`: that route is administrator-only, and the
   * owner of a project is usually not one. This is the same question narrowed to what inviting
   * somebody needs — a person of this deployment who is still here and is not already a member — and
   * nothing else. No role, no groups, no last-seen: the screen has no business with any of it, and a
   * field that is not returned cannot be shown by accident.
   */
  routes.get("/:projectId/member-candidates", requireUser, async (context) => {
    try {
      const row = await findReadableRow(
        context.var.actor,
        context.req.param("projectId"),
      );
      /*
       * ONLY THE OWNER OR AN ADMINISTRATOR (#409b). A member who can read the project gets the same
       * 404 as somebody outside it — the route answers a management question, and "you may read this
       * project but not see who could join it" does not need a different refusal that would confirm
       * the project exists to a member probing it.
       */
      if (!canManage(context.var.actor, row.ownerUserId))
        throw new ProjectNotFoundError();
      const url = new URL(context.req.url);
      const raw = (url.searchParams.get("search") ?? "").trim();
      if (raw.length > 200)
        return context.json({ error: "invalid_search" }, 400);

      const pattern = raw ? `%${raw.replace(/[\\%_]/g, "\\$&")}%` : null;
      const candidates = await database
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          image: users.image,
        })
        .from(users)
        /*
         * ACTIVE AND OF THIS SPACE. A revoked person keeps their row and their history, and
         * `revoked_access` is keyed by address — the same test `peopleStore.list` calls `revoked` —
         * so they must not be offered as somebody to invite.
         */
        .leftJoin(
          revokedAccess,
          eq(revokedAccess.email, sql`lower(${users.email})`),
        )
        .where(
          and(
            isNull(revokedAccess.email),
            /*
             * NOT ALREADY IN IT. Written as a correlated subquery rather than a join so that the
             * existing members do not multiply the candidate rows.
             */
            sql`not exists (select 1 from project_members member where member.project_id = ${row.id} and member.user_id = ${users.id})`,
            pattern
              ? sql`(${users.email} ilike ${pattern} escape '\' or coalesce(${users.name}, '') ilike ${pattern} escape '\')`
              : undefined,
          ),
        )
        .orderBy(
          sql`lower(coalesce(${users.name}, ${users.email}))`,
          users.email,
        )
        .limit(20);
      return context.json({
        candidates: candidates.map((person) => ({
          id: person.id,
          name: person.name ?? person.email,
          email: person.email,
          image: person.image,
        })),
      });
    } catch (error) {
      return projectError(context, error);
    }
  });

  /*
   * WHO IS IN A PROJECT (#409).
   *
   * The owner is a row with role `owner`, written when the project is created and by the migration
   * for every project that already existed. Every member here is somebody of this deployment; an
   * unknown id is a 400, and a person outside it does not exist to be added.
   */

  routes.get("/:projectId/members", requireUser, async (context) => {
    try {
      const row = await findReadableRow(
        context.var.actor,
        context.req.param("projectId"),
      );
      const members = await database
        .select({
          userId: projectMembers.userId,
          role: projectMembers.role,
          name: users.name,
          email: users.email,
          createdAt: projectMembers.createdAt,
        })
        .from(projectMembers)
        .leftJoin(users, eq(users.id, projectMembers.userId))
        .where(eq(projectMembers.projectId, row.id));
      return context.json({
        members: members.map((member) => ({
          userId: member.userId,
          role: member.role,
          name: member.name ?? member.userId,
          email: member.email ?? null,
          addedAt: member.createdAt.toISOString(),
        })),
        canManage: canManage(context.var.actor, row.ownerUserId),
      });
    } catch (error) {
      return projectError(context, error);
    }
  });

  routes.post("/:projectId/members", requireUser, async (context) => {
    try {
      const row = await findReadableRow(
        context.var.actor,
        context.req.param("projectId"),
      );
      const actor = context.var.actor;
      if (!canManage(actor, row.ownerUserId))
        throw new ProjectManageForbiddenError();
      const body = (await context.req.json().catch(() => null)) as {
        userId?: unknown;
        role?: unknown;
      } | null;
      const userId = typeof body?.userId === "string" ? body.userId.trim() : "";
      if (!userId) return context.json({ error: "invalid_user" }, 400);
      // `owner` is not something an invitation grants: a project has one owner, and it is the
      // person who made it. Adding somebody makes them a member.
      const role = body?.role === "owner" ? null : "member";
      if (!role) return context.json({ error: "invalid_role" }, 400);
      if (deps.personExists && !(await deps.personExists(userId)))
        return context.json({ error: "invalid_user" }, 400);
      await database
        .insert(projectMembers)
        .values({ projectId: row.id, userId, role })
        .onConflictDoNothing();
      await record(actor, "project.member_added", row, { member: userId });
      return context.json({ member: { userId, role } }, 201);
    } catch (error) {
      return projectError(context, error);
    }
  });

  routes.delete("/:projectId/members/:userId", requireUser, async (context) => {
    try {
      const row = await findReadableRow(
        context.var.actor,
        context.req.param("projectId"),
      );
      const actor = context.var.actor;
      if (!canManage(actor, row.ownerUserId))
        throw new ProjectManageForbiddenError();
      const userId = context.req.param("userId");
      const [member] = await database
        .select({ role: projectMembers.role })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, row.id),
            eq(projectMembers.userId, userId),
          ),
        )
        .limit(1);
      if (!member) return context.json({ error: "member_not_found" }, 404);
      /*
       * THE OWNER CANNOT BE REMOVED, and the last owner cannot be removed either: a project with no
       * owner has nobody who may add people, so it would be readable by administrators only and
       * stuck that way. Transferring ownership is a later task; refusing is the honest state now.
       */
      if (member.role === "owner" || row.ownerUserId === userId)
        return context.json({ error: "owner_cannot_be_removed" }, 409);
      await database
        .delete(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, row.id),
            eq(projectMembers.userId, userId),
          ),
        );
      await record(actor, "project.member_removed", row, { member: userId });
      return context.body(null, 204);
    } catch (error) {
      return projectError(context, error);
    }
  });

  return routes;
}
