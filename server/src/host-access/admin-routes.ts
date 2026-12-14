/**
 * The company side of Folders (#551): the admin's policy switch, the record of what members gave,
 * and the power to end one.
 *
 * Admin-only and company-only on the server, not only on the screen. The path in a row is the live
 * grant's `root`, joined here and never stored; a member's own `GET /api/host-access` cannot see
 * another member's list, and this route cannot be reached by a member at all.
 *
 * ONE SERVER PROCESS IS THE LIMIT OF THIS DESIGN (#551, 28/11). The registry is in Postgres and
 * appears on every replica, but `root` and `connected` are the in-memory broker's. On a replica that
 * is not the one the member's desktop polls, the row is still listed and the path is null; a shared
 * ephemeral cache or a sticky worker is a later decision, not this minimum.
 */
import type { Context } from "hono";
import { Hono } from "hono";
import type { AuditStore } from "../audit";
import { recordAuditEvent } from "../audit";
import type { AppVariables } from "../auth/guards";
import type { Edition } from "../edition";
import type { WorkspaceMode } from "../workspace-mode";
import type { HostAccessBroker } from "./broker";
import { type HostAccessRegistry, HostAccessRegistryError } from "./registry";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_QUERY = 200;

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function createHostAccessAdminRoutes(options: {
  registry: HostAccessRegistry;
  broker: HostAccessBroker;
  /** The app's signed-in actor middleware; tests may set the actor themselves. */
  requireUser?: import("hono").MiddlewareHandler<{
    Variables: AppVariables;
  }>;
  requireAdmin: (
    context: Context<{ Variables: AppVariables }>,
  ) => Response | undefined;
  settings: {
    get: () => Promise<{ membersCanGrantFolders: boolean }>;
    set: (value: boolean, byUserId: string) => Promise<void>;
  };
  workspaceMode: () => Promise<WorkspaceMode>;
  edition?: () => Edition;
  auditStore?: AuditStore;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  if (options.requireUser) routes.use("*", options.requireUser);
  const edition = options.edition ?? (() => "team" as Edition);

  async function company(context: Context<{ Variables: AppVariables }>) {
    if (edition() === "personal") {
      return context.json({ error: "Not found." }, 404);
    }
    if ((await options.workspaceMode()) !== "company")
      return context.json({ error: "Not found." }, 404);
    return undefined;
  }

  routes.get("/", async (context) => {
    const denied = options.requireAdmin(context);
    if (denied) return denied;
    const outside = await company(context);
    if (outside) return outside;
    const rawLimit = context.req.query("limit");
    const limit = rawLimit === undefined ? DEFAULT_LIMIT : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
      return context.json(
        { error: `limit must be an integer between 1 and ${MAX_LIMIT}.` },
        400,
      );
    const state = context.req.query("state") ?? "current";
    if (state !== "current" && state !== "all")
      return context.json({ error: "state must be current or all." }, 400);
    const q = nonEmpty(context.req.query("q"));
    if (q && q.length > MAX_QUERY)
      return context.json({ error: "q is too long." }, 400);

    let page: Awaited<ReturnType<HostAccessRegistry["list"]>>;
    try {
      page = await options.registry.list({
        ...(q ? { q } : {}),
        state,
        limit,
        ...(context.req.query("cursor")
          ? { cursor: context.req.query("cursor") }
          : {}),
      });
    } catch (error) {
      if (error instanceof HostAccessRegistryError)
        return context.json({ error: error.message }, 400);
      throw error;
    }
    const live = new Map(
      options.broker.allGrants().map((grant) => [grant.id, grant]),
    );
    const settings = await options.settings.get();
    return context.json({
      policy: { membersCanGrantFolders: settings.membersCanGrantFolders },
      grants: page.grants.map((grant) => {
        const active = live.get(grant.id);
        return {
          id: grant.id,
          member: {
            id: grant.ownerUserId,
            name: grant.memberName,
            email: grant.memberEmail,
          },
          bot: { id: grant.botId, name: grant.botName },
          folderName: grant.displayName,
          // Memory only; never on the row, never in the trail. Absent when the member's computer
          // is not connected to this replica or the grant has ended, which the screen shows as
          // "sem o computador".
          path: active && !active.revoked ? (active.root ?? null) : null,
          live: active !== undefined && !active.revoked,
          writable: grant.writable,
          grantedAt: grant.grantedAt.toISOString(),
          lastSeenAt: grant.lastSeenAt?.toISOString() ?? null,
          revokedAt: grant.revokedAt?.toISOString() ?? null,
          endedReason: grant.endedReason,
        };
      }),
      nextCursor: page.nextCursor,
    });
  });

  routes.put("/policy", async (context) => {
    const denied = options.requireAdmin(context);
    if (denied) return denied;
    const outside = await company(context);
    if (outside) return outside;
    const body = (await context.req.json().catch(() => null)) as {
      membersCanGrantFolders?: unknown;
    } | null;
    if (
      !body ||
      typeof body.membersCanGrantFolders !== "boolean" ||
      Object.keys(body).some((key) => key !== "membersCanGrantFolders")
    )
      return context.json(
        {
          error: "Send membersCanGrantFolders as a boolean, and nothing else.",
        },
        400,
      );
    await options.settings.set(
      body.membersCanGrantFolders,
      context.var.actor.id,
    );
    if (options.auditStore)
      await recordAuditEvent(options.auditStore, {
        eventType: "configuration.changed",
        targetType: "host_access",
        actorUserId: context.var.actor.id,
        payload: {
          change: "host_folders_policy_changed",
          membersCanGrantFolders: body.membersCanGrantFolders,
        },
      });
    return context.json({
      policy: { membersCanGrantFolders: body.membersCanGrantFolders },
    });
  });

  routes.delete("/grants/:id", async (context) => {
    const denied = options.requireAdmin(context);
    if (denied) return denied;
    const outside = await company(context);
    if (outside) return outside;
    const id = context.req.param("id").trim();
    if (!id) return context.json({ error: "A grant id is required." }, 400);
    const record = await options.registry.find(id);
    if (!record || record.revokedAt) {
      return context.json({ error: "That folder grant is not open." }, 404);
    }
    // The live grant may be absent on this replica; the row is still the source of truth.
    options.broker.revokeGrantAsAdmin(id);
    await options.registry.revoke(id, context.var.actor.id);
    if (options.auditStore)
      await recordAuditEvent(options.auditStore, {
        eventType: "configuration.changed",
        targetType: "host_access",
        targetId: id,
        actorUserId: context.var.actor.id,
        payload: {
          change: "host_folder_revoked",
          bot: record.botId,
          folder: record.displayName,
          forUserId: record.ownerUserId,
        },
      });
    return context.body(null, 204);
  });

  return routes;
}
