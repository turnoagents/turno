import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { AgentNotFoundError } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import type { AppVariables } from "../src/auth/guards";
import {
  type AgentChannel,
  ChannelAgentsModificationRefusedError,
  ChannelNotFoundError,
  ChannelNotOwnerError,
  type ChannelStore,
  createChannelRoutes,
  MAX_CHANNEL_AGENTS,
  parseAddChannelAgentsInput,
  parseChannelInput,
} from "../src/channels/routes";

const OWNER: AgentActor = { id: "user-owner", role: "member" };
const OTHER: AgentActor = { id: "user-other", role: "member" };

function buildRouteApp(store: Partial<ChannelStore>, actor: AgentActor | null) {
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    c.set("actor", actor);
    await next();
  };
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/channels",
    createChannelRoutes(store as ChannelStore, requireUser),
  );
  return app;
}

describe("Task 110 — add/remove agents in an existing space (#743)", () => {
  test("parseAddChannelAgentsInput and parseChannelInput reject empty list, non-strings, and 500 ids", () => {
    expect(parseAddChannelAgentsInput(null).ok).toBe(false);
    expect(parseAddChannelAgentsInput({ agentIds: [] }).ok).toBe(false);
    expect(parseAddChannelAgentsInput({ agentIds: ["  "] }).ok).toBe(false);
    expect(
      parseAddChannelAgentsInput({
        agentIds: Array.from({ length: 500 }, (_, i) => `bot-${i}`),
      }).ok,
    ).toBe(false);
    expect(
      parseChannelInput({
        agentIds: Array.from(
          { length: MAX_CHANNEL_AGENTS + 1 },
          (_, i) => `bot-${i}`,
        ),
      }).ok,
    ).toBe(false);

    const parsed = parseAddChannelAgentsInput({
      agentIds: ["bot-b", "bot-a", "bot-b"],
    });
    expect(parsed).toEqual({
      ok: true,
      value: { agentIds: ["bot-a", "bot-b"] },
    });
  });

  test("POST /:channelId/agents and DELETE /:channelId/agents/:agentId enforce auth, 404/403/400 semantics, and idempotency", async () => {
    const channels = new Map<
      string,
      {
        ownerId: string;
        mainAgentId: string | null;
        isMessaging: boolean;
        deleted: boolean;
        title: string | null;
        agentIds: string[];
      }
    >([
      [
        "ch-space",
        {
          ownerId: OWNER.id,
          mainAgentId: null,
          isMessaging: false,
          deleted: false,
          title: null,
          agentIds: ["bot-a"],
        },
      ],
      [
        "ch-main",
        {
          ownerId: OWNER.id,
          mainAgentId: "bot-a",
          isMessaging: false,
          deleted: false,
          title: null,
          agentIds: ["bot-a"],
        },
      ],
      [
        "ch-whatsapp",
        {
          ownerId: OWNER.id,
          mainAgentId: null,
          isMessaging: true,
          deleted: false,
          title: null,
          agentIds: ["bot-a"],
        },
      ],
      [
        "ch-deleted",
        {
          ownerId: OWNER.id,
          mainAgentId: null,
          isMessaging: false,
          deleted: true,
          title: null,
          agentIds: ["bot-a"],
        },
      ],
    ]);

    const allowedBots = new Set(["bot-a", "bot-b", "bot-c"]);

    const store: Partial<ChannelStore> = {
      async addAgents(actor, channelId, agentIds): Promise<AgentChannel> {
        const ch = channels.get(channelId);
        if (!ch || ch.deleted) throw new ChannelNotFoundError(channelId);
        if (ch.ownerId !== actor.id) throw new ChannelNotOwnerError(channelId);
        if (ch.mainAgentId !== null)
          throw new ChannelAgentsModificationRefusedError(
            "Cannot add agents to a direct 1:1 conversation.",
          );
        if (ch.isMessaging)
          throw new ChannelAgentsModificationRefusedError(
            "Cannot modify agents in a messaging or customer channel.",
          );
        for (const id of agentIds) {
          if (!allowedBots.has(id)) throw new AgentNotFoundError(id);
        }
        ch.agentIds = Array.from(new Set([...ch.agentIds, ...agentIds])).sort();
        return {
          id: channelId,
          name: ch.agentIds.join(", "),
          agentIds: ch.agentIds,
          threadId: "t-1",
          active: true,
          projectId: null,
          lastMessageAt: null,
          mainAgentId: null,
        };
      },
      async removeAgent(actor, channelId, agentId): Promise<AgentChannel> {
        const ch = channels.get(channelId);
        if (!ch || ch.deleted) throw new ChannelNotFoundError(channelId);
        if (ch.ownerId !== actor.id) throw new ChannelNotOwnerError(channelId);
        if (ch.mainAgentId !== null)
          throw new ChannelAgentsModificationRefusedError(
            "Cannot remove agents from a direct 1:1 conversation.",
          );
        if (ch.isMessaging)
          throw new ChannelAgentsModificationRefusedError(
            "Cannot modify agents in a messaging or customer channel.",
          );
        if (ch.agentIds.includes(agentId) && ch.agentIds.length <= 1) {
          throw new ChannelAgentsModificationRefusedError(
            "Cannot remove the last agent from a space.",
          );
        }
        ch.agentIds = ch.agentIds.filter((id) => id !== agentId);
        return {
          id: channelId,
          name: ch.agentIds.join(", "),
          agentIds: ch.agentIds,
          threadId: "t-1",
          active: true,
          projectId: null,
          lastMessageAt: null,
          mainAgentId: null,
        };
      },
    };

    const ownerApp = buildRouteApp(store, OWNER);
    const otherApp = buildRouteApp(store, OTHER);
    const unauthApp = buildRouteApp(store, null);

    // External/unauthenticated client cannot access.
    expect(
      (
        await unauthApp.request("/api/channels/ch-space/agents", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agentIds: ["bot-b"] }),
        })
      ).status,
    ).toBe(401);

    // Non-owner / foreign space -> 403 or 404.
    expect(
      (
        await otherApp.request("/api/channels/ch-space/agents", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agentIds: ["bot-b"] }),
        })
      ).status,
    ).toBe(403);

    // Deleted space -> 404.
    expect(
      (
        await ownerApp.request("/api/channels/ch-deleted/agents", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agentIds: ["bot-b"] }),
        })
      ).status,
    ).toBe(404);

    // Foreign or deleted agent -> 404.
    expect(
      (
        await ownerApp.request("/api/channels/ch-space/agents", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agentIds: ["bot-foreign-or-deleted"] }),
        })
      ).status,
    ).toBe(404);

    // Main 1:1 conversation -> 400.
    expect(
      (
        await ownerApp.request("/api/channels/ch-main/agents", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agentIds: ["bot-b"] }),
        })
      ).status,
    ).toBe(400);

    // Messaging/customer channel -> 400.
    expect(
      (
        await ownerApp.request("/api/channels/ch-whatsapp/agents", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agentIds: ["bot-b"] }),
        })
      ).status,
    ).toBe(400);

    // Empty list & 500 ids -> 400.
    expect(
      (
        await ownerApp.request("/api/channels/ch-space/agents", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agentIds: [] }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await ownerApp.request("/api/channels/ch-space/agents", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            agentIds: Array.from({ length: 500 }, (_, i) => `bot-${i}`),
          }),
        })
      ).status,
    ).toBe(400);

    // Concurrent double-click adding bot-b: idempotent, no duplicates, no error.
    const [r1, r2] = await Promise.all([
      ownerApp.request("/api/channels/ch-space/agents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-b"] }),
      }),
      ownerApp.request("/api/channels/ch-space/agents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentIds: ["bot-b"] }),
      }),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const body1 = (await r1.json()) as { channel: { agentIds: string[] } };
    expect(body1.channel.agentIds).toEqual(["bot-a", "bot-b"]);

    // Removing bot-b succeeds; attempting to remove the last agent (bot-a) returns 400.
    const del1 = await ownerApp.request("/api/channels/ch-space/agents/bot-b", {
      method: "DELETE",
    });
    expect(del1.status).toBe(200);
    const delLast = await ownerApp.request(
      "/api/channels/ch-space/agents/bot-a",
      { method: "DELETE" },
    );
    expect(delLast.status).toBe(400);
  });
});
