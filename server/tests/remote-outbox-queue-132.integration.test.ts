import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import type { TurnRunner } from "../src/channels/delivery";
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
  createThreadIdentity("test-remote-outbox-132"),
);
const queueStore = createChannelQueueStore(database);

const testPrefix = `remote-132-${randomUUID()}`;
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

async function createUser(name = "Phone User"): Promise<AgentActor> {
  const id = `${testPrefix}-user-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${id}@example.test`,
    name,
  });
  createdUserIds.push(id);
  return { id, role: "user" };
}

async function createAgent(owner: AgentActor, name = "Wakeup Bot") {
  const profile = await profileStore.create(owner, {
    name,
    title: "Assistant",
    roleDescription: "Handle queued messages after computer wakes up.",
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

describe("132 Volta 2 Test 6: waking up while agent is busy drains 3 phone outbox messages in order, once each (real Postgres)", () => {
  test("3 phone-minted UUID messages land in server queue idempotently while busy, then execute FIFO once each after turn completes", async () => {
    const owner = await createUser("Ana");
    const agentId = await createAgent(owner, "Atlas");
    const channel = await createChannel(owner, [agentId]);

    let busy = true;
    const dispatched: Array<{
      id: string;
      content: string;
      agentId: string;
      skill?: string;
    }> = [];

    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async (threadId) =>
        threadId === channel.threadId ? channel.id : null,
      actorFor: async () => owner,
      channelOf: (actor, channelId) => channelStore.get(actor, channelId),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        dispatched.push({
          id: input.userMessage.id,
          content: String(input.userMessage.content),
          agentId: input.agentId,
          skill: input.skill,
        });
        return { text: "ok" };
      }) as TurnRunner,
      initiator: { kind: "user", userId: owner.id },
      isChannelBusy: () => busy,
      clientClaimGraceMs: 0,
    });

    const app = buildQueueApp({ current: owner }, drainer);

    // Three messages minted on the phone while the computer was asleep.
    const phoneOutbox = [
      {
        id: randomUUID(),
        content: "> Previous quote\n\nFirst message after wake-up",
        agentId,
      },
      {
        id: randomUUID(),
        content: "Second message with skill",
        commandIds: ["daily-brief"],
        connectionKeys: ["gmail"],
        agentId,
      },
      {
        id: randomUUID(),
        content: "Third message in order",
        agentId,
      },
    ];

    // Phone wakes up while the agent is busy and drains its outbox FIFO into the server queue.
    for (const item of phoneOutbox) {
      const res = await app.request(`/api/channels/${channel.id}/queue`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(item),
      });
      expect(res.status).toBe(201);
      const created = (await res.json()) as { id: string; content: string };
      expect(created.id).toBe(item.id);
    }

    // Simulate a dropped response retry on item #1 with the same phone-minted UUID:
    // server must return the existing row idempotently and NEVER duplicate it.
    const retryRes = await app.request(`/api/channels/${channel.id}/queue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(phoneOutbox[0]),
    });
    expect(retryRes.status).toBe(201);
    const retryBody = (await retryRes.json()) as { id: string };
    expect(retryBody.id).toBe(phoneOutbox[0]?.id);

    // While the agent is still busy, nothing runs yet and all 3 rows sit in Postgres.
    const queuedBefore = await queueStore.list(owner, channel.id);
    expect(queuedBefore?.items.map((item) => item.id)).toEqual(
      phoneOutbox.map((item) => item.id),
    );
    expect(dispatched).toHaveLength(0);

    // Busy turn finishes -> server queue drains all 3 in exact FIFO order, once each.
    busy = false;
    await drainer.onTurnFinished({
      actorId: owner.id,
      agentId,
      threadId: channel.threadId,
      outcome: "ok",
    });

    expect(dispatched).toHaveLength(3);
    expect(dispatched.map((entry) => entry.id)).toEqual(
      phoneOutbox.map((item) => item.id),
    );
    expect(dispatched[0]?.content).toContain("> Previous quote");
    expect(dispatched[0]?.content).toContain("First message after wake-up");
    expect(dispatched[1]?.skill).toBe("daily-brief");
    expect(dispatched[1]?.content).toContain("/daily-brief");
    expect(dispatched[1]?.content).toContain("Use the gmail app.");
    expect(dispatched[1]?.content).toContain("Second message with skill");
    expect(dispatched[2]?.content).toBe("Third message in order");

    const queuedAfter = await queueStore.list(owner, channel.id);
    expect(queuedAfter?.items).toHaveLength(0);

    const dbRows = await database
      .select()
      .from(channelQueuedMessages)
      .where(eq(channelQueuedMessages.channelId, channel.id));
    expect(dbRows).toHaveLength(3);
    expect(dbRows.every((row) => row.state === "sent")).toBe(true);
  });

  test("idempotent client UUID rejects cross-user or cross-channel collision with 409", async () => {
    const owner = await createUser("Owner");
    const other = await createUser("Other");
    const agentId = await createAgent(owner, "Bot");
    const otherAgentId = await createAgent(other, "Other Bot");
    const ch1 = await createChannel(owner, [agentId]);
    const ch2 = await createChannel(other, [otherAgentId]);
    const sharedUuid = randomUUID();

    const actorRef = { current: owner };
    const app = buildQueueApp(actorRef);

    const first = await app.request(`/api/channels/${ch1.id}/queue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: sharedUuid, content: "Owner item" }),
    });
    expect(first.status).toBe(201);

    actorRef.current = other;
    const collision = await app.request(`/api/channels/${ch2.id}/queue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: sharedUuid, content: "Colliding item" }),
    });
    expect(collision.status).toBe(409);
  });
});
