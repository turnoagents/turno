import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import type { TurnRunner } from "../src/channels/delivery";
import { createGroupStore } from "../src/channels/group";
import {
  createChannelQueueDrainer,
  createChannelQueueRoutes,
  createChannelQueueStore,
} from "../src/channels/queue";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  attachments,
  channelMemberships,
  channelQueuedMessages,
  channels,
  intelligenceChannelMappings,
  localThreadMessage,
  users,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const databaseUrl = testDatabaseUrl();
const database = createDatabase(databaseUrl, TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const channelStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-queue-133"),
);
const queueStore = createChannelQueueStore(database);

const testPrefix = `queue-133-${randomUUID()}`;
const createdUserIds: string[] = [];
const createdAgentIds: string[] = [];
const createdChannelIds: string[] = [];
const createdThreadIds: string[] = [];

afterEach(async () => {
  for (const threadId of createdThreadIds.splice(0)) {
    await database
      .delete(localThreadMessage)
      .where(eq(localThreadMessage.threadId, threadId));
  }
  for (const channelId of createdChannelIds.splice(0)) {
    await database
      .delete(channelQueuedMessages)
      .where(eq(channelQueuedMessages.channelId, channelId));
    await database
      .delete(attachments)
      .where(eq(attachments.channelId, channelId));
    await database
      .delete(intelligenceChannelMappings)
      .where(eq(intelligenceChannelMappings.channelId, channelId));
    await database.delete(channels).where(eq(channels.id, channelId));
  }
  for (const agentId of createdAgentIds.splice(0)) {
    await database
      .delete(agentProfiles)
      .where(eq(agentProfiles.agentId, agentId));
    await database.delete(agents).where(eq(agents.id, agentId));
  }
  for (const userId of createdUserIds.splice(0)) {
    await database.delete(users).where(eq(users.id, userId));
  }
});

afterAll(async () => {
  await database.$client.close();
});

async function createUser(name = "Queue Test User"): Promise<AgentActor> {
  const id = `${testPrefix}-user-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${id}@example.test`,
    name,
  });
  createdUserIds.push(id);
  return { id, role: "user" };
}

async function createAgent(owner: AgentActor, name = "Queue Bot") {
  const profile = await profileStore.create(owner, {
    name,
    title: "Queue Assistant",
    roleDescription: "Handle queued messages.",
    visibility: "private",
  });
  createdAgentIds.push(profile.id);
  return profile.id;
}

async function createChannel(owner: AgentActor, agentIds: string[]) {
  const channel = await channelStore.create(owner, agentIds);
  createdChannelIds.push(channel.id);
  createdThreadIds.push(channel.threadId);
  return channel;
}

async function addMember(channelId: string, userId: string) {
  await database.insert(channelMemberships).values({
    channelId,
    userId,
    role: "member",
  });
}

function makeFakeClock(initialMs = 1_700_000_000_000) {
  let currentMs = initialMs;
  let nextHandle = 1;
  const timers = new Map<number, { fireAt: number; fn: () => void }>();

  return {
    now: () => new Date(currentMs),
    schedule: (fn: () => void, ms: number) => {
      const handle = nextHandle++;
      timers.set(handle, { fireAt: currentMs + ms, fn });
      return handle;
    },
    cancelSchedule: (handle: unknown) => {
      timers.delete(handle as number);
    },
    advanceBy: (ms: number) => {
      currentMs += ms;
      const due = [...timers.entries()]
        .filter(([, entry]) => entry.fireAt <= currentMs)
        .sort((a, b) => a[1].fireAt - b[1].fireAt);
      for (const [handle, entry] of due) {
        timers.delete(handle);
        entry.fn();
      }
    },
    pendingCount: () => timers.size,
  };
}

