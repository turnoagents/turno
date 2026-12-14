/**
 * #746 — Linking a project to a 1:1 conversation:
 * - Routes/service to list linkable projects (with name search), link a project to a 1:1
 *   conversation (only if the caller has permission to view the project), and unlink it, with
 *   audit events (`project.updated` / `channel.project_linked` / `channel.project_unlinked`).
 * - On each turn: builds the turn context containing the project's Instructions PLUS a bounded
 *   short list of the project's files (`name`, `path`, `sizeBytes`) with line and character
 *   ceilings and a tool hint to read files on demand — NEVER the file contents.
 * - When unlinked, the very next turn receives nothing (`null`).
 */
import type {
  ConversationProjectContext,
  LinkableProjectItem,
  ProjectFileListingEntry,
} from "../../../shared/conversation-logic";
import type { AuditStore } from "../audit";

export const MAX_PROJECT_FILE_LINES = 40;
export const MAX_PROJECT_FILES_CHARS = 4_000;
export const PROJECT_TOOL_READ_HINT =
  "Use your file reading tool (read_attachment, computer_read_file, or host_read_file) with the file path when you need to read a file's contents. File contents are never included here.";

export class ProjectLinkPermissionError extends Error {
  readonly status = 403 as const;
  readonly code = "project_access_denied" as const;
  override name = "ProjectLinkPermissionError";
  constructor(
    message = "You do not have permission to view or link that project.",
  ) {
    super(message);
  }
}

export class ConversationNotDirectError extends Error {
  readonly status = 400 as const;
  readonly code = "conversation_not_direct" as const;
  override name = "ConversationNotDirectError";
  constructor(
    message = "Only a 1:1 conversation with one agent can link a project this way.",
  ) {
    super(message);
  }
}

export class ConversationNotFoundError extends Error {
  readonly status = 404 as const;
  readonly code = "conversation_not_found" as const;
  override name = "ConversationNotFoundError";
  constructor(message = "Conversation not found.") {
    super(message);
  }
}

export type RawProjectFileCandidate = {
  name: string;
  path: string;
  sizeBytes: number;
  /** Any accidental content field passed by a caller is stripped and never included. */
  content?: unknown;
  text?: unknown;
  bytes?: unknown;
};

