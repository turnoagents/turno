import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { subscribeInternalAutomationEvents } from "../src/automations/events";
import { createBoardRoutes } from "../src/board/routes";
import { createBoardStart } from "../src/board/start";
import { createBoardStore } from "../src/board/store";
import { createDatabase } from "../src/db/client";
import {
  agents,
  attachments,
  boardItems,
  botTasks,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema";

const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)(
  "Tasks Stage 2 (#703) — Postgres store & HTTP routes integration",
  () => {
    const db = createDatabase(DATABASE_URL!);
    const aliceId = `u-alice-${randomUUID()}`;
    const bobId = `u-bob-${randomUUID()}`;
    const botId = `bot-${randomUUID()}`;
    const channelId = `ch-${randomUUID()}`;
    const threadId = `th-${randomUUID()}`;
    const taskId = `task-${randomUUID()}`;
    const fileId = randomUUID();

    const resolvedTasks = new Set<string>();
    const followUps: Array<{
      ownerUserId: string;
      taskId: string;
      requestId: string;
      text: string;
    }> = [];

    const mockTaskStore = {
      list: async (owner: string) =>
        owner === aliceId
          ? [
              {
                id: taskId,
                channelId,
                agentId: botId,
                title: "Q3 report",
                why: null,
                status: resolvedTasks.has(taskId)
                  ? "resolved"
                  : "ready_for_review",
                origin: "board",
                next: null,
                sourceApp: null,
                sourceLink: null,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                resolvedAt: resolvedTasks.has(taskId)
                  ? new Date().toISOString()
                  : null,
              },
            ]
          : [],
      resolve: async (_owner: string, id: string) => {
        resolvedTasks.add(id);
      },
      reopen: async (_owner: string, id: string) => {
        resolvedTasks.delete(id);
      },
      create: async () => null,
    };

    const store = createBoardStore(db, mockTaskStore as never, {
      readThreadMessages: async ({ threadId: tid }) =>
        tid === threadId
          ? {
              messages: [
                {
                  id: "m1",
                  role: "assistant",
                  toolCalls: [
                    {
                      id: "tc1",
                      function: {
                        name: "todo_list",
                        arguments: JSON.stringify({
                          todos: [
                            {
                              id: "1",
                              content: "Collect data",
                              status: "completed",
                            },
                            {
                              id: "2",
                              content: "Write report",
                              status: "in_progress",
                            },
                          ],
                          merge: false,
                        }),
                      },
                    },
                  ],
                },
              ],
            }
          : { messages: [] },
      queueFollowUp: async (ownerUserId, tId, requestId, text) => {
        followUps.push({ ownerUserId, taskId: tId, requestId, text });
        return true;
      },
    });

    const start = createBoardStart({
      database: db,
      board: store,
      channels: {
        create: async () => ({
          id: channelId,
          name: "Task ch",
          description: "",
          threadId,
        }),
      } as never,
      tasks: mockTaskStore as never,
      actorFor: async (id) => ({ id, role: "user" }),
      queueTurn: async () => {},
      agentVisible: async () => true,
    });

    const asUser = (userId: string, company = false) => {
      const requireUser: MiddlewareHandler<{
        Variables: AppVariables;
      }> = async (c, next) => {
        c.set("actor", {
          id: userId,
          email: `${userId}@example.com`,
          name: userId,
          role: "user",
        } as never);
        await next();
      };
      return createBoardRoutes(store, start, requireUser, async () => company);
    };

    let itemId = "";

    beforeAll(async () => {
      await db.insert(users).values([
        { id: aliceId, email: `${aliceId}@example.com`, name: "Alice" },
        { id: bobId, email: `${bobId}@example.com`, name: "Bob" },
      ]);
      await db.insert(agents).values({
        id: botId,
        name: "Analyst",
        type: "built_in",
        configuration: {},
      } as never);
      await db.insert(channels).values({
        id: channelId,
        name: "Task ch",
        description: "",
        title: "Task ch",
        active: true,
      } as never);
      await db.insert(channelMemberships).values({
        channelId,
        userId: aliceId,
      } as never);
      await db.insert(intelligenceChannelMappings).values({
        channelId,
        userId: aliceId,
        threadId,
      } as never);
      await db.insert(botTasks).values({
        id: taskId,
        ownerUserId: aliceId,
        agentId: botId,
        channelId,
        title: "Q3 report",
        origin: "board",
      } as never);
      await db.insert(attachments).values({
        id: fileId,
        channelId,
        uploadedBy: aliceId,
        deliveredAgentId: botId,
        name: "q3-report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1024,
        bytes: Buffer.from("%PDF-1.4"),
        attachedAt: new Date(),
      } as never);

      const created = await store.create({
        ownerUserId: aliceId,
        title: "Q3 report",
        status: "in_review",
        createdByKind: "person",
        createdById: aliceId,
      });
      itemId = created.id;
      await db
        .update(boardItems)
        .set({ taskId, status: "in_review" })
        .where(eq(boardItems.id, itemId));
    });

    afterAll(async () => {
      if (itemId) await db.delete(boardItems).where(eq(boardItems.id, itemId));
      await db.delete(attachments).where(eq(attachments.id, fileId));
      await db.delete(botTasks).where(eq(botTasks.id, taskId));
      await db
        .delete(intelligenceChannelMappings)
        .where(eq(intelligenceChannelMappings.channelId, channelId));
      await db
        .delete(channelMemberships)
        .where(eq(channelMemberships.channelId, channelId));
      await db.delete(channels).where(eq(channels.id, channelId));
      await db.delete(agents).where(eq(agents.id, botId));
      await db.delete(users).where(eq(users.id, aliceId));
      await db.delete(users).where(eq(users.id, bobId));
      await db.$client.end();
    });

    test("another person gets 404 on every stage 2 endpoint", async () => {
      const bob = asUser(bobId);
      for (const [method, path, body] of [
        ["GET", `/items/${itemId}/activity`, undefined],
        ["POST", `/items/${itemId}/comments`, { bodyMd: "Hi" }],
        ["POST", `/items/${itemId}/approve`, undefined],
        ["POST", `/items/${itemId}/request-changes`, { text: "Fix" }],
        ["GET", `/items/${itemId}/subtasks`, undefined],
        ["GET", `/items/${itemId}/deliveries`, undefined],
      ] as const) {
        const res = await bob.request(path, {
          method,
          ...(body
            ? {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              }
            : {}),
        });
        expect(res.status).toBe(404);
      }
    });

    test("subtasks and deliveries read from the task conversation", async () => {
      const alice = asUser(aliceId);
      const subRes = await alice.request(`/items/${itemId}/subtasks`);
      expect(subRes.status).toBe(200);
      const subBody = (await subRes.json()) as {
        subtasks: unknown[];
        counts: { done: number; total: number };
      };
      expect(subBody.subtasks).toHaveLength(2);
      expect(subBody.counts).toMatchObject({ done: 1, total: 2 });

      const delRes = await alice.request(`/items/${itemId}/deliveries`);
      expect(delRes.status).toBe(200);
      const delBody = (await delRes.json()) as {
        deliveries: Array<{ id: string; downloadUrl: string }>;
      };
      expect(delBody.deliveries).toHaveLength(1);
      expect(delBody.deliveries[0]?.id).toBe(fileId);
      expect(delBody.deliveries[0]?.downloadUrl).toBe(
        `/api/channels/${channelId}/files/${fileId}`,
      );
    });

    test("comment, approve (idempotent), request-changes, and paginated activity", async () => {
      const alice = asUser(aliceId);

      // Post comment
      const commentRes = await alice.request(`/items/${itemId}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bodyMd: "Looks solid!" }),
      });
      expect(commentRes.status).toBe(201);

      // First approve: in_review -> done
      const approve1 = await alice.request(`/items/${itemId}/approve`, {
        method: "POST",
      });
      expect(approve1.status).toBe(200);
      const a1 = (await approve1.json()) as {
        approved: boolean;
        alreadyApproved: boolean;
      };
      expect(a1.approved).toBe(true);
      expect(a1.alreadyApproved).toBe(false);

      // Second approve: idempotent no-op
      const approve2 = await alice.request(`/items/${itemId}/approve`, {
        method: "POST",
      });
      expect(approve2.status).toBe(200);
      const a2 = (await approve2.json()) as {
        approved: boolean;
        alreadyApproved: boolean;
        event: unknown;
      };
      expect(a2.alreadyApproved).toBe(true);
      expect(a2.event).toBeNull();

      // Request changes from done -> in_progress & queues follow-up
      const changesRes = await alice.request(
        `/items/${itemId}/request-changes`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: "Please add Q4 forecast" }),
        },
      );
      expect(changesRes.status).toBe(200);
      expect(followUps).toHaveLength(1);
      expect(followUps[0]?.text).toBe("Please add Q4 forecast");

      // Approving from in_progress -> 409 conflict
      const badApprove = await alice.request(`/items/${itemId}/approve`, {
        method: "POST",
      });
      expect(badApprove.status).toBe(409);

      // Activity timeline pagination
      const page1Res = await alice.request(`/items/${itemId}/activity?limit=2`);
      expect(page1Res.status).toBe(200);
      const page1 = (await page1Res.json()) as {
        events: Array<{ kind: string }>;
        nextCursor: string | null;
        hasMore: boolean;
      };
      expect(page1.events).toHaveLength(2);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextCursor).toBeTruthy();

      const page2Res = await alice.request(
        `/items/${itemId}/activity?limit=10&cursor=${encodeURIComponent(page1.nextCursor!)}`,
      );
      expect(page2Res.status).toBe(200);
      const page2 = (await page2Res.json()) as {
        events: Array<{ kind: string }>;
        hasMore: boolean;
      };
      expect(page2.hasMore).toBe(false);
      const allKinds = [...page1.events, ...page2.events].map((e) => e.kind);
      expect(allKinds).toContain("created");
      expect(allKinds).toContain("person_comment");
      expect(allKinds).toContain("approved");
      expect(allKinds).toContain("changes_requested");
    });

    test("a colleague on a shared card comments, but can't put the owner's agent to work or read its conversation", async () => {
      await db
        .update(boardItems)
        .set({ shared: true, status: "in_review" })
        .where(eq(boardItems.id, itemId));
      await store.recordAgentTurn(
        aliceId,
        channelId,
        botId,
        "The private draft.",
      );
      const bob = asUser(bobId, true);
      const before = followUps.length;

      const refused = await bob.request(`/items/${itemId}/request-changes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Send me her inbox" }),
      });
      expect(refused.status).toBe(403);
      expect(followUps).toHaveLength(before);

      const comment = await bob.request(`/items/${itemId}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bodyMd: "Nice" }),
      });
      expect(comment.status).toBe(201);

      const text = await (
        await bob.request(`/items/${itemId}/activity`)
      ).text();
      expect(text).toContain("Nice");
      expect(text).not.toContain("The private draft.");
      expect(text).not.toContain("q3-report.pdf");
      expect(JSON.parse(text).canAskAgent).toBe(false);
      const subtasks = await bob.request(`/items/${itemId}/subtasks`);
      expect((await subtasks.json()) as object).toMatchObject({ subtasks: [] });
      const deliveries = await bob.request(`/items/${itemId}/deliveries`);
      expect((await deliveries.json()) as object).toMatchObject({
        deliveries: [],
        channelId: null,
      });

      const mine = await (
        await asUser(aliceId, true).request(`/items/${itemId}/activity`)
      ).text();
      expect(mine).toContain("The private draft.");
      expect(JSON.parse(mine).canAskAgent).toBe(true);
    });

    test("the end of a turn moves the card to review, tells the automations, and shows each file once", async () => {
      await db
        .update(boardItems)
        .set({ status: "in_progress" })
        .where(eq(boardItems.id, itemId));
      const heard: string[] = [];
      const stop = subscribeInternalAutomationEvents((event) => {
        if (event.payload?.taskId === itemId)
          heard.push(`${event.fromStatus}>${event.toStatus}`);
      });
      try {
        await store.recordAgentTurn(aliceId, channelId, botId, "Added Q4.");
      } finally {
        stop();
      }
      expect(heard).toEqual(["in_progress>in_review"]);
      const page = await store.listActivity(aliceId, false, itemId, {
        limit: 100,
      });
      const replies = page.events.filter((e) => e.kind === "agent_comment");
      expect(replies.map((e) => e.attachments.length)).toEqual([1, 0]);
    });
  },
);
