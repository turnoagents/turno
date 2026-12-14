import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { TurnRunner } from "../../toolkit/src/run-turn";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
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
  createThreadIdentity("sentinel-queue-133"),
);
const queueStore = createChannelQueueStore(database);

const testPrefix = `sentinel-133-${randomUUID()}`;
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

async function createUser(name = "Sentinel User"): Promise<AgentActor> {
  const id = `${testPrefix}-user-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${id}@example.test`,
    name,
  });
  createdUserIds.push(id);
  return { id, role: "user" };
}

async function createAgent(owner: AgentActor, name = "Sentinel Bot") {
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

async function addMemberWithThread(
  channelId: string,
  userId: string,
): Promise<string> {
  const threadId = `${channelId}-member-${randomUUID()}`;
  await database.insert(channelMemberships).values({ channelId, userId });
  await database.insert(intelligenceChannelMappings).values({
    channelId,
    userId,
    threadId,
  });
  createdThreadIds.push(threadId);
  return threadId;
}

async function removeMember(channelId: string, userId: string) {
  await database
    .delete(channelMemberships)
    .where(
      and(
        eq(channelMemberships.channelId, channelId),
        eq(channelMemberships.userId, userId),
      ),
    );
  await database
    .delete(intelligenceChannelMappings)
    .where(
      and(
        eq(intelligenceChannelMappings.channelId, channelId),
        eq(intelligenceChannelMappings.userId, userId),
      ),
    );
}

function buildQueueApp(actorRef: { current: AgentActor }) {
  const app = new Hono();
  app.onError((error, c) => {
    console.error(
      JSON.stringify({
        type: "sentinel-133-unhandled",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return c.json({ error: "Internal Server Error" }, 500);
  });
  app.route(
    "/api/channels",
    createChannelQueueRoutes(queueStore, async (c, next) => {
      c.set("actor", actorRef.current);
      await next();
    }),
  );
  return app;
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function passthroughDrainer(
  channel: { id: string; threadId: string },
  agentId: string,
  owner: AgentActor,
  runTurn: TurnRunner,
  extra: { isThreadLive?: () => boolean } = {},
) {
  return createChannelQueueDrainer({
    store: queueStore,
    channelIdForThread: async () => channel.id,
    actorFor: async () => owner,
    channelOf: async () => ({
      threadId: channel.threadId,
      agentIds: [agentId],
    }),
    recordActivity: async () => {},
    runTurn,
    initiator: { kind: "person" },
    isChannelBusy: () => false,
    isThreadLive: extra.isThreadLive ?? (() => false),
    clientClaimGraceMs: 0,
  });
}

describe("133 attack: permissao, drenagem, anexos, concorrencia e entrada", () => {
  test("nao-membro recebe 404 em todas as rotas do canal alheio", async () => {
    const owner = await createUser("Dono");
    const outsider = await createUser("Estranho");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    const item = await queueStore.enqueue(owner, channel.id, {
      content: "Mensagem do dono",
    });
    if (!item) throw new Error("Expected queued item");

    const app = buildQueueApp({ current: outsider });
    const base = `/api/channels/${channel.id}/queue`;

    expect((await app.request(base)).status).toBe(404);
    expect(
      (
        await app.request(base, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "intruso" }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request(`${base}/${item.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "sequestrada" }),
        })
      ).status,
    ).toBe(404);
    expect(
      (await app.request(`${base}/${item.id}`, { method: "DELETE" })).status,
    ).toBe(404);
    expect(
      (await app.request(`${base}/${item.id}/claim`, { method: "POST" }))
        .status,
    ).toBe(404);
    expect(
      (await app.request(`${base}/${item.id}/sent`, { method: "POST" })).status,
    ).toBe(404);
    expect(
      (await app.request(`${base}/${item.id}/release`, { method: "POST" }))
        .status,
    ).toBe(404);
    expect(
      (await app.request(`${base}/${item.id}/retry`, { method: "POST" }))
        .status,
    ).toBe(404);

    const [row] = await database
      .select()
      .from(channelQueuedMessages)
      .where(eq(channelQueuedMessages.id, item.id));
    expect(row?.content).toBe("Mensagem do dono");
    expect(row?.state).toBe("queued");
  });

  test("itemId de outro canal e de canal privado sao 404 nas seis rotas", async () => {
    const owner = await createUser("Dona");
    const agentId = await createAgent(owner);
    const channelA = await createChannel(owner, [agentId]);
    const channelB = await createChannel(owner, [agentId]);
    const itemA = await queueStore.enqueue(owner, channelA.id, {
      content: "Segredo do canal A",
    });
    if (!itemA) throw new Error("Expected queued item");

    const app = buildQueueApp({ current: owner });
    const base = `/api/channels/${channelB.id}/queue/${itemA.id}`;

    expect(
      (
        await app.request(base, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "movida para B" }),
        })
      ).status,
    ).toBe(404);
    expect((await app.request(base, { method: "DELETE" })).status).toBe(404);
    expect(
      (await app.request(`${base}/claim`, { method: "POST" })).status,
    ).toBe(404);
    expect((await app.request(`${base}/sent`, { method: "POST" })).status).toBe(
      404,
    );
    expect(
      (await app.request(`${base}/release`, { method: "POST" })).status,
    ).toBe(404);
    expect(
      (await app.request(`${base}/retry`, { method: "POST" })).status,
    ).toBe(404);

    const [row] = await database
      .select()
      .from(channelQueuedMessages)
      .where(eq(channelQueuedMessages.id, itemA.id));
    expect(row?.channelId).toBe(channelA.id);
    expect(row?.content).toBe("Segredo do canal A");
  });

  test("colega nao marca enviado nem libera item de outro em sending", async () => {
    const owner = await createUser("Titular");
    const teammate = await createUser("Colega");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    await addMemberWithThread(channel.id, teammate.id);
    const item = await queueStore.enqueue(owner, channel.id, {
      content: "Em voo",
    });
    if (!item) throw new Error("Expected queued item");
    const claimed = await queueStore.claimItem(owner, channel.id, item.id);
    expect(claimed.status).toBe("claimed");

    const app = buildQueueApp({ current: teammate });
    const base = `/api/channels/${channel.id}/queue/${item.id}`;
    expect(
      (await app.request(`${base}/claim`, { method: "POST" })).status,
    ).toBe(404);
    expect((await app.request(`${base}/sent`, { method: "POST" })).status).toBe(
      404,
    );
    expect(
      (await app.request(`${base}/release`, { method: "POST" })).status,
    ).toBe(404);
    expect(
      (await app.request(`${base}/retry`, { method: "POST" })).status,
    ).toBe(404);
    expect(
      (
        await app.request(base, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "adulterada" }),
        })
      ).status,
    ).toBe(404);
    expect((await app.request(base, { method: "DELETE" })).status).toBe(404);

    const [row] = await database
      .select()
      .from(channelQueuedMessages)
      .where(eq(channelQueuedMessages.id, item.id));
    expect(row?.state).toBe("sending");
    expect(row?.content).toBe("Em voo");

    const ownerApp = buildQueueApp({ current: owner });
    expect(
      (await ownerApp.request(`${base}/sent`, { method: "POST" })).status,
    ).toBe(200);
  });

  test("BUG P2: item de membro removido trava a fila do canal para todos", async () => {
    const owner = await createUser("Chefe");
    const removed = await createUser("Saiu");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    const removedThread = await addMemberWithThread(channel.id, removed.id);

    const removedItem = await queueStore.enqueue(removed, channel.id, {
      content: "Mensagem de quem saiu",
    });
    const ownerItem = await queueStore.enqueue(owner, channel.id, {
      content: "Mensagem de quem ficou",
    });
    if (!removedItem || !ownerItem) throw new Error("Expected queued items");

    // Mimics channelStore.removeMember: membership and mapping go, the queue row stays.
    await removeMember(channel.id, removed.id);

    const app = buildQueueApp({ current: removed });
    const base = `/api/channels/${channel.id}/queue`;
    expect((await app.request(base)).status).toBe(404);
    expect(
      (await app.request(`${base}/${removedItem.id}/claim`, { method: "POST" }))
        .status,
    ).toBe(404);
    expect(
      (await app.request(`${base}/${removedItem.id}`, { method: "DELETE" }))
        .status,
    ).toBe(404);

    // Nor can anyone else clear or claim the leftover item.
    const ownerApp = buildQueueApp({ current: owner });
    expect(
      (
        await ownerApp.request(`${base}/${removedItem.id}`, {
          method: "DELETE",
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await ownerApp.request(`${base}/${removedItem.id}/claim`, {
          method: "POST",
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await ownerApp.request(`${base}/${removedItem.id}/retry`, {
          method: "POST",
        })
      ).status,
    ).toBe(404);

    const dispatched: string[] = [];
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async (userId) =>
        userId === removed.id
          ? removed
          : ({ id: userId, role: "user" } as AgentActor),
      channelOf: (actor, channelId) => channelStore.get(actor, channelId),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        dispatched.push(String(input.userMessage.content));
        return { text: "ok" };
      }) as TurnRunner,
      initiator: { kind: "person" },
      isChannelBusy: () => false,
      clientClaimGraceMs: 0,
    });

    await drainer.drainChannelNow(channel.id);
    expect(removedThread).toBeTruthy();
    // What the queue SHOULD do: cancel the removed author's item and deliver the owner's.
    expect(dispatched).toEqual(["Mensagem de quem ficou"]);

    const after = await queueStore.list(owner, channel.id);
    expect(after?.items).toEqual([]);
    const [removedRow] = await database
      .select({ state: channelQueuedMessages.state })
      .from(channelQueuedMessages)
      .where(eq(channelQueuedMessages.id, removedItem.id));
    expect(removedRow?.state).toBe("cancelled");
  });

  test("dreno usa a identidade de quem enfileirou, nunca a de outro membro", async () => {
    const first = await createUser("Primeira");
    const author = await createUser("Autora");
    const agentId = await createAgent(first);
    const channel = await createChannel(first, [agentId]);
    await addMemberWithThread(channel.id, author.id);

    const authorItem = await queueStore.enqueue(author, channel.id, {
      content: "Resuma minha caixa",
      commandIds: ["briefing"],
      connectionKeys: ["gmail"],
    });
    if (!authorItem) throw new Error("Expected queued item");

    const seen: Array<{
      ownerUserId: string;
      agentId: string;
      content: string;
      skill?: string;
    }> = [];
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async (userId) => {
        if (userId === author.id) return author;
        throw new Error(`actorFor called with ${userId}`);
      },
      channelOf: async (actor, channelId) => {
        expect(actor.id).toBe(author.id);
        return channelStore.get(actor, channelId);
      },
      recordActivity: async () => {},
      runTurn: (async (input) => {
        seen.push({
          ownerUserId: input.ownerUserId,
          agentId: input.agentId,
          content: String(input.userMessage.content),
          skill: input.skill,
        });
        return { text: "ok" };
      }) as TurnRunner,
      initiator: { kind: "person" },
      isChannelBusy: () => false,
      clientClaimGraceMs: 0,
    });

    await drainer.drainChannelNow(channel.id);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.ownerUserId).toBe(author.id);
    expect(seen[0]?.ownerUserId).not.toBe(first.id);
    expect(seen[0]?.agentId).toBe(agentId);
    expect(seen[0]?.skill).toBe("briefing");
    expect(seen[0]?.content).toContain("Use the gmail app.");
  });

  test("BUG P2: @mencao de outro agente e ignorada; roda no primeiro agente do canal", async () => {
    const owner = await createUser("Dono");
    const firstAgent = await createAgent(owner, "Primeiro");
    const secondAgent = await createAgent(owner, "Segundo");
    const channel = await createChannel(owner, [firstAgent, secondAgent]);
    const sorted = await channelStore.get(owner, channel.id);
    const expectedFirst = sorted?.agentIds[0];
    const mentioned = expectedFirst === firstAgent ? secondAgent : firstAgent;
    const mentionedName = mentioned === firstAgent ? "Primeiro" : "Segundo";

    const item = await queueStore.enqueue(owner, channel.id, {
      content: `@${mentionedName} organize a agenda de amanha`,
    });
    if (!item) throw new Error("Expected queued item");

    const ran: string[] = [];
    const drainer = createChannelQueueDrainer({
      store: queueStore,
      channelIdForThread: async () => channel.id,
      actorFor: async () => owner,
      channelOf: (actor, channelId) => channelStore.get(actor, channelId),
      recordActivity: async () => {},
      runTurn: (async (input) => {
        ran.push(input.agentId);
        return { text: "ok" };
      }) as TurnRunner,
      initiator: { kind: "person" },
      isChannelBusy: () => false,
      clientClaimGraceMs: 0,
    });

    await drainer.drainChannelNow(channel.id);
    expect(ran).toHaveLength(1);
    expect(expectedFirst).toBeTruthy();
    expect(mentioned).toBeTruthy();
    // What the mention asks for: the named agent answers.
    expect(ran[0]).toBe(mentioned);
  });

  test("anexo de outro membro no mesmo canal passa; de outro canal e apagado sao 404", async () => {
    const owner = await createUser("Dono");
    const teammate = await createUser("Colega");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    const otherChannel = await createChannel(owner, [agentId]);
    await addMemberWithThread(channel.id, teammate.id);

    const [sameChannelAttachment] = await database
      .insert(attachments)
      .values({
        channelId: channel.id,
        uploadedBy: owner.id,
        name: "briefing.txt",
        mimeType: "text/plain",
        sizeBytes: 8,
        bytes: Buffer.from("briefing"),
      })
      .returning();
    const [foreignAttachment] = await database
      .insert(attachments)
      .values({
        channelId: otherChannel.id,
        uploadedBy: owner.id,
        name: "segredo.txt",
        mimeType: "text/plain",
        sizeBytes: 6,
        bytes: Buffer.from("secret"),
      })
      .returning();
    if (!sameChannelAttachment || !foreignAttachment) {
      throw new Error("Expected attachments");
    }

    const app = buildQueueApp({ current: teammate });
    const base = `/api/channels/${channel.id}/queue`;

    const accepted = await app.request(base, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "olha o anexo",
        attachmentIds: [sameChannelAttachment.id],
      }),
    });
    expect(accepted.status).toBe(201);
    const acceptedBody = (await accepted.json()) as {
      attachmentIds: string[];
      attachments: Array<{ name: string }>;
    };
    expect(acceptedBody.attachmentIds).toEqual([sameChannelAttachment.id]);
    expect(acceptedBody.attachments[0]?.name).toBe("briefing.txt");

    const foreign = await app.request(base, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "anexo de outro canal",
        attachmentIds: [foreignAttachment.id],
      }),
    });
    expect(foreign.status).toBe(404);

    const created = await app.request(base, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "texto puro" }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { id: string };

    const edited = await app.request(`${base}/${createdBody.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "texto adulterado",
        attachmentIds: [foreignAttachment.id],
      }),
    });
    expect(edited.status).toBe(404);
    const listed = (await (await app.request(base)).json()) as {
      items: Array<{ id: string; content: string; attachmentIds: string[] }>;
    };
    const kept = listed.items.find((i) => i.id === createdBody.id);
    expect(kept?.content).toBe("texto puro");
    expect(kept?.attachmentIds).toEqual([]);

    const [deleted] = await database
      .insert(attachments)
      .values({
        channelId: channel.id,
        uploadedBy: teammate.id,
        name: "vai-sumir.txt",
        mimeType: "text/plain",
        sizeBytes: 3,
        bytes: Buffer.from("bye"),
      })
      .returning();
    if (!deleted) throw new Error("Expected attachment");
    await database.delete(attachments).where(eq(attachments.id, deleted.id));
    const deletedRes = await app.request(base, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "anexo apagado",
        attachmentIds: [deleted.id],
      }),
    });
    expect(deletedRes.status).toBe(404);
  });

  test("entrada: vazio, enorme, UUID invalido e corpo nao JSON", async () => {
    const owner = await createUser("Dono");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    const app = buildQueueApp({ current: owner });
    const base = `/api/channels/${channel.id}/queue`;
    const json = (body: unknown) => ({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    expect((await app.request(base, json({ content: "" }))).status).toBe(400);
    expect((await app.request(base, json({ content: "   \n " }))).status).toBe(
      400,
    );
    expect((await app.request(base, json({ content: 42 }))).status).toBe(400);
    expect((await app.request(base, json([]))).status).toBe(400);
    expect((await app.request(base, json(null))).status).toBe(400);
    expect(
      (await app.request(base, json({ content: "x".repeat(32_000) }))).status,
    ).toBe(201);
    expect(
      (await app.request(base, json({ content: "x".repeat(32_001) }))).status,
    ).toBe(400);
    expect(
      (
        await app.request(base, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{not json",
        })
      ).status,
    ).toBe(400);

    const created = await app.request(base, json({ content: "ok" }));
    const { id } = (await created.json()) as { id: string };
    expect(
      (
        await app.request(`${base}/nao-e-uuid`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "x" }),
        })
      ).status,
    ).toBe(404);
    expect(
      (await app.request(`${base}/nao-e-uuid/sent`, { method: "POST" })).status,
    ).toBe(404);
    expect(
      (
        await app.request(
          base,
          json({ content: "anexo", attachmentIds: ["x"] }),
        )
      ).status,
    ).toBe(400);
  });

  test("BUG P3: PATCH com array no corpo responde 200 como se nada tivesse mudado", async () => {
    const owner = await createUser("Dono");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    const item = await queueStore.enqueue(owner, channel.id, {
      content: "intacta",
    });
    if (!item) throw new Error("Expected queued item");
    const app = buildQueueApp({ current: owner });
    const res = await app.request(
      `/api/channels/${channel.id}/queue/${item.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: "[1,2,3]",
      },
    );
    // An array is not an edit body; it should be refused, not accepted as a no-op.
    expect(res.status).toBe(400);
  });

  test("BUG P3: NUL no conteudo e recusado com 400", async () => {
    const owner = await createUser("Dono");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    const app = buildQueueApp({ current: owner });
    const res = await app.request(`/api/channels/${channel.id}/queue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "antes\u0000depois" }),
    });
    expect(res.status).toBe(400);
  });

  test("BUG P2: listas de conexoes, comandos e deviceId respeitam o teto", async () => {
    const owner = await createUser("Dono");
    const teammate = await createUser("Colega");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    await addMemberWithThread(channel.id, teammate.id);

    const keys = Array.from({ length: 60_000 }, (_, i) => `app-${i}`);
    const commands = Array.from({ length: 30_000 }, (_, i) => `cmd-${i}`);
    const app = buildQueueApp({ current: owner });
    const res = await app.request(`/api/channels/${channel.id}/queue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "consulta enorme",
        connectionKeys: keys,
        commandIds: commands,
      }),
    });
    expect(res.status).toBe(400);

    const longKeyRes = await app.request(`/api/channels/${channel.id}/queue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "chave gigante",
        connectionKeys: ["k".repeat(101)],
      }),
    });
    expect(longKeyRes.status).toBe(400);

    const second = await queueStore.enqueue(owner, channel.id, {
      content: "claim grande",
    });
    if (!second) throw new Error("Expected queued item");
    const bigDevice = "d".repeat(1_000_000);
    const claimRes = await buildQueueApp({ current: owner }).request(
      `/api/channels/${channel.id}/queue/${second.id}/claim`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceId: bigDevice }),
      },
    );
    expect(claimRes.status).toBe(400);
  });

  test("BUG P3: release com erro gigante trunca para caber no pg_notify e responde 200", async () => {
    const owner = await createUser("Dono");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    const item = await queueStore.enqueue(owner, channel.id, {
      content: "libere",
    });
    if (!item) throw new Error("Expected queued item");
    const claim = await queueStore.claimItem(owner, channel.id, item.id);
    expect(claim.status).toBe("claimed");

    const app = buildQueueApp({ current: owner });
    const res = await app.request(
      `/api/channels/${channel.id}/queue/${item.id}/release`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: "e".repeat(100_000) }),
      },
    );
    expect(res.status).toBe(200);
    const [row] = await database
      .select({
        state: channelQueuedMessages.state,
        lastError: channelQueuedMessages.lastError,
      })
      .from(channelQueuedMessages)
      .where(eq(channelQueuedMessages.id, item.id));
    expect(row?.state).toBe("queued");
    expect(row?.lastError?.length).toBe(2000);
  });

  test("BUG P3: muitos attachmentIds sao recusados com 400 antes do Postgres", async () => {
    const owner = await createUser("Dono");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    const app = buildQueueApp({ current: owner });
    const ids = Array.from({ length: 70_000 }, () => randomUUID());
    const body = JSON.stringify({
      content: "muitos anexos",
      attachmentIds: ids,
    });
    const res = await app.request(`/api/channels/${channel.id}/queue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(res.status).toBe(400);
  });

  test("concorrencia: dois drenos do servidor nao pegam dois itens ao mesmo tempo", async () => {
    const owner = await createUser("Dono");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    const first = await queueStore.enqueue(owner, channel.id, {
      content: "primeira",
    });
    const second = await queueStore.enqueue(owner, channel.id, {
      content: "segunda",
    });
    if (!first || !second) throw new Error("Expected queued items");

    const [a, b] = await Promise.all([
      queueStore.claimNextForServer(channel.id, "server-a"),
      queueStore.claimNextForServer(channel.id, "server-b"),
    ]);
    const claimed = [a, b].filter((item) => item !== null);
    const inFlight = await database
      .select({ id: channelQueuedMessages.id })
      .from(channelQueuedMessages)
      .where(
        and(
          eq(channelQueuedMessages.channelId, channel.id),
          eq(channelQueuedMessages.state, "sending"),
        ),
      );
    // Exactly one server claim may win: two in-flight items in one channel is two turns.
    expect(inFlight.length).toBe(1);
    expect(claimed).toHaveLength(1);
  });

  test("BUG P3: release sem erro durante o envio do servidor reenvia a mesma mensagem", async () => {
    const owner = await createUser("Dono");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    const item = await queueStore.enqueue(owner, channel.id, {
      content: "envie uma vez",
    });
    if (!item) throw new Error("Expected queued item");

    const started = deferred();
    const release = deferred();
    let runs = 0;
    const drainer = passthroughDrainer(channel, agentId, owner, (async () => {
      runs += 1;
      started.resolve();
      if (runs === 1) await release.promise;
      return { text: "ok" };
    }) as TurnRunner);

    const drain = drainer.drainChannelNow(channel.id);
    await started.promise;
    const [inFlight] = await database
      .select({ state: channelQueuedMessages.state })
      .from(channelQueuedMessages)
      .where(eq(channelQueuedMessages.id, item.id));
    expect(inFlight?.state).toBe("sending");

    const released = await queueStore.releaseItem(channel.id, item.id);
    expect(released).toBe(true);
    release.resolve();
    await drain;

    // A release that the server never asked for must not produce a second run.
    expect(runs).toBe(1);
    const [row] = await database
      .select({ state: channelQueuedMessages.state })
      .from(channelQueuedMessages)
      .where(eq(channelQueuedMessages.id, item.id));
    expect(row?.state).toBe("sent");
  });

  test("concorrencia: sent, release e retry repetidos nao duplicam nem perdem", async () => {
    const owner = await createUser("Dono");
    const agentId = await createAgent(owner);
    const channel = await createChannel(owner, [agentId]);
    const item = await queueStore.enqueue(owner, channel.id, {
      content: "uma vez",
    });
    if (!item) throw new Error("Expected queued item");
    const app = buildQueueApp({ current: owner });
    const base = `/api/channels/${channel.id}/queue/${item.id}`;

    const claim = await app.request(`${base}/claim`, { method: "POST" });
    expect(claim.status).toBe(200);

    // Retry with the item sending must not reset it or duplicate the turn.
    const retryWhileSending = await app.request(`${base}/retry`, {
      method: "POST",
    });
    expect(retryWhileSending.status).toBe(404);

    const [sent1, sent2] = await Promise.all([
      app.request(`${base}/sent`, { method: "POST" }),
      app.request(`${base}/sent`, { method: "POST" }),
    ]);
    expect([sent1.status, sent2.status].sort()).toEqual([200, 404]);

    const [release1, release2] = await Promise.all([
      app.request(`${base}/release`, { method: "POST" }),
      app.request(`${base}/release`, { method: "POST" }),
    ]);
    expect([release1.status, release2.status].sort()).toEqual([404, 404]);

    const retry = await app.request(`${base}/retry`, { method: "POST" });
    expect(retry.status).toBe(404);
  });
});
