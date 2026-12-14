/**
 * A person's folders of agents (`#128` item e, server side).
 *
 * WHAT A FOLDER GROUPS, AND WHY IT IS THE PERSON'S. A folder holds AGENTS in the sidebar's second
 * column — "Financeiro" with Ledger and Orion inside — not conversations. Two people with access to
 * the same Bot may file it differently, so the folder has an owner and every read and write is
 * scoped to the caller. There is no view of somebody else's folders and no route that takes a person
 * as a parameter: the owner is always the session's.
 *
 * ONE FOLDER PER AGENT, PER PERSON. The membership table is keyed `(ownerUserId, agentId)`, so
 * "move this Bot to that folder" is an update of one row. Putting an agent in a folder it is already
 * in is not an error — it is the same arrangement stated again.
 *
 * DELETING A FOLDER ENDS THE ARRANGEMENT, NOT THE AGENTS. The memberships go with it (cascade), and
 * the agents are back in the plain list. Nothing about a Bot is touched.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { agentFolderMembers, agentFolders, agentProfiles } from "../db/schema";

/** The name a person gives a folder: one line, not blank, and short enough to draw. */
const name = z.string().trim().min(1).max(60);

export type AgentFolder = {
  id: string;
  name: string;
  position: number;
  /** The agents in this folder, in the order the person put them. */
  agentIds: string[];
};

