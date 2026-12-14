/**
 * The sidebar arrangement a person saved, per workspace.
 *
 * The server's job is the closed list and the shape, not the drawing: every item and section is
 * checked against `shared/sidebar-preferences.ts`, `when_active` is allowed only where there is a
 * count, and a row that predates a new item is reconciled on read instead of coming back short.
 */

import { and, eq } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  DEFAULT_SIDEBAR_ITEMS,
  DEFAULT_SIDEBAR_SECTIONS,
  isCountableSidebarItem,
  isSidebarItemId,
  isSidebarSection,
  isSidebarVisibility,
  SIDEBAR_ITEMS,
  SIDEBAR_SECTIONS,
  type SidebarItemPreference,
  type SidebarSection,
  type SidebarVisibility,
} from "@openbot/shared/sidebar-preferences";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { sidebarPreferences } from "../db/schema";

export type SidebarWorkspace = "solo" | "company";

export type SidebarPreferences = {
  workspace: SidebarWorkspace;
  items: SidebarItemPreference[];
  sections: SidebarSection[];
  /** True when the person has never saved this workspace (or reset it). */
  isDefault: boolean;
};

export type SidebarPreferenceStore = {
  read(
    userId: string,
    workspace: SidebarWorkspace,
  ): Promise<SidebarPreferences>;
  save(
    userId: string,
    input: {
      workspace: SidebarWorkspace;
      items: SidebarItemPreference[];
      sections: SidebarSection[];
    },
  ): Promise<SidebarPreferences>;
  reset(
    userId: string,
    workspace: SidebarWorkspace,
  ): Promise<SidebarPreferences>;
};

function defaults(workspace: SidebarWorkspace): SidebarPreferences {
  return {
    workspace,
    items: DEFAULT_SIDEBAR_ITEMS.map((item) => ({ ...item })),
    sections: [...DEFAULT_SIDEBAR_SECTIONS],
    isDefault: true,
  };
}

const allowed = (id: string, visibility: SidebarVisibility) =>
  isSidebarItemId(id) &&
  isSidebarVisibility(visibility) &&
  (visibility !== "when_active" || isCountableSidebarItem(id));

/**
 * Adds items the person has never seen and drops ids this build no longer ships, keeping the saved
 * order for everything that remains. The sections do the same.
 */
function reconcile(
  storedItems: readonly SidebarItemPreference[],
  storedSections: readonly string[],
  workspace: SidebarWorkspace,
): SidebarPreferences {
  const seen = new Set<string>();
  const items: SidebarItemPreference[] = [];
  for (const item of storedItems) {
    if (seen.has(item.id) || !allowed(item.id, item.visibility)) continue;
    seen.add(item.id);
    items.push({ id: item.id, visibility: item.visibility });
  }
  for (const item of DEFAULT_SIDEBAR_ITEMS)
    if (!seen.has(item.id)) items.push({ ...item });

  const sectionSet = new Set<SidebarSection>();
  for (const section of storedSections)
    if (isSidebarSection(section)) sectionSet.add(section);
  const sections = [...sectionSet];
  for (const section of DEFAULT_SIDEBAR_SECTIONS)
    if (!sectionSet.has(section)) sections.push(section);

  return { workspace, items, sections, isDefault: false };
}

export function createSidebarPreferenceStore(
  database: Pick<Database, "select" | "insert" | "delete">,
): SidebarPreferenceStore {
  return {
    async read(userId, workspace) {
      const [row] = await database
        .select({
          items: sidebarPreferences.items,
          sections: sidebarPreferences.sections,
        })
        .from(sidebarPreferences)
        .where(
          and(
            eq(sidebarPreferences.userId, userId),
            eq(sidebarPreferences.workspace, workspace),
          ),
        )
        .limit(1);
      if (!row) return defaults(workspace);
      return reconcile(row.items, row.sections, workspace);
    },

    async save(userId, input) {
      await database
        .insert(sidebarPreferences)
        .values({
          userId,
          workspace: input.workspace,
          items: input.items,
          sections: input.sections,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [sidebarPreferences.userId, sidebarPreferences.workspace],
          set: {
            items: input.items,
            sections: input.sections,
            updatedAt: new Date(),
          },
        });
      return this.read(userId, input.workspace);
    },

    async reset(userId, workspace) {
      await database
        .delete(sidebarPreferences)
        .where(
          and(
            eq(sidebarPreferences.userId, userId),
            eq(sidebarPreferences.workspace, workspace),
          ),
        );
      return defaults(workspace);
    },
  };
}

const workspaceSchema = z.enum(["solo", "company"]);

const bodySchema = z
  .strictObject({
    workspace: workspaceSchema,
    items: z
      .array(
        z.strictObject({
          id: z.string().refine(isSidebarItemId, "Unknown sidebar item."),
          visibility: z.enum(["always", "more", "when_active"]),
        }),
      )
      .length(SIDEBAR_ITEMS.length),
    sections: z
      .array(z.string().refine(isSidebarSection, "Unknown sidebar section."))
      .length(SIDEBAR_SECTIONS.length),
  })
  .superRefine((value, context) => {
    const itemIds = value.items.map((item) => item.id);
    if (new Set(itemIds).size !== itemIds.length)
      context.addIssue({
        code: "custom",
        message: "Each sidebar item appears once.",
        path: ["items"],
      });
    for (const item of value.items)
      if (item.visibility === "when_active" && !isCountableSidebarItem(item.id))
        context.addIssue({
          code: "custom",
          message: "when_active needs an item with a count.",
          path: ["items", item.id],
        });
    if (new Set(value.sections).size !== value.sections.length)
      context.addIssue({
        code: "custom",
        message: "Each sidebar section appears once.",
        path: ["sections"],
      });
  });

const workspaceOf = (value: string | undefined | null) =>
  workspaceSchema.safeParse(value).data;

export function createSidebarPreferenceRoutes(options: {
  store: SidebarPreferenceStore;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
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
          code: "sidebar.invalid_workspace",
          error: "workspace precisa ser solo ou company.",
        },
        400,
      );
    return context.json(
      await options.store.read(context.var.actor.id, workspace),
    );
  });

  routes.put("/", async (context) => {
    const parsed = bodySchema.safeParse(
      await context.req.json().catch(() => undefined),
    );
    if (!parsed.success)
      return context.json(
        {
          code: "sidebar.invalid",
          error:
            "Envie todos os itens e seções, cada um uma vez, com uma visibilidade válida.",
        },
        400,
      );
    return context.json(
      await options.store.save(context.var.actor.id, parsed.data),
    );
  });

  routes.delete("/", async (context) => {
    const workspace = workspaceOf(context.req.query("workspace"));
    if (!workspace)
      return context.json(
        {
          code: "sidebar.invalid_workspace",
          error: "workspace precisa ser solo ou company.",
        },
        400,
      );
    return context.json(
      await options.store.reset(context.var.actor.id, workspace),
    );
  });

  return routes;
}
