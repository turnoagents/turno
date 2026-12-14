import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client";
import { projectMembers, projects } from "../db/schema";
import { PROJECT_ICONS, type ProjectIcon } from "./routes";

export interface ProjectToolsDeps {
  database: Database;
  ownerUserId: string;
  actorRole?: "admin" | "member";
}

const MAX_NAME = 80;
const MAX_DESCRIPTION = 300;
const MAX_INSTRUCTIONS = 4000;

function isValidIcon(value: unknown): value is ProjectIcon {
  return (
    typeof value === "string" &&
    (PROJECT_ICONS as readonly string[]).includes(value)
  );
}

/**
 * Agent tools for Projects (PLAYBOOK parity: everything the UI creates/edits,
 * the agent can create/edit too, with identical server-side access checks).
 */
export function projectTools(deps: ProjectToolsDeps): GrantedTool[] {
  const { database, ownerUserId, actorRole = "member" } = deps;

  /** Tools answer the model with text; the shapes below are the JSON the model reads. */
  const text = (value: unknown) => JSON.stringify(value);

  const listReadableIds = async (): Promise<Set<string> | null> => {
    if (actorRole === "admin") return null;
    const rows = await database
      .select({ projectId: projectMembers.projectId })
      .from(projectMembers)
      .where(eq(projectMembers.userId, ownerUserId));
    return new Set(rows.map((r) => r.projectId));
  };

  return [
    {
      name: "project_list",
      ref: "projects/project_list",
      description:
        "List the projects this person has access to, including their id, name, icon, description, and instructions.",
      parameters: z.object({}),
      execute: async () => {
        if (!ownerUserId) {
          return JSON.stringify({ projects: [] });
        }
        const readable = await listReadableIds();
        if (readable && readable.size === 0) {
          return JSON.stringify({ projects: [] });
        }
        const rows = await database
          .select({
            id: projects.id,
            name: projects.name,
            icon: projects.icon,
            description: projects.description,
            instructions: projects.instructions,
            ownerUserId: projects.ownerUserId,
            updatedAt: projects.updatedAt,
          })
          .from(projects)
          .where(readable ? inArray(projects.id, [...readable]) : undefined);
        return JSON.stringify({
          projects: rows.map((row) => ({
            id: row.id,
            name: row.name,
            icon: row.icon,
            description: row.description,
            instructions: row.instructions,
            canManage: actorRole === "admin" || row.ownerUserId === ownerUserId,
            updatedAt: row.updatedAt.toISOString(),
          })),
        });
      },
    },
    {
      name: "project_get",
      ref: "projects/project_get",
      description:
        "Read the details and instructions of a specific project by id (returns not found if the person cannot access it).",
      parameters: z.object({
        projectId: z.string().min(1),
      }),
      execute: async (raw) => {
        const input = z.object({ projectId: z.string().min(1) }).parse(raw);
        const readable = await listReadableIds();
        if (readable && !readable.has(input.projectId)) {
          return text({ ok: false, error: "project_not_found" });
        }
        const [row] = await database
          .select({
            id: projects.id,
            name: projects.name,
            icon: projects.icon,
            description: projects.description,
            instructions: projects.instructions,
            ownerUserId: projects.ownerUserId,
            updatedAt: projects.updatedAt,
          })
          .from(projects)
          .where(eq(projects.id, input.projectId))
          .limit(1);
        if (!row) {
          return text({ ok: false, error: "project_not_found" });
        }
        return text({
          ok: true,
          project: {
            id: row.id,
            name: row.name,
            icon: row.icon,
            description: row.description,
            instructions: row.instructions,
            canManage: actorRole === "admin" || row.ownerUserId === ownerUserId,
            updatedAt: row.updatedAt.toISOString(),
          },
        });
      },
    },
    {
      name: "project_create",
      ref: "projects/project_create",
      description:
        "Create a new project for this person with a name, optional icon, description, and shared instructions.",
      parameters: z.object({
        name: z.string().min(1).max(MAX_NAME),
        icon: z.enum(PROJECT_ICONS).optional(),
        description: z.string().max(MAX_DESCRIPTION).optional(),
        instructions: z.string().max(MAX_INSTRUCTIONS).optional(),
      }),
      execute: async (raw) => {
        if (!ownerUserId) {
          return text({ ok: false, error: "unauthenticated" });
        }
        const input = z
          .object({
            name: z.string().trim().min(1).max(MAX_NAME),
            icon: z.enum(PROJECT_ICONS).optional(),
            description: z.string().max(MAX_DESCRIPTION).optional(),
            instructions: z.string().max(MAX_INSTRUCTIONS).optional(),
          })
          .parse(raw);
        const id = `project_${crypto.randomUUID()}`;
        await database.transaction(async (tx) => {
          await tx.insert(projects).values({
            id,
            name: input.name,
            icon: input.icon ?? null,
            description: input.description ?? "",
            instructions: input.instructions ?? "",
            ownerUserId,
          });
          await tx
            .insert(projectMembers)
            .values({ projectId: id, userId: ownerUserId, role: "owner" })
            .onConflictDoNothing();
        });
        return text({
          ok: true,
          project: {
            id,
            name: input.name,
            icon: input.icon ?? null,
            description: input.description ?? "",
            instructions: input.instructions ?? "",
          },
        });
      },
    },
    {
      name: "project_update",
      ref: "projects/project_update",
      description:
        "Update a project's name, icon, description, or instructions. Only the project owner or an administrator may update it.",
      parameters: z.object({
        projectId: z.string().min(1),
        name: z.string().min(1).max(MAX_NAME).optional(),
        icon: z.enum(PROJECT_ICONS).nullable().optional(),
        description: z.string().max(MAX_DESCRIPTION).optional(),
        instructions: z.string().max(MAX_INSTRUCTIONS).optional(),
      }),
      execute: async (raw) => {
        if (!ownerUserId) {
          return text({ ok: false, error: "unauthenticated" });
        }
        const input = z
          .object({
            projectId: z.string().min(1),
            name: z.string().trim().min(1).max(MAX_NAME).optional(),
            icon: z.enum(PROJECT_ICONS).nullable().optional(),
            description: z.string().max(MAX_DESCRIPTION).optional(),
            instructions: z.string().max(MAX_INSTRUCTIONS).optional(),
          })
          .parse(raw);

        const readable = await listReadableIds();
        if (readable && !readable.has(input.projectId)) {
          return text({ ok: false, error: "project_not_found" });
        }
        const [existing] = await database
          .select({
            id: projects.id,
            ownerUserId: projects.ownerUserId,
          })
          .from(projects)
          .where(eq(projects.id, input.projectId))
          .limit(1);
        if (!existing) {
          return text({ ok: false, error: "project_not_found" });
        }
        if (actorRole !== "admin" && existing.ownerUserId !== ownerUserId) {
          return text({ ok: false, error: "project_manage_forbidden" });
        }

        const patch: Partial<{
          name: string;
          icon: ProjectIcon | null;
          description: string;
          instructions: string;
          updatedAt: Date;
        }> = { updatedAt: new Date() };
        if (input.name !== undefined) patch.name = input.name;
        if (input.icon !== undefined) {
          patch.icon =
            input.icon === null
              ? null
              : isValidIcon(input.icon)
                ? input.icon
                : null;
        }
        if (input.description !== undefined)
          patch.description = input.description;
        if (input.instructions !== undefined)
          patch.instructions = input.instructions;

        await database
          .update(projects)
          .set(patch)
          .where(and(eq(projects.id, existing.id)));

        return text({ ok: true, projectId: existing.id });
      },
    },
  ];
}