export function createAgentFolderRoutes(deps: {
  database: Database;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser);
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });

  /** Every folder this person has, with its agents in order. */
  const list = async (ownerUserId: string): Promise<AgentFolder[]> => {
    const folders = await deps.database
      .select({
        id: agentFolders.id,
        name: agentFolders.name,
        position: agentFolders.position,
      })
      .from(agentFolders)
      .where(eq(agentFolders.ownerUserId, ownerUserId))
      .orderBy(asc(agentFolders.position), asc(agentFolders.name));
    if (folders.length === 0) return [];
    const members = await deps.database
      .select({
        folderId: agentFolderMembers.folderId,
        agentId: agentFolderMembers.agentId,
      })
      .from(agentFolderMembers)
      .where(eq(agentFolderMembers.ownerUserId, ownerUserId))
      .orderBy(asc(agentFolderMembers.position));
    const byFolder = new Map<string, string[]>(
      folders.map((folder) => [folder.id, []]),
    );
    for (const member of members)
      byFolder.get(member.folderId)?.push(member.agentId);
    return folders.map((folder) => ({
      ...folder,
      agentIds: byFolder.get(folder.id) ?? [],
    }));
  };

  routes.get("/", async (c) => c.json({ folders: await list(c.var.actor.id) }));

  routes.post("/", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      name?: unknown;
    } | null;
    const parsed = name.safeParse(body?.name);
    if (!parsed.success)
      return c.json(
        { error: "Dê um nome à pasta, com até 60 caracteres." },
        400,
      );
    const owner = c.var.actor.id;
    /*
     * A NAME IS UNIQUE PER PERSON, case-insensitively, and the database says so (`lower(name)`).
     * The route answers the refusal in words instead of letting the constraint surface as a 500,
     * because a person typing "financeiro" next to "Financeiro" is a mistake they can fix.
     */
    const [existing] = await deps.database
      .select({ id: agentFolders.id })
      .from(agentFolders)
      .where(
        and(
          eq(agentFolders.ownerUserId, owner),
          sql`lower(${agentFolders.name}) = lower(${parsed.data})`,
        ),
      )
      .limit(1);
    if (existing)
      return c.json({ error: "Já existe uma pasta com esse nome." }, 409);
    const [highest] = await deps.database
      .select({
        position: sql<number>`coalesce(max(${agentFolders.position}), -1)::int`,
      })
      .from(agentFolders)
      .where(eq(agentFolders.ownerUserId, owner));
    const [created] = await deps.database
      .insert(agentFolders)
      .values({
        id: `folder_${crypto.randomUUID()}`,
        ownerUserId: owner,
        name: parsed.data,
        position: (highest?.position ?? -1) + 1,
      })
      .returning();
    if (!created)
      return c.json({ error: "Não foi possível criar a pasta." }, 500);
    return c.json(
      {
        folder: {
          id: created.id,
          name: created.name,
          position: created.position,
          agentIds: [],
        },
      },
      201,
    );
  });

  routes.put("/:id", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      name?: unknown;
      position?: unknown;
    } | null;
    const patch: { name?: string; position?: number } = {};
    if (body?.name !== undefined) {
      const parsed = name.safeParse(body.name);
      if (!parsed.success)
        return c.json(
          { error: "Dê um nome à pasta, com até 60 caracteres." },
          400,
        );
      patch.name = parsed.data;
    }
    if (body?.position !== undefined) {
      if (!Number.isSafeInteger(body.position) || (body.position as number) < 0)
        return c.json({ error: "A posição deve ser um número inteiro." }, 400);
      patch.position = body.position as number;
    }
    if (Object.keys(patch).length === 0)
      return c.json({ error: "Envie um nome ou uma posição." }, 400);
    const owner = c.var.actor.id;
    if (patch.name !== undefined) {
      const [clash] = await deps.database
        .select({ id: agentFolders.id })
        .from(agentFolders)
        .where(
          and(
            eq(agentFolders.ownerUserId, owner),
            sql`lower(${agentFolders.name}) = lower(${patch.name})`,
            sql`${agentFolders.id} <> ${c.req.param("id")}`,
          ),
        )
        .limit(1);
      if (clash)
        return c.json({ error: "Já existe uma pasta com esse nome." }, 409);
    }
    const [updated] = await deps.database
      .update(agentFolders)
      .set(patch)
      .where(
        and(
          eq(agentFolders.id, c.req.param("id")),
          eq(agentFolders.ownerUserId, owner),
        ),
      )
      .returning();
    // Somebody else's folder is "not found", never "forbidden": a 403 would confirm it exists.
    if (!updated) return c.json({ error: "Pasta não encontrada." }, 404);
    return c.json({
      folder: {
        id: updated.id,
        name: updated.name,
        position: updated.position,
        agentIds:
          (await list(owner)).find((folder) => folder.id === updated.id)
            ?.agentIds ?? [],
      },
    });
  });

  routes.delete("/:id", async (c) => {
    const [deleted] = await deps.database
      .delete(agentFolders)
      .where(
        and(
          eq(agentFolders.id, c.req.param("id")),
          eq(agentFolders.ownerUserId, c.var.actor.id),
        ),
      )
      .returning({ id: agentFolders.id });
    if (!deleted) return c.json({ error: "Pasta não encontrada." }, 404);
    // The agents are back in the plain list; nothing about a Bot was touched.
    return c.body(null, 204);
  });

  /**
   * Replace what a folder holds, in order.
   *
   * A REPLACEMENT rather than add/remove, because the screen sends the arrangement the person sees:
   * sending the whole list is what makes a drag and a "move to folder" the same call. An agent that
   * was in another folder MOVES here — the unique key on `(owner, agent)` means the old row is
   * overwritten rather than duplicated.
   *
   * ONLY AGENTS THIS PERSON MAY SEE. A membership row for an agent they cannot reach would draw a
   * blank line in a folder, so the ids are checked against the profiles this person can list before
   * anything is written.
   */
  routes.put("/:id/agents", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      agentIds?: unknown;
    } | null;
    if (
      !Array.isArray(body?.agentIds) ||
      body.agentIds.some((id) => typeof id !== "string" || !id.trim())
    )
      return c.json({ error: "Envie a lista de agentes." }, 400);
    const agentIds = [...new Set(body.agentIds as string[])];
    const owner = c.var.actor.id;
    const [folder] = await deps.database
      .select({ id: agentFolders.id })
      .from(agentFolders)
      .where(
        and(
          eq(agentFolders.id, c.req.param("id")),
          eq(agentFolders.ownerUserId, owner),
        ),
      )
      .limit(1);
    if (!folder) return c.json({ error: "Pasta não encontrada." }, 404);
    if (agentIds.length > 0) {
      const visible = await deps.database
        .select({ id: agentProfiles.agentId })
        .from(agentProfiles)
        .where(
          and(
            // `inArray`, not `= any($1)`: a JavaScript array handed to `any()` arrives as one opaque
            // value and the query fails rather than matching nothing.
            inArray(agentProfiles.agentId, agentIds),
            isNull(agentProfiles.deletedAt),
          ),
        );
      const known = new Set(visible.map((row) => row.id));
      const unknown = agentIds.filter((id) => !known.has(id));
      if (unknown.length > 0)
        return c.json(
          { error: "Um dos agentes não está disponível.", unknown },
          400,
        );
    }
    await deps.database.transaction(async (transaction) => {
      // Whatever this folder held is replaced, then the new list is written in its order.
      await transaction
        .delete(agentFolderMembers)
        .where(
          and(
            eq(agentFolderMembers.ownerUserId, owner),
            eq(agentFolderMembers.folderId, folder.id),
          ),
        );
      if (agentIds.length === 0) return;
      await transaction
        .insert(agentFolderMembers)
        .values(
          agentIds.map((agentId, position) => ({
            ownerUserId: owner,
            agentId,
            folderId: folder.id,
            position,
          })),
        )
        // An agent already filed elsewhere MOVES here: one row per person and agent is the rule.
        .onConflictDoUpdate({
          target: [agentFolderMembers.ownerUserId, agentFolderMembers.agentId],
          set: { folderId: folder.id, position: sql`excluded.position` },
        });
    });
    return c.json({
      folder: (await list(owner)).find((item) => item.id === folder.id) ?? {
        id: folder.id,
        name: "",
        position: 0,
        agentIds,
      },
    });
  });

  return routes;
}