function buildQueueApp(
  actorRef: { current: AgentActor },
  drainer?: ReturnType<typeof createChannelQueueDrainer>,
) {
  const app = new Hono();
  app.route(
    "/api/channels",
    createChannelQueueRoutes(
      queueStore,
      async (c, next) => {
        c.set("actor", actorRef.current);
        await next();
      },
      drainer
        ? {
            onEnqueued: (channelId) => drainer.onEnqueued(channelId),
            onClientClaimed: (channelId) => drainer.onClientClaimed(channelId),
            onClientSent: (channelId) => drainer.onClientSent(channelId),
          }
        : undefined,
    ),
  );
  return app;
}

async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 2_000,
) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for condition");
}

describe("133 server-side channel queue (real Postgres)", () => {
  test("crash between claim and send: stale sending (>2 min) recovers to queued and sends once, or marks sent if already in local_thread_message", async () => {
    const owner = await createUser("Alice");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);

    const item1 = await queueStore.enqueue(owner, channel.id, {
      content: "Never reached thread",
    });
    const item2 = await queueStore.enqueue(owner, channel.id, {
      content: "Already persisted in thread",
    });

    // Simulate both items stuck in 'sending' from a dead process 3 minutes ago.
    const threeMinutesAgo = new Date(Date.now() - 180_000);
    await database
      .update(channelQueuedMessages)
      .set({
        state: "sending",
        claimedBy: "server",
        claimedAt: threeMinutesAgo,
      })
      .where(eq(channelQueuedMessages.id, item1.id));

    await database
      .update(channelQueuedMessages)
      .set({
        state: "sending",
        claimedBy: "server",
        claimedAt: threeMinutesAgo,
      })
      .where(eq(channelQueuedMessages.id, item2.id));

    // Persist item2 in local_thread_message (simulating crash after thread write, before markSent).
    await database.insert(localThreadMessage).values({
      threadId: channel.threadId,
      messageId: item2.id,
      ordinal: 1,
      runId: "run-crash-1",
      userId: owner.id,
      agentId,
      role: "user",
      payload: { id: item2.id, role: "user", content: item2.content },
    });

    const dispatched: Array<{ id: string; content: unknown }> = [];
    const clock = makeFakeClock(Date.now());
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async () => owner,
      channelOf: async () => ({
        threadId: channel.threadId,
        agentIds: [agentId],
      }),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        dispatched.push({
          id: input.userMessage.id,
          content: input.userMessage.content,
        });
        return { text: "ok" };
      }) as TurnRunner,
      initiator: { kind: "user", userId: owner.id },
      isChannelBusy: () => false,
      isThreadLive: () => false,
      clientClaimGraceMs: 0,
      staleSendingMs: 120_000,
      now: clock.now,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
    });

    await drainer.recoverAndResumeOnStartup();
    clock.advanceBy(1);
    await waitForCondition(() => dispatched.length === 1);

    // Only item1 should have been dispatched; item2 was already in local_thread_message so marked sent.
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.id).toBe(item1.id);

    const remaining = await queueStore.list(owner, channel.id);
    expect(remaining.items).toHaveLength(0);

    const rows = await database
      .select()
      .from(channelQueuedMessages)
      .where(eq(channelQueuedMessages.channelId, channel.id));
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(item1.id)?.state).toBe("sent");
    expect(byId.get(item2.id)?.state).toBe("sent");
  });

  test("enqueue after turn already finished drains automatically", async () => {
    const owner = await createUser("Bob");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);

    const dispatched: string[] = [];
    const clock = makeFakeClock();
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async () => owner,
      channelOf: async () => ({
        threadId: channel.threadId,
        agentIds: [agentId],
      }),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        dispatched.push(String(input.userMessage.content));
        return { text: "done" };
      }) as TurnRunner,
      initiator: { kind: "user", userId: owner.id },
      isChannelBusy: () => false,
      clientClaimGraceMs: 8_000,
      now: clock.now,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
    });

    const app = buildQueueApp({ current: owner }, drainer);
    const res = await app.request(`/api/channels/${channel.id}/queue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "Late follow-up" }),
    });
    expect(res.status).toBe(201);

    // Wait for grace timer to be scheduled, then advance 8s so server drains.
    await waitForCondition(() => clock.pendingCount() === 1);
    clock.advanceBy(8_000);
    await waitForCondition(() => dispatched.length === 1);

    expect(dispatched).toEqual(["Late follow-up"]);
  });

  test("server restart with 2 queued items drains in deterministic (created_at, id) order, one at a time", async () => {
    const owner = await createUser("Carol");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);

    // Insert 2 items with identical created_at to verify deterministic (created_at, id) ordering.
    const sameTime = new Date("2026-12-13T12:00:00.000Z");
    const idA = "00000000-0000-4000-8000-000000000001";
    const idB = "00000000-0000-4000-8000-000000000002";
    await database.insert(channelQueuedMessages).values([
      {
        id: idB,
        channelId: channel.id,
        userId: owner.id,
        content: "Second by id",
        state: "queued",
        createdAt: sameTime,
        updatedAt: sameTime,
      },
      {
        id: idA,
        channelId: channel.id,
        userId: owner.id,
        content: "First by id",
        state: "queued",
        createdAt: sameTime,
        updatedAt: sameTime,
      },
    ]);

    const order: string[] = [];
    let activeRuns = 0;
    let maxConcurrent = 0;
    const clock = makeFakeClock();
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async () => owner,
      channelOf: async () => ({
        threadId: channel.threadId,
        agentIds: [agentId],
      }),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        activeRuns += 1;
        maxConcurrent = Math.max(maxConcurrent, activeRuns);
        order.push(String(input.userMessage.content));
        await new Promise((r) => setTimeout(r, 20));
        activeRuns -= 1;
        return { text: "ok" };
      }) as TurnRunner,
      initiator: { kind: "user", userId: owner.id },
      isChannelBusy: () => false,
      clientClaimGraceMs: 0,
      now: clock.now,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
    });

    await drainer.recoverAndResumeOnStartup();

    expect(order).toEqual(["First by id", "Second by id"]);
    expect(maxConcurrent).toBe(1);
  });

  test("open app claims item within 8s grace window: server does NOT send again", async () => {
    const owner = await createUser("Dave");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);

    const serverDispatched: string[] = [];
    const clock = makeFakeClock();
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async () => owner,
      channelOf: async () => ({
        threadId: channel.threadId,
        agentIds: [agentId],
      }),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        serverDispatched.push(String(input.userMessage.content));
        return { text: "server" };
      }) as TurnRunner,
      initiator: { kind: "user", userId: owner.id },
      isChannelBusy: () => false,
      clientClaimGraceMs: 8_000,
      now: clock.now,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
    });

    const app = buildQueueApp({ current: owner }, drainer);
    const createRes = await app.request(`/api/channels/${channel.id}/queue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "Handle in open browser" }),
    });
    const created = (await createRes.json()) as { id: string };
    await waitForCondition(() => clock.pendingCount() === 1);

    // Open app claims it at t=2s and confirms sent.
    clock.advanceBy(2_000);
    const claimRes = await app.request(
      `/api/channels/${channel.id}/queue/${created.id}/claim`,
      { method: "POST" },
    );
    expect(claimRes.status).toBe(200);

    // Advance well past 8s grace window.
    clock.advanceBy(15_000);
    await new Promise((r) => setTimeout(r, 30));
    expect(serverDispatched).toHaveLength(0);

    const sentRes = await app.request(
      `/api/channels/${channel.id}/queue/${created.id}/sent`,
      { method: "POST" },
    );
    expect(sentRes.status).toBe(200);
    expect((await queueStore.list(owner, channel.id)).items).toHaveLength(0);
  });

  test("nobody claims in 8s (injected clock): server drains automatically", async () => {
    const owner = await createUser("Eve");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);

    await queueStore.enqueue(owner, channel.id, {
      content: "Phone locked after enqueue",
    });

    const dispatched: string[] = [];
    const clock = makeFakeClock();
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async () => owner,
      channelOf: async () => ({
        threadId: channel.threadId,
        agentIds: [agentId],
      }),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        dispatched.push(String(input.userMessage.content));
        return { text: "ok" };
      }) as TurnRunner,
      initiator: { kind: "user", userId: owner.id },
      isChannelBusy: () => false,
      clientClaimGraceMs: 8_000,
      now: clock.now,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
    });

    drainer.onChannelBecameFree(channel.id);
    await waitForCondition(() => clock.pendingCount() === 1);

    // At 7.9s, server has not sent yet.
    clock.advanceBy(7_900);
    await new Promise((r) => setTimeout(r, 20));
    expect(dispatched).toHaveLength(0);

    // At 8.0s, server claims and sends.
    clock.advanceBy(100);
    await waitForCondition(() => dispatched.length === 1);
    expect(dispatched).toEqual(["Phone locked after enqueue"]);
  });

  test("two devices claim the same item concurrently: one gets 200, the other gets 409", async () => {
    const owner = await createUser("Frank");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);

    const item = await queueStore.enqueue(owner, channel.id, {
      content: "Race between laptop and phone",
    });
    const app = buildQueueApp({ current: owner });

    const [res1, res2] = await Promise.all([
      app.request(`/api/channels/${channel.id}/queue/${item.id}/claim`, {
        method: "POST",
      }),
      app.request(`/api/channels/${channel.id}/queue/${item.id}/claim`, {
        method: "POST",
      }),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
  });

  test("queued item with commandIds and connectionKeys reaches runTurn with skill and connection text", async () => {
    const owner = await createUser("Grace");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);

    await queueStore.enqueue(owner, channel.id, {
      content: "Summarize my inbox",
      commandIds: ["daily-brief"],
      connectionKeys: ["gmail", "google-calendar"],
    });

    const received: Array<{ content: unknown; skill?: string }> = [];
    const clock = makeFakeClock();
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async () => owner,
      channelOf: async () => ({
        threadId: channel.threadId,
        agentIds: [agentId],
      }),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        received.push({
          content: input.userMessage.content,
          skill: input.skill,
        });
        return { text: "done" };
      }) as TurnRunner,
      initiator: { kind: "user", userId: owner.id },
      isChannelBusy: () => false,
      clientClaimGraceMs: 0,
      now: clock.now,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
    });

    await drainer.drainChannelNow(channel.id);

    expect(received).toHaveLength(1);
    expect(received[0]?.skill).toBe("daily-brief");
    const text = String(received[0]?.content);
    expect(text).toContain("/daily-brief");
    expect(text).toContain("Use the gmail app.");
    expect(text).toContain("Use the google-calendar app.");
    expect(text).toContain("Summarize my inbox");
  });

  test("turn fails with error: queue pauses, records last_error on that item, and does NOT dispatch next item", async () => {
    const owner = await createUser("Heidi");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);

    const first = await queueStore.enqueue(owner, channel.id, {
      content: "Failing first message",
    });
    const second = await queueStore.enqueue(owner, channel.id, {
      content: "Must wait behind failure",
    });

    const dispatched: string[] = [];
    const clock = makeFakeClock();
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async () => owner,
      channelOf: async () => ({
        threadId: channel.threadId,
        agentIds: [agentId],
      }),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        dispatched.push(String(input.userMessage.content));
        throw new Error("Upstream model unavailable");
      }) as TurnRunner,
      initiator: { kind: "user", userId: owner.id },
      isChannelBusy: () => false,
      clientClaimGraceMs: 0,
      now: clock.now,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
    });

    await drainer.drainChannelNow(channel.id);
    // Even if another drain trigger arrives, the paused queue must NOT skip to second.
    await drainer.drainChannelNow(channel.id);

    expect(dispatched).toEqual(["Failing first message"]);
    const list = await queueStore.list(owner, channel.id);
    expect(list.lastError).toBe("Upstream model unavailable");
    expect(list.items.map((i) => i.id)).toEqual([first.id, second.id]);
    expect(list.items[0]?.state).toBe("queued");
    expect(list.items[0]?.lastError).toBe("Upstream model unavailable");
    expect(list.items[1]?.lastError).toBeNull();
  });

  test("security: other member cannot claim/edit/cancel/sent/release someone else's item, foreign attachment rejected, oversized text rejected", async () => {
    const owner = await createUser("Ivan");
    const teammate = await createUser("Judy");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    const otherChannel = await createChannel(owner, [agentId]);
    await addMember(channel.id, teammate.id);

    // Owner enqueues an item in shared channel.
    const item = await queueStore.enqueue(owner, channel.id, {
      content: "Owner private queued msg",
    });

    // Teammate CAN list and see owner's authorName, but CANNOT mutate/claim it.
    const teammateList = await queueStore.list(teammate, channel.id);
    expect(teammateList.items).toHaveLength(1);
    expect(teammateList.items[0]?.authorName).toBe("Ivan");

    const actorRef = { current: teammate };
    const app = buildQueueApp(actorRef);

    const claimRes = await app.request(
      `/api/channels/${channel.id}/queue/${item.id}/claim`,
      { method: "POST" },
    );
    expect(claimRes.status).toBe(404);

    const editRes = await app.request(
      `/api/channels/${channel.id}/queue/${item.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "Tampered" }),
      },
    );
    expect(editRes.status).toBe(404);

    const cancelRes = await app.request(
      `/api/channels/${channel.id}/queue/${item.id}`,
      { method: "DELETE" },
    );
    expect(cancelRes.status).toBe(404);

    const sentRes = await app.request(
      `/api/channels/${channel.id}/queue/${item.id}/sent`,
      { method: "POST" },
    );
    expect(sentRes.status).toBe(404);

    const releaseRes = await app.request(
      `/api/channels/${channel.id}/queue/${item.id}/release`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: "fake" }),
      },
    );
    expect(releaseRes.status).toBe(404);

    // Attachment belonging to another channel must be rejected (404).
    const [foreignAttachment] = await database
      .insert(attachments)
      .values({
        channelId: otherChannel.id,
        uploadedBy: owner.id,
        name: "secret.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        bytes: Buffer.from("hello"),
      })
      .returning();

    actorRef.current = owner;
    const foreignAttRes = await app.request(
      `/api/channels/${channel.id}/queue`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "With foreign attachment",
          attachmentIds: [foreignAttachment?.id],
        }),
      },
    );
    expect(foreignAttRes.status).toBe(404);

    // Oversized text (> 32,000 chars) must be rejected (400).
    const oversizedRes = await app.request(
      `/api/channels/${channel.id}/queue`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "x".repeat(32_001) }),
      },
    );
    expect(oversizedRes.status).toBe(400);
  });

  test("Volta 4 A: app claims item, persists message with messageId=item.id, tab closes; after 2 min recovery marks sent and does NOT resend", async () => {
    const owner = await createUser("A-User");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);

    const item = await queueStore.enqueue(owner, channel.id, {
      content: "Sent by app before tab closed",
    });
    if (!item) throw new Error("Expected queued item");

    const serverDispatched: string[] = [];
    const clock = makeFakeClock(Date.now());
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async () => owner,
      channelOf: async () => ({
        threadId: channel.threadId,
        agentIds: [agentId],
      }),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        serverDispatched.push(String(input.userMessage.content));
        return { text: "server-duplicate" };
      }) as TurnRunner,
      initiator: { kind: "user", userId: owner.id },
      isChannelBusy: () => false,
      isThreadLive: () => false,
      clientClaimGraceMs: 0,
      staleSendingMs: 120_000,
      now: clock.now,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
    });

    const app = buildQueueApp({ current: owner }, drainer);
    const claimRes = await app.request(
      `/api/channels/${channel.id}/queue/${item.id}/claim`,
      { method: "POST" },
    );
    expect(claimRes.status).toBe(200);

    // Align DB claimed_at to fake clock's current time so advancing fake clock crosses staleSendingMs.
    await database
      .update(channelQueuedMessages)
      .set({ claimedAt: clock.now() })
      .where(eq(channelQueuedMessages.id, item.id));

    // Simulate open app persisting user message using messageId = claimed.id, then tab vanishing without /sent.
    await database.insert(localThreadMessage).values({
      threadId: channel.threadId,
      messageId: item.id,
      ordinal: 1,
      runId: "run-app-closed-1",
      userId: owner.id,
      agentId,
      role: "user",
      payload: { id: item.id, role: "user", content: item.content },
    });

    // Advance 2 min + 1s so the scheduled stale recovery fires.
    clock.advanceBy(121_000);
    await waitForCondition(async () => {
      const [row] = await database
        .select({ state: channelQueuedMessages.state })
        .from(channelQueuedMessages)
        .where(eq(channelQueuedMessages.id, item.id));
      return row?.state === "sent";
    });

    expect(serverDispatched).toHaveLength(0);
  });

  test("Volta 4 B: successful new turn clears paused queue error and resumes draining", async () => {
    const owner = await createUser("B-User");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);

    const item = await queueStore.enqueue(owner, channel.id, {
      content: "Waiting behind paused error",
    });
    if (!item) throw new Error("Expected queued item");
    await queueStore.recordError(
      channel.id,
      "Previous turn timed out",
      item.id,
    );

    const dispatched: string[] = [];
    const clock = makeFakeClock();
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async () => owner,
      channelOf: async () => ({
        threadId: channel.threadId,
        agentIds: [agentId],
      }),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        dispatched.push(String(input.userMessage.content));
        return { text: "resumed" };
      }) as TurnRunner,
      initiator: { kind: "user", userId: owner.id },
      isChannelBusy: () => false,
      clientClaimGraceMs: 0,
      now: clock.now,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
    });

    // While paused, draining does nothing.
    await drainer.drainChannelNow(channel.id);
    expect(dispatched).toHaveLength(0);

    // A new direct turn finishes cleanly -> clears pause error and drains queued item.
    await drainer.onTurnFinished({
      actorId: owner.id,
      agentId,
      threadId: channel.threadId,
      outcome: "ok",
    });

    expect(dispatched).toEqual(["Waiting behind paused error"]);
    const after = await queueStore.list(owner, channel.id);
    expect(after?.items).toHaveLength(0);
    expect(after?.lastError).toBeNull();
  });

  test("Volta 4 C: POST /:channelId/queue/:itemId/retry clears last_error for author and resumes, returns 404 for teammate", async () => {
    const owner = await createUser("C-Owner");
    const teammate = await createUser("C-Teammate");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    await addMember(channel.id, teammate.id);

    const item = await queueStore.enqueue(owner, channel.id, {
      content: "Retry me please",
    });
    if (!item) throw new Error("Expected queued item");
    await queueStore.recordError(channel.id, "Model 503", item.id);

    const dispatched: string[] = [];
    const clock = makeFakeClock();
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async () => owner,
      channelOf: async () => ({
        threadId: channel.threadId,
        agentIds: [agentId],
      }),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        dispatched.push(String(input.userMessage.content));
        return { text: "ok" };
      }) as TurnRunner,
      initiator: { kind: "user", userId: owner.id },
      isChannelBusy: () => false,
      clientClaimGraceMs: 0,
      now: clock.now,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
    });

    const actorRef = { current: teammate };
    const app = buildQueueApp(actorRef, drainer);

    // Teammate gets 404.
    const teammateRes = await app.request(
      `/api/channels/${channel.id}/queue/${item.id}/retry`,
      { method: "POST" },
    );
    expect(teammateRes.status).toBe(404);
    expect(dispatched).toHaveLength(0);

    // Author gets 200, error cleared, and item drains automatically.
    actorRef.current = owner;
    const ownerRes = await app.request(
      `/api/channels/${channel.id}/queue/${item.id}/retry`,
      { method: "POST" },
    );
    expect(ownerRes.status).toBe(200);
    const body = (await ownerRes.json()) as { lastError: string | null };
    expect(body.lastError).toBeNull();

    await waitForCondition(() => dispatched.length === 1);
    expect(dispatched).toEqual(["Retry me please"]);
  });

  test("Volta 4 D: startup recovers claimed_by='server' immediately, schedules claimed_at+2min for client claims, and onClientClaimed schedules +2min check", async () => {
    const owner = await createUser("D-User");
    const agentId = await createAgent(owner);
    const chServer = await createChannel(owner, [agentId]);
    const chClientStartup = await createChannel(owner, [agentId]);
    const chClientLive = await createChannel(owner, [agentId]);

    const nowMs = Date.now();
    const serverItem = await queueStore.enqueue(owner, chServer.id, {
      content: "Server died 5s after claim",
    });
    const clientStartupItem = await queueStore.enqueue(
      owner,
      chClientStartup.id,
      { content: "Client claimed 30s before restart" },
    );
    if (!serverItem || !clientStartupItem) {
      throw new Error("Expected queued items");
    }

    // Mark serverItem as sending 5 seconds ago by 'server'.
    await database
      .update(channelQueuedMessages)
      .set({
        state: "sending",
        claimedBy: "server",
        claimedAt: new Date(nowMs - 5_000),
      })
      .where(eq(channelQueuedMessages.id, serverItem.id));

    // Mark clientStartupItem as sending 30 seconds ago by a client device.
    await database
      .update(channelQueuedMessages)
      .set({
        state: "sending",
        claimedBy: `client:${owner.id}`,
        claimedAt: new Date(nowMs - 30_000),
      })
      .where(eq(channelQueuedMessages.id, clientStartupItem.id));

    const dispatched: string[] = [];
    const clock = makeFakeClock(nowMs);
    const channelMap = new Map([
      [chServer.id, chServer.threadId],
      [chClientStartup.id, chClientStartup.threadId],
      [chClientLive.id, chClientLive.threadId],
    ]);
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => null,
      actorFor: async () => owner,
      channelOf: async (_actor, channelId) => {
        const threadId = channelMap.get(channelId);
        return threadId ? { threadId, agentIds: [agentId] } : null;
      },
      recordActivity: async () => {},
      runTurn: (async (input) => {
        dispatched.push(String(input.userMessage.content));
        return { text: "ok" };
      }) as TurnRunner,
      initiator: { kind: "user", userId: owner.id },
      isChannelBusy: () => false,
      isThreadLive: () => false,
      clientClaimGraceMs: 0,
      staleSendingMs: 120_000,
      now: clock.now,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
    });

    // 1. Startup immediately recovers claimed_by='server' (even 5s old) and drains it,
    //    while leaving the 30s-old client claim alone until claimed_at + 2 min.
    const startupRecovery = await drainer.recoverAndResumeOnStartup();
    expect(startupRecovery.recoveredToQueued).toContain(serverItem.id);
    expect(startupRecovery.recoveredToQueued).not.toContain(
      clientStartupItem.id,
    );
    expect(dispatched).toEqual(["Server died 5s after claim"]);

    // 2. Advancing 89s (total 119s since client claim): still waiting.
    clock.advanceBy(89_000);
    await new Promise((r) => setTimeout(r, 20));
    expect(dispatched).toEqual(["Server died 5s after claim"]);

    // Advancing 2s more (total 121s > 120s): scheduled startup check fires and drains clientStartupItem.
    clock.advanceBy(2_000);
    await waitForCondition(() => dispatched.length === 2);
    expect(dispatched).toEqual([
      "Server died 5s after claim",
      "Client claimed 30s before restart",
    ]);

    // 3. Live client claim via HTTP route schedules +2 min recovery check when client vanishes.
    const clientLiveItem = await queueStore.enqueue(owner, chClientLive.id, {
      content: "Client claimed live then vanished",
    });
    if (!clientLiveItem) throw new Error("Expected live queued item");
    const app = buildQueueApp({ current: owner }, drainer);
    const liveClaimRes = await app.request(
      `/api/channels/${chClientLive.id}/queue/${clientLiveItem.id}/claim`,
      { method: "POST" },
    );
    expect(liveClaimRes.status).toBe(200);

    // Align DB claimed_at to fake clock's current time so advancing fake clock crosses staleSendingMs.
    await database
      .update(channelQueuedMessages)
      .set({ claimedAt: clock.now() })
      .where(eq(channelQueuedMessages.id, clientLiveItem.id));

    clock.advanceBy(121_000);
    await waitForCondition(() => dispatched.length === 3);
    expect(dispatched).toEqual([
      "Server died 5s after claim",
      "Client claimed 30s before restart",
      "Client claimed live then vanished",
    ]);
  });

  test("138 P2-1: groupStore.removeMember cancels queued and sending items of removed member in the same transaction", async () => {
    const owner = await createUser("P21-Owner");
    const member = await createUser("P21-Member");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    await addMember(channel.id, member.id);

    const queuedItem = await queueStore.enqueue(member, channel.id, {
      content: "Member queued",
    });
    const sendingItem = await queueStore.enqueue(member, channel.id, {
      content: "Member sending",
    });
    const ownerItem = await queueStore.enqueue(owner, channel.id, {
      content: "Owner stays",
    });
    if (!queuedItem || !sendingItem || !ownerItem) {
      throw new Error("Expected queued items");
    }
    await queueStore.claimItem(member, channel.id, sendingItem.id);

    const groupStore = createGroupStore(database, () => randomUUID());
    await groupStore.removeMember(channel.id, member.id);

    const rows = await database
      .select({
        id: channelQueuedMessages.id,
        state: channelQueuedMessages.state,
        claimedBy: channelQueuedMessages.claimedBy,
      })
      .from(channelQueuedMessages)
      .where(eq(channelQueuedMessages.channelId, channel.id));
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(queuedItem.id)?.state).toBe("cancelled");
    expect(byId.get(sendingItem.id)?.state).toBe("cancelled");
    expect(byId.get(sendingItem.id)?.claimedBy).toBeNull();
    expect(byId.get(ownerItem.id)?.state).toBe("queued");
  });

  test("138 P2-2: explicit agentId is validated against channel_agents (400 if foreign) and honored by server drainer", async () => {
    const owner = await createUser("P22-Owner");
    const botA = await createAgent(owner, "BotAlpha");
    const botB = await createAgent(owner, "BotBeta");
    const outsiderBot = await createAgent(owner, "BotOutsider");
    const channel = await createChannel(owner, [botA, botB]);
    const channelInfo = await channelStore.get(owner, channel.id);
    const targetBot = channelInfo?.agentIds[0] === botA ? botB : botA;

    const app = buildQueueApp({ current: owner });
    const badRes = await app.request(`/api/channels/${channel.id}/queue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "Use foreign bot",
        agentId: outsiderBot,
      }),
    });
    expect(badRes.status).toBe(400);

    const goodRes = await app.request(`/api/channels/${channel.id}/queue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "Run specifically on target bot",
        agentId: targetBot,
      }),
    });
    expect(goodRes.status).toBe(201);
    const created = (await goodRes.json()) as {
      id: string;
      agentId: string | null;
    };
    expect(created.agentId).toBe(targetBot);

    const ranAgents: string[] = [];
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async () => owner,
      channelOf: (actor, channelId) => channelStore.get(actor, channelId),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        ranAgents.push(input.agentId);
        return { text: "ok" };
      }) as TurnRunner,
      initiator: { kind: "user", userId: owner.id },
      isChannelBusy: () => false,
      clientClaimGraceMs: 0,
    });
    await drainer.drainChannelNow(channel.id);
    expect(ranAgents).toEqual([targetBot]);
  });
});
