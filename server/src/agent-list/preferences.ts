/**
 * The agent column's saved arrangement, per person and per workspace.
 *
 * The server owns the closed shape and the reconciliation against the roster; the skin owns the
 * drawing and the dragging. A row that predates a Bot or a section is repaired on read rather than
 * refused: a person who saved an arrangement before a Bot existed should still see that Bot.
 */

import {
  AGENT_LIST_SECTION_NAME_MAX,
  type AgentListPreferences,
  type AgentListSection,
  type AgentListSave,
  type AgentListWorkspace,
} from "@openbot/shared/agent-list-preferences";
import { and, eq } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { AgentActor } from "../agents/profile-types";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { agentListPreferences } from "../db/schema";

export type AgentListPreferenceStore = {
  read(
    userId: string,
    workspace: AgentListWorkspace,
    agentIds: readonly string[],
  ): Promise<AgentListPreferences>;
  save(
    userId: string,
    input: AgentListSave,
    agentIds: readonly string[],
  ): Promise<AgentListPreferences>;
};

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is string => typeof item === "string" && item.length > 0,
  );
}

/**
 * The saved arrangement, with everything the roster no longer has removed and everything it gained
 * appended to "Sem seção".
 *
 * Sections are kept even when empty: a person who made "Comercial" and has not put anybody in it
 * yet made a section, not a mistake. A duplicate id or an entry that is not a section is dropped,
 * because a corrupted row must not be able to make the sidebar draw twice or throw.
 */
export function reconcileAgentList(
  stored: { sections: unknown; order: unknown } | undefined,
  agentIds: readonly string[],
  workspace: AgentListWorkspace,
): AgentListPreferences {
  const visible = new Set(agentIds);
  const seen = new Set<string>();
  const sectionIds = new Set<string>();
  const sections: AgentListSection[] = [];
  for (const value of Array.isArray(stored?.sections) ? stored.sections : []) {
    if (!value || typeof value !== "object") continue;
    const section = value as Partial<AgentListSection>;
    if (
      typeof section.id !== "string" ||
      !section.id.trim() ||
      sectionIds.has(section.id)
    )
      continue;
    if (typeof section.name !== "string" || !section.name.trim()) continue;
    sectionIds.add(section.id);
    const ids: string[] = [];
    for (const id of stringList(section.agentIds)) {
      if (!visible.has(id) || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    sections.push({
      id: section.id,
      name: section.name.trim().slice(0, AGENT_LIST_SECTION_NAME_MAX),
      collapsed: section.collapsed === true,
      agentIds: ids,
    });
  }

  const order: string[] = [];
  for (const id of stringList(stored?.order)) {
    if (!visible.has(id) || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  // A Bot the saved arrangement has never seen arrives at the end of "Sem seção", in roster order.
  for (const id of agentIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }

  return {
    workspace,
    sections,
    order,
    isDefault: stored === undefined,
  };
}

export function createAgentListPreferenceStore(
  database: Pick<Database, "select" | "insert">,
): AgentListPreferenceStore {
  return {
    async read(userId, workspace, agentIds) {
      const [row] = await database
        .select({
          sections: agentListPreferences.sections,
          order: agentListPreferences.order,
        })
        .from(agentListPreferences)
        .where(
          and(
            eq(agentListPreferences.userId, userId),
            eq(agentListPreferences.workspace, workspace),
          ),
        )
        .limit(1);
      return reconcileAgentList(row, agentIds, workspace);
    },

    async save(userId, input, agentIds) {
      const reconciled = reconcileAgentList(input, agentIds, input.workspace);
      await database
        .insert(agentListPreferences)
        .values({
          userId,
          workspace: input.workspace,
          sections: reconciled.sections,
          order: reconciled.order,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [agentListPreferences.userId, agentListPreferences.workspace],
          set: {
            sections: reconciled.sections,
            order: reconciled.order,
            updatedAt: new Date(),
          },
        });
      return { ...reconciled, isDefault: false };
    },
  };
}

const workspaceSchema = z.enum(["solo", "company"]);

const sectionSchema = z.strictObject({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(AGENT_LIST_SECTION_NAME_MAX),
  collapsed: z.boolean(),
  agentIds: z.array(z.string().min(1)).max(1000),
});

const bodySchema = z
  .strictObject({
    workspace: workspaceSchema,
    sections: z.array(sectionSchema).max(50),
    order: z.array(z.string().min(1)).max(1000),
  })
  .superRefine((value, context) => {
    const ids = value.sections.map((section) => section.id);
    if (new Set(ids).size !== ids.length)
      context.addIssue({
        code: "custom",
        message: "Cada seção aparece uma vez.",
        path: ["sections"],
      });
    const names = value.sections.map((section) =>
      section.name.toLocaleLowerCase(),
    );
    if (new Set(names).size !== names.length)
      context.addIssue({
        code: "custom",
        message: "Duas seções não podem ter o mesmo nome.",
        path: ["sections"],
      });
  });

const workspaceOf = (value: string | undefined | null) =>
  workspaceSchema.safeParse(value).data;

export function createAgentListPreferenceRoutes(options: {
  store: AgentListPreferenceStore;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  /** The Bots this person can see, in the order a new one should join "Sem seção". */
  listAgentIds: (actor: AgentActor) => Promise<string[]>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", options.requireUser);
  routes.use("*", async (context, next) => {
    context.header("Cache-Control", "no-store");
    await next();
  });

  routes.get("/", async (context) => {
    const workspace = workspaceOf(context.req.query("workspace"));
    if (!workspace)
      return context.json(
        {
          code: "agent-list.invalid_workspace",
          error: "workspace precisa ser solo ou company.",
        },
        400,
      );
    const actor = context.var.actor;
    const preferences = await options.store.read(
      actor.id,
      workspace,
      await options.listAgentIds(actor),
    );
    return context.json({ preferences });
  });

  routes.put("/", async (context) => {
    const parsed = bodySchema.safeParse(
      await context.req.json().catch(() => undefined),
    );
    if (!parsed.success)
      return context.json(
        {
          code: "agent-list.invalid",
          error:
            "Envie a ordem e as seções, com um nome em cada seção e cada seção uma vez.",
        },
        400,
      );
    const actor = context.var.actor;
    const preferences = await options.store.save(
      actor.id,
      parsed.data,
      await options.listAgentIds(actor),
    );
    return context.json({ preferences });
  });

  return routes;
}