export function formatByteSize(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes >= 0 ? Math.trunc(bytes) : 0;
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB (${safe} B)`;
  return `${(safe / (1024 * 1024)).toFixed(1)} MB (${safe} B)`;
}

/**
 * Formats a short list of project files (`name`, `path`, `sizeBytes`) under strict line and
 * character ceilings, NEVER including file contents (#746).
 */
export const MAX_PROJECT_INSTRUCTIONS_CHARS = 8_000;

function escapePromptTags(text: string): string {
  return text.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function formatProjectFilesList(
  rawFiles: readonly RawProjectFileCandidate[],
  options?: {
    maxLines?: number;
    maxChars?: number;
  },
): {
  files: ProjectFileListingEntry[];
  totalFiles: number;
  truncated: boolean;
  linesText: string;
} {
  const maxLines = Math.max(1, options?.maxLines ?? MAX_PROJECT_FILE_LINES);
  const maxChars = Math.max(80, options?.maxChars ?? MAX_PROJECT_FILES_CHARS);

  // Strip any content/text/bytes field so only metadata survives, and escape tag delimiters (P2-9).
  const sanitized: ProjectFileListingEntry[] = rawFiles.map((entry) => ({
    name: escapePromptTags(
      String(entry.name ?? "")
        .replace(/[\r\n]+/g, " ")
        .trim(),
    ),
    path: escapePromptTags(
      String(entry.path ?? "")
        .replace(/[\r\n]+/g, " ")
        .trim(),
    ),
    sizeBytes:
      typeof entry.sizeBytes === "number" && Number.isFinite(entry.sizeBytes)
        ? Math.max(0, Math.trunc(entry.sizeBytes))
        : 0,
  }));

  const kept: ProjectFileListingEntry[] = [];
  const lines: string[] = [];
  let currentChars = 0;
  let truncated = false;

  for (const file of sanitized) {
    if (kept.length >= maxLines) {
      truncated = true;
      break;
    }
    const line = `- ${file.name} | path: ${file.path} | size: ${formatByteSize(file.sizeBytes)}`;
    const nextLength =
      lines.length === 0 ? line.length : currentChars + 1 + line.length;
    if (nextLength > maxChars) {
      truncated = true;
      break;
    }
    kept.push(file);
    lines.push(line);
    currentChars = nextLength;
  }

  const omittedCount = sanitized.length - kept.length;
  if (omittedCount > 0) {
    truncated = true;
    const notice = `... (+${omittedCount} more project file${omittedCount === 1 ? "" : "s"} omitted by limit)`;
    if (currentChars + 1 + notice.length <= maxChars + 80) {
      lines.push(notice);
    }
  }

  return {
    files: kept,
    totalFiles: sanitized.length,
    truncated,
    linesText: lines.join("\n"),
  };
}

/**
 * Builds the turn prompt block for a 1:1 conversation linked to a project (#746).
 * Includes `<project_instructions>`, `<project_files>` (metadata only, bounded by lines and chars),
 * and the tool usage hint. Returns `null` when no project is linked.
 */
export function buildConversationProjectTurnContext(input: {
  projectId: string | null | undefined;
  projectName?: string | null;
  instructions?: string | null;
  files?: readonly RawProjectFileCandidate[];
  maxFileLines?: number;
  maxFileChars?: number;
  maxInstructionChars?: number;
}): ConversationProjectContext | null {
  if (!input.projectId) return null;

  const rawInstructions = input.instructions?.trim() || null;
  const maxInstr = Math.max(
    100,
    input.maxInstructionChars ?? MAX_PROJECT_INSTRUCTIONS_CHARS,
  );
  let instructions: string | null = null;
  if (rawInstructions) {
    const escaped = escapePromptTags(rawInstructions);
    instructions =
      escaped.length > maxInstr
        ? `${escaped.slice(0, maxInstr)}\n[... project instructions truncated at ${maxInstr} characters ...]`
        : escaped;
  }
  const formattedFiles = formatProjectFilesList(input.files ?? [], {
    maxLines: input.maxFileLines,
    maxChars: input.maxFileChars,
  });

  if (!instructions && formattedFiles.totalFiles === 0) {
    return null;
  }

  const sections: string[] = [];
  if (instructions) {
    sections.push(
      "<project_instructions>",
      instructions,
      "</project_instructions>",
      "These are the instructions of the project this conversation belongs to. Your role decides what you are; the project decides how this work is done; the person's own instructions still decide how they want things and win where the two conflict.",
    );
  }

  if (formattedFiles.totalFiles > 0) {
    sections.push(
      "<project_files>",
      formattedFiles.linesText,
      "</project_files>",
      PROJECT_TOOL_READ_HINT,
    );
  }

  return {
    projectId: input.projectId,
    projectName: escapePromptTags(input.projectName?.trim() || input.projectId),
    instructions,
    files: formattedFiles.files,
    totalFiles: formattedFiles.totalFiles,
    truncatedFiles: formattedFiles.truncated,
    formattedPromptBlock: sections.join("\n"),
  };
}

export type ProjectDirectoryRecord = {
  id: string;
  name: string;
  description?: string | null;
  instructions?: string | null;
  memberUserIds: readonly string[];
  files?: readonly RawProjectFileCandidate[];
};

export type DirectConversationRecord = {
  channelId: string;
  threadId: string;
  ownerUserId: string;
  agentIds: readonly string[];
  projectId: string | null;
};

/**
 * Service managing 1:1 conversation project linking, permission checks, audit logging, and
 * per-turn context resolution (#746).
 *
 * When `database` is provided (production in `server/src/index.ts`), queries and updates
 * `channels.project_id`, `projects`, `project_members`, `channel_agents`, `attachments`, and
 * `intelligence_channel_mappings` directly in Postgres while keeping the in-memory maps as a
 * cache/fallback for unit tests.
 */
export function createConversationProjectService(options?: {
  database?: {
    // biome-ignore lint/suspicious/noExplicitAny: works with Drizzle database or any SQL executor
    execute: (query: any) => Promise<any>;
  };
  projects?:
    | Map<string, ProjectDirectoryRecord>
    | (() => Promise<ProjectDirectoryRecord[]> | ProjectDirectoryRecord[]);
  conversations?: Map<string, DirectConversationRecord>;
  auditStore?: AuditStore;
  maxFileLines?: number;
  maxFileChars?: number;
}) {
  const projectsInput =
    options?.projects ?? new Map<string, ProjectDirectoryRecord>();
  const conversationsMap =
    options?.conversations ?? new Map<string, DirectConversationRecord>();

  async function loadProjectsFromDatabase(): Promise<ProjectDirectoryRecord[]> {
    if (!options?.database) return [];
    try {
      const projectRows = (await options.database.execute({
        text: `SELECT id, name, description, instructions, owner_user_id FROM projects ORDER BY name ASC`,
        values: [],
      })) as Array<Record<string, unknown>>;
      if (!Array.isArray(projectRows) || projectRows.length === 0) return [];

      const memberRows = (await options.database
        .execute({
          text: `SELECT project_id, user_id FROM project_members`,
          values: [],
        })
        .catch(() => [])) as Array<Record<string, unknown>>;
      const membersByProject = new Map<string, string[]>();
      for (const row of Array.isArray(memberRows) ? memberRows : []) {
        const pid = String(row.project_id ?? "");
        const uid = String(row.user_id ?? "");
        if (!pid || !uid) continue;
        const list = membersByProject.get(pid) ?? [];
        list.push(uid);
        membersByProject.set(pid, list);
      }
      for (const row of projectRows) {
        const pid = String(row.id ?? "");
        const ownerUid =
          typeof row.owner_user_id === "string" ? row.owner_user_id.trim() : "";
        if (!pid || !ownerUid) continue;
        const list = membersByProject.get(pid) ?? [];
        if (!list.includes(ownerUid)) list.push(ownerUid);
        membersByProject.set(pid, list);
      }

      const fileRows = (await options.database
        .execute({
          text: `
            SELECT c.project_id, a.name AS file_name, a.storage_key, a.size_bytes
            FROM attachments a
            INNER JOIN channels c ON c.id = a.channel_id
            WHERE c.project_id IS NOT NULL
            ORDER BY a.created_at DESC
          `,
          values: [],
        })
        .catch(() => [])) as Array<Record<string, unknown>>;
      const filesByProject = new Map<string, RawProjectFileCandidate[]>();
      for (const row of Array.isArray(fileRows) ? fileRows : []) {
        const pid = String(row.project_id ?? "");
        if (!pid) continue;
        const list = filesByProject.get(pid) ?? [];
        list.push({
          name: String(row.file_name ?? "file"),
          path: String(row.storage_key ?? row.file_name ?? "file"),
          sizeBytes: Number(row.size_bytes ?? 0) || 0,
        });
        filesByProject.set(pid, list);
      }

      return projectRows.map((row) => {
        const id = String(row.id);
        return {
          id,
          name: String(row.name ?? id),
          description: row.description ? String(row.description) : null,
          instructions: row.instructions ? String(row.instructions) : null,
          memberUserIds: membersByProject.get(id) ?? [],
          files: filesByProject.get(id) ?? [],
        };
      });
    } catch {
      return [];
    }
  }

  async function allProjects(): Promise<ProjectDirectoryRecord[]> {
    const inMemory =
      typeof projectsInput === "function"
        ? await projectsInput()
        : [...projectsInput.values()];
    if (inMemory.length > 0 || !options?.database) {
      return inMemory;
    }
    return await loadProjectsFromDatabase();
  }

  function canViewProject(
    actor: { id: string; role: string },
    project: ProjectDirectoryRecord,
  ): boolean {
    if (actor.role === "admin") return true;
    return project.memberUserIds.includes(actor.id);
  }

  async function findConversationByChannelOrThread(
    id: string,
  ): Promise<DirectConversationRecord | undefined> {
    const direct = conversationsMap.get(id);
    if (direct) return direct;
    for (const conv of conversationsMap.values()) {
      if (conv.channelId === id || conv.threadId === id) return conv;
    }
    if (!options?.database) return undefined;
    try {
      const rows = (await options.database.execute({
        text: `
          SELECT
            c.id AS channel_id,
            COALESCE(icm.thread_id, c.id) AS thread_id,
            COALESCE(
              c.main_owner_user_id,
              (
                SELECT cm.user_id
                FROM channel_memberships cm
                WHERE cm.channel_id = c.id
                ORDER BY cm.created_at
                LIMIT 1
              )
            ) AS owner_user_id,
            c.project_id,
            COALESCE(
              ARRAY(
                SELECT ca.agent_id
                FROM channel_agents ca
                WHERE ca.channel_id = c.id
              ),
              ARRAY[]::text[]
            ) AS agent_ids
          FROM channels c
          LEFT JOIN intelligence_channel_mappings icm ON icm.channel_id = c.id
          WHERE c.id = $1 OR icm.thread_id = $1
          LIMIT 1
        `,
        values: [id],
      })) as Array<Record<string, unknown>>;
      const row = Array.isArray(rows) ? rows[0] : undefined;
      if (!row) return undefined;
      const agentIds = Array.isArray(row.agent_ids)
        ? row.agent_ids.map(String)
        : [];
      const record: DirectConversationRecord = {
        channelId: String(row.channel_id),
        threadId: String(row.thread_id ?? row.channel_id),
        ownerUserId: String(row.owner_user_id ?? ""),
        agentIds,
        projectId: row.project_id ? String(row.project_id) : null,
      };
      conversationsMap.set(record.channelId, record);
      return record;
    } catch {
      return undefined;
    }
  }

  async function persistChannelProjectId(
    channelId: string,
    projectId: string | null,
  ): Promise<void> {
    if (!options?.database) return;
    try {
      await options.database.execute({
        text: `UPDATE channels SET project_id = $1, updated_at = NOW() WHERE id = $2`,
        values: [projectId, channelId],
      });
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "conversation_project_persist_failed",
          channelId,
          projectId,
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
      throw new Error("Could not save the conversation project.");
    }
  }

  return {
    async listLinkableProjects(
      actor: { id: string; role: string },
      query?: { q?: string },
    ): Promise<LinkableProjectItem[]> {
      const list = await allProjects();
      const needle = query?.q?.trim().toLowerCase() ?? "";
      return list
        .filter((project) => canViewProject(actor, project))
        .filter((project) =>
          needle ? project.name.toLowerCase().includes(needle) : true,
        )
        .map((project) => ({
          id: project.id,
          name: project.name,
          description: project.description ?? null,
          hasInstructions: Boolean(project.instructions?.trim()),
          fileCount: project.files?.length ?? 0,
        }));
    },

    async linkProject(
      actor: { id: string; role: string },
      input: { channelId: string; projectId: string },
    ): Promise<{
      channelId: string;
      threadId: string;
      project: { id: string; name: string };
    }> {
      const conv = await findConversationByChannelOrThread(input.channelId);
      if (!conv || conv.ownerUserId !== actor.id) {
        throw new ConversationNotFoundError();
      }
      if (conv.agentIds.length !== 1) {
        throw new ConversationNotDirectError();
      }

      const list = await allProjects();
      const project = list.find((item) => item.id === input.projectId);
      if (!project || !canViewProject(actor, project)) {
        throw new ProjectLinkPermissionError();
      }

      const previousProjectId = conv.projectId;
      conv.projectId = project.id;
      try {
        await persistChannelProjectId(conv.channelId, project.id);
      } catch (error) {
        conv.projectId = previousProjectId;
        throw error;
      }

      if (options?.auditStore) {
        await options.auditStore.insert({
          eventType: "project.updated",
          targetType: "channel",
          targetId: conv.channelId,
          actorUserId: actor.id,
          payload: {
            action: "channel.project_linked",
            channelId: conv.channelId,
            threadId: conv.threadId,
            projectId: project.id,
            projectName: project.name,
            previousProjectId,
          },
        });
      }

      return {
        channelId: conv.channelId,
        threadId: conv.threadId,
        project: { id: project.id, name: project.name },
      };
    },

    async unlinkProject(
      actor: { id: string; role: string },
      input: { channelId: string },
    ): Promise<{
      channelId: string;
      threadId: string;
      project: null;
    }> {
      const conv = await findConversationByChannelOrThread(input.channelId);
      if (!conv || conv.ownerUserId !== actor.id) {
        throw new ConversationNotFoundError();
      }
      if (conv.agentIds.length !== 1) {
        throw new ConversationNotDirectError();
      }

      const previousProjectId = conv.projectId;
      conv.projectId = null;
      try {
        await persistChannelProjectId(conv.channelId, null);
      } catch (error) {
        conv.projectId = previousProjectId;
        throw error;
      }

      if (options?.auditStore) {
        await options.auditStore.insert({
          eventType: "project.updated",
          targetType: "channel",
          targetId: conv.channelId,
          actorUserId: actor.id,
          payload: {
            action: "channel.project_unlinked",
            channelId: conv.channelId,
            threadId: conv.threadId,
            projectId: null,
            previousProjectId,
          },
        });
      }

      return {
        channelId: conv.channelId,
        threadId: conv.threadId,
        project: null,
      };
    },

    async loadTurnContext(
      actor: { id: string; role: string },
      threadId: string,
    ): Promise<ConversationProjectContext | null> {
      const conv = await findConversationByChannelOrThread(threadId);
      if (!conv?.projectId) return null;
      const list = await allProjects();
      const project = list.find((item) => item.id === conv.projectId);
      if (!project || !canViewProject(actor, project)) return null;

      return buildConversationProjectTurnContext({
        projectId: project.id,
        projectName: project.name,
        instructions: project.instructions ?? null,
        files: project.files ?? [],
        maxFileLines: options?.maxFileLines,
        maxFileChars: options?.maxFileChars,
      });
    },
  };
}
