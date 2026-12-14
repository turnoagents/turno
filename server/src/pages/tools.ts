/**
 * Native agent tools for Live Pages (#774):
 * - `page_create`: create a new Live Page (v1) in a project the agent belongs to or business scope.
 * - `page_read`: read the current document and version of a Live Page.
 * - `page_update_blocks`: update a Live Page with optimistic concurrency (`expectedVersion`).
 * - `page_schedule_refresh`: schedule a recurring refresh routine linked to `pageId` (reusing
 *   `server/src/routines/*` and enforcing `MAX_ENABLED_ROUTINES`).
 */

import type { PageDocument } from "@openbot/shared/pages";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import {
  RoutineNotFoundError,
  RoutineRefusedError,
  type RoutineStore,
} from "../routines/store";
import {
  PageNotFoundError,
  PagePermissionError,
  PageValidationError,
  PageVersionConflictError,
} from "./errors";
import { sanitizePageDocument } from "./sanitize";
import type { PageStore } from "./store";

export const SCHEDULED_REFRESH_REASON = "atualização agendada";

const pageSourceSchema = z.object({
  kind: z.enum(["connector", "file", "web", "conversation", "manual"]),
  label: z.string().trim().min(1),
  ref: z.string().trim().min(1),
  fetchedAt: z.string().trim().min(1),
});

const pageDataSourceSchema = z.object({
  kind: z.enum(["project_tasks_by_status", "project_tasks_table"]),
  projectId: z.string().trim().min(1),
  status: z.string().trim().min(1).optional(),
});

const pageBlockSchema: z.ZodType<Record<string, unknown>> = z.lazy(() =>
  z.object({
    id: z.string().trim().min(1),
    component: z.string().trim().min(1),
    props: z.record(z.string(), z.unknown()).default({}),
    title: z.string().optional(),
    sources: z.array(pageSourceSchema).optional(),
    dataSource: pageDataSourceSchema.optional(),
    children: z.array(pageBlockSchema).optional(),
  }),
);

const pageDocumentSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  layout: z.enum(["stack", "grid"]).optional(),
  blocks: z.array(pageBlockSchema),
});

export function pageTools(options: {
  store: PageStore;
  routines?: Pick<RoutineStore, "create">;
  ownerUserId: string;
  agentId: string;
  /** Optional current channelId/threadId so `page_create` (draft) and `page_schedule_refresh` bind to the conversation. */
  channelId?: string;
  threadId?: string;
}): GrantedTool[] {
  const { store, routines, ownerUserId, agentId, channelId, threadId } =
    options;

  function tool<T>(
    name: string,
    description: string,
    parameters: z.ZodType<T>,
    execute: (value: T) => Promise<unknown>,
    reads?: boolean,
  ): GrantedTool {
    return {
      name,
      ref: `pages/${name}`,
      description,
      parameters,
      ...(reads ? { reads: true } : {}),
      async execute(args: unknown) {
        const parsed = parameters.safeParse(args);
        if (!parsed.success) {
          return `Refused. ${parsed.error.issues[0]?.message ?? "Invalid arguments."}`;
        }
        try {
          return JSON.stringify(await execute(parsed.data));
        } catch (error) {
          if (
            error instanceof PageNotFoundError ||
            error instanceof PageValidationError ||
            error instanceof PageVersionConflictError ||
            error instanceof PagePermissionError ||
            error instanceof RoutineRefusedError ||
            error instanceof RoutineNotFoundError
          ) {
            return `Refused. ${error.message}`;
          }
          throw error;
        }
      },
    } as GrantedTool;
  }

  return [
    tool(
      "page_create",
      "Create a new Live Page (versioned declarative A2UI 1.0 JSON document) for a project this agent belongs to, for the business, or as a conversation draft (ownerScope: 'draft'). Never pass HTML or scripts; every block must have a stable id and a valid A2UI catalog component.",
      z
        .object({
          ownerScope: z.enum(["project", "business", "draft"]),
          projectId: z.string().trim().min(1).nullable().optional(),
          title: z.string().trim().min(1).max(200),
          document: pageDocumentSchema,
          reason: z.string().trim().max(240).optional(),
        })
        .strict(),
      async (input) => {
        const created = await store.createPage({
          ownerScope: input.ownerScope,
          projectId:
            input.ownerScope === "draft" ? null : (input.projectId ?? null),
          ...(input.ownerScope === "draft"
            ? { channelId: channelId ?? null, threadId: threadId ?? null }
            : {}),
          title: input.title,
          document: input.document,
          createdByKind: "agent",
          createdById: agentId,
          ownerAgentId: agentId,
          reason: input.reason ?? "criação inicial",
          agentId,
        });
        return {
          page: created.page,
          version: created.version.version,
          document: created.version.document,
        };
      },
    ),
    tool(
      "page_read",
      "Read a Live Page's current version, title, metadata, and declarative A2UI blocks.",
      z.object({ pageId: z.string().trim().min(1) }).strict(),
      async ({ pageId }) => store.getPageForAgent(agentId, pageId),
      true,
    ),
    tool(
      "page_update_blocks",
      "Update a Live Page's blocks with optimistic concurrency (`expectedVersion`). Every update is validated against the A2UI 1.0 catalog and appends a new version; a stale expectedVersion is refused with a 409 conflict.",
      z
        .object({
          pageId: z.string().trim().min(1),
          expectedVersion: z.number().int().min(1),
          document: pageDocumentSchema,
          title: z.string().trim().min(1).max(200).optional(),
          reason: z.string().trim().max(240).optional(),
        })
        .strict(),
      async (input) => {
        const updated = await store.updateDocument({
          pageId: input.pageId,
          expectedVersion: input.expectedVersion,
          document: input.document,
          ...(input.title !== undefined ? { title: input.title } : {}),
          authorKind: "agent",
          authorId: agentId,
          reason: input.reason ?? "atualização de blocos",
          agentId,
        });
        return {
          page: updated.page,
          version: updated.version.version,
          document: updated.version.document,
        };
      },
    ),
    tool(
      "page_schedule_refresh",
      "Schedule a recurring refresh routine for a Live Page using the platform's routines scheduler (respecting the enabled routines cap).",
      z
        .object({
          pageId: z.string().trim().min(1),
          cron: z.string().trim().min(1),
          timezone: z.string().trim().min(1).optional(),
          instruction: z.string().trim().min(1).max(2000).optional(),
          title: z.string().trim().min(1).max(100).optional(),
          channelId: z.string().trim().min(1).optional(),
        })
        .strict(),
      async (input) => {
        if (!routines) {
          throw new PagePermissionError(
            "O agendador de rotinas não está configurado nesta instalação.",
          );
        }
        const { page } = await store.getPageForAgent(agentId, input.pageId);
        const routine = await routines.create({
          ownerUserId,
          agentId,
          pageId: page.id,
          cron: input.cron,
          ...(input.timezone ? { timezone: input.timezone } : {}),
          ...(input.channelId ? { channelId: input.channelId } : {}),
          ...(threadId ? { threadId } : {}),
          title: input.title ?? `Atualizar página: ${page.title}`.slice(0, 100),
          instruction:
            input.instruction ??
            `Atualize os dados da página viva "${page.title}" (${page.id}) preservando os IDs dos blocos e registrando as fontes atualizadas.`,
        });
        return {
          routineId: routine.id,
          pageId: routine.pageId,
          cron: routine.cron,
          timezone: routine.timezone,
          nextRunAt: routine.nextRunAt?.toISOString() ?? null,
        };
      },
    ),
  ];
}

/**
 * Extracts a `PageDocument` from a scheduled routine's reply (if it returned JSON) and appends a
 * new page version with `reason: "atualização agendada"`. If the reply is plain text, leaves
 * existing blocks intact and still records a refreshed snapshot when requested.
 */
export async function handleScheduledPageRefresh(input: {
  store: PageStore;
  pageId: string;
  agentId: string;
  replyText: string;
}): Promise<{ version: number; document: PageDocument } | null> {
  const { page, document: current } = await input.store.getPageForAgent(
    input.agentId,
    input.pageId,
  );
  const trimmed = input.replyText.trim();
  let candidate: unknown = null;
  if (trimmed) {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const jsonText = fenced ? (fenced[1]?.trim() ?? "") : trimmed;
    if (jsonText.startsWith("{")) {
      try {
        const parsed = JSON.parse(jsonText);
        if (parsed && typeof parsed === "object" && "blocks" in parsed) {
          candidate = parsed;
        }
      } catch {
        candidate = null;
      }
    }
  }
  const nextDocument = sanitizePageDocument(candidate ?? current);
  const updated = await input.store.updateDocument({
    pageId: page.id,
    expectedVersion: page.currentVersion,
    document: nextDocument,
    authorKind: "routine",
    authorId: input.agentId,
    reason: SCHEDULED_REFRESH_REASON,
    agentId: input.agentId,
  });
  return {
    version: updated.version.version,
    document: updated.version.document,
  };
}
