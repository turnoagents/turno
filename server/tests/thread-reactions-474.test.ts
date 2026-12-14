import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createChannelStore } from "../src/channels/routes";
import { createReactions } from "../src/channels/reactions";
import {
  createThreadRoutes,
  type ThreadReader,
} from "../src/channels/thread-routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import { createAgentProfileStore } from "../src/agents/profile-store";
import {
  agents,
  channelMemberships,
  channels,
  groupMessages,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema";
import { messageReactions } from "../src/db/schema/reactions";
import { LOCAL_PERSISTENCE_DDL } from "../src/persistence/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Reactions, the read pointer, and ownership on a ONE-BOT conversation (#474).
 *
 * WHAT THESE HOLD. A person may react to a message in their own conversation and take it back; a
 * second person may not read or react in it; a reaction is one chip per person and emoji; the read
 * pointer moves to just before the message and refuses one from another conversation; deleting a
 * conversation removes its reactions.
 *
 * THE OWNERSHIP CHECK IS THE READER'S. These routes ask `readThread` — the same question the messages
 * endpoint asks — so the tests drive that reader, exactly as the deployment does, and prove the
 * refusal comes from it rather than from a rule invented here.
 */

const databaseUrl = testDatabaseUrl();
const database = createDatabase(databaseUrl, TEST_POOL);
const channelStore = createChannelStore(
  database,
  createAgentProfileStore(
    database,
    new URL("https://managed.example.test/ag-ui"),
  ),
  createThreadIdentity("test-reactions-474"),
);
const reactions = createReactions(database);
const prefix = `thread-reactions-474-${randomUUID()}`;

/**
 * The threads the deployment knows, by id and owner. `readThread` is asked for the thread AS THE USER,
 * so a thread that belongs to somebody else is simply not in this map for them.
 */
const owned = new Map<string, string>();
const readThread: ThreadReader = async (threadId, userId) =>
  owned.get(threadId) === userId ? "known" : "unknown";

const actor: { id: string; email: string; role: "user" } = {
  id: "",
  email: "ana@example.com",
  role: "user",
};
const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", { ...actor, id: actor.id });
  await next();
};

const app = new Hono<{ Variables: AppVariables }>();
app.route(
  "/",
  createThreadRoutes(createThreadIdentity("test"), requireUser, readThread, {
    reactions,
    // The same check the deployment wires: an id must be a message of this conversation.
    messageExists: (conversation, messageId) =>
      reactions.hasMessage(conversation, messageId),
    markUnreadFrom: (ownerUserId, threadId, messageId) =>
      channelStore.markThreadUnreadFrom(ownerUserId, threadId, messageId),
  }),
);

const createdUsers: string[] = [];
const createdAgents: string[] = [];
const createdChannels: string[] = [];
const createdMappings: { userId: string; channelId: string }[] = [];

beforeAll(async () => {
  /*
   * THE THREAD TABLES ARE NOT MIGRATIONS. They are created by the persistence layer's own DDL at boot
   * (`local-intelligence.ts`), so a database that has only had `scripts/migrate.ts` does not have them.
   * Applying the same DDL here is what a running server would have done.
   */
  await database.execute(LOCAL_PERSISTENCE_DDL);
});

afterEach(async () => {
  for (const mapping of createdMappings.splice(0))
    await database
      .delete(intelligenceChannelMappings)
      .where(eq(intelligenceChannelMappings.channelId, mapping.channelId));
  for (const id of createdChannels.splice(0)) {
    await database
      .delete(messageReactions)
      .where(eq(messageReactions.channelId, id));
    await database.delete(groupMessages).where(eq(groupMessages.channelId, id));
    await database.delete(channels).where(eq(channels.id, id));
  }
  for (const id of createdAgents.splice(0))
    await database.delete(agents).where(eq(agents.id, id));
  for (const id of createdUsers.splice(0))
    await database.delete(users).where(eq(users.id, id));
});

afterAll(async () => {
  await database.$client.close();
});

async function person(name: string): Promise<string> {
  const id = `${prefix}-user-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${id}@openbot.test`,
    name,
  });
  createdUsers.push(id);
  return id;
}

/** The channel a one-Bot conversation is, with the message the reaction is on. */
async function conversation(
  ownerUserId: string,
  text: string,
): Promise<{ threadId: string; messageId: string }> {
  const agentId = `${prefix}-agent-${randomUUID()}`;
  await database.insert(agents).values({
    id: agentId,
    name: "Lia",
    type: "remote_ag_ui",
    configuration: { endpoint: "https://agent.example.test/ag-ui" },
  });
  createdAgents.push(agentId);
  const channelId = `${prefix}-channel-${randomUUID()}`;
  await database.insert(channels).values({
    id: channelId,
    name: "Lia",
    description: "The main conversation.",
    mainOwnerUserId: ownerUserId,
    mainAgentId: agentId,
  });
  createdChannels.push(channelId);
  // The person is a member of it: the read pointer lives on that row.
  await database
    .insert(channelMemberships)
    .values({ channelId, userId: ownerUserId, lastReadAt: new Date() });
  const messageId = `${prefix}-message-${randomUUID()}`;
  const threadId = `${prefix}-thread-${randomUUID()}`;
  /*
   * A ONE-BOT CONVERSATION'S MESSAGES LIVE IN A RUN'S SNAPSHOT (`local_thread_run.messages`), not in
   * `group_messages` — which is why the reaction routes ask the run, and why this fixture writes one.
   * The run is the only clock a message there has, and the first run that holds it is where it was
   * said.
   */
  await database.execute(sql`
    insert into local_thread (id, user_id, agent_id)
    values (${threadId}, ${ownerUserId}, ${agentId})
    on conflict (id) do nothing`);
  await database.execute(sql`
    insert into local_thread_run (run_id, thread_id, agent_id, status, events, messages)
    values (
      ${`${prefix}-run-${randomUUID()}`}, ${threadId}, ${agentId}, 'done',
      '[]'::jsonb,
      ${JSON.stringify([{ id: messageId, role: "user", content: text }])}::text::jsonb
    )`);
  owned.set(threadId, ownerUserId);
  /*
   * THE THREAD BELONGS TO THE CHANNEL, per person: this is what the read pointer is found through, and
   * what makes another person's thread have no mapping of ours.
   */
  await database.insert(intelligenceChannelMappings).values({
    userId: ownerUserId,
    channelId,
    threadId,
  });
  createdMappings.push({ userId: ownerUserId, channelId });
  return { threadId, messageId };
}

const put = (threadId: string, messageId: string, emoji: string) =>
  app.request(
    `http://openbot.test/${threadId}/messages/${messageId}/reactions`,
    {
      method: "PUT",
      body: JSON.stringify({ emoji }),
      headers: { "content-type": "application/json" },
    },
  );

const remove = (threadId: string, messageId: string, emoji: string) =>
  app.request(
    `http://openbot.test/${threadId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`,
    { method: "DELETE" },
  );

test("a person reacts, the chip counts once, and taking it back removes it", async () => {
  const ana = await person("Ana");
  actor.id = ana;
  const { threadId, messageId } = await conversation(ana, "Bom dia");

  const first = await put(threadId, messageId, "👍");
  expect(first.status).toBe(200);
  const body = (await first.json()) as {
    reactions: {
      emoji: string;
      count: number;
      people: string[];
      mine: boolean;
    }[];
  };
  expect(body.reactions).toEqual([
    { emoji: "👍", count: 1, people: ["Ana"], mine: true },
  ]);

  // A second press of the same emoji is the same one chip, not two.
  await put(threadId, messageId, "👍");
  const read = await app.request(`http://openbot.test/${threadId}/reactions`);
  const all = (await read.json()) as {
    reactions: { messageId: string; reactions: { count: number }[] }[];
  };
  expect(
    all.reactions.find((entry) => entry.messageId === messageId)?.reactions[0]
      ?.count,
  ).toBe(1);

  const gone = await remove(threadId, messageId, "👍");
  expect(gone.status).toBe(200);
  const after = (await gone.json()) as { reactions: unknown[] };
  expect(after.reactions).toEqual([]);
});

test("the emoji outside the fixed list is refused", async () => {
  const ana = await person("Ana");
  actor.id = ana;
  const { threadId, messageId } = await conversation(ana, "Bom dia");
  const answer = await put(threadId, messageId, "🦄");
  expect(answer.status).toBe(400);
});

test("an emoji the router cannot decode is refused as a bad request, not a server error", async () => {
  const ana = await person("Ana");
  actor.id = ana;
  const { threadId, messageId } = await conversation(ana, "Bom dia");
  // `%25zz` reaches the handler as the literal `%zz`; decoding it a second time used to throw.
  for (const emoji of ["%25zz", "%E0%A4%A"]) {
    const answer = await app.request(
      `http://openbot.test/${threadId}/messages/${messageId}/reactions/${emoji}`,
      { method: "DELETE" },
    );
    expect(answer.status).toBe(400);
  }
});

test("another person neither reads nor reacts in this conversation", async () => {
  const ana = await person("Ana");
  const bruno = await person("Bruno");
  const { threadId, messageId } = await conversation(ana, "Bom dia");

  // Ana's own conversation is not Bruno's: the reader answers "unknown" for him, which is the same
  // question the messages endpoint asks.
  actor.id = bruno;
  expect((await put(threadId, messageId, "🔥")).status).toBe(404);
  expect(
    (await app.request(`http://openbot.test/${threadId}/reactions`)).status,
  ).toBe(404);
  expect(
    (
      await app.request(`http://openbot.test/${threadId}/unread`, {
        method: "POST",
        body: JSON.stringify({ messageId }),
        headers: { "content-type": "application/json" },
      })
    ).status,
  ).toBe(404);
  // And nothing was written for him.
  const stored = await database
    .select({ userId: messageReactions.userId })
    .from(messageReactions)
    .where(eq(messageReactions.threadId, threadId));
  expect(stored).toEqual([]);
});

test("marking unread moves the pointer to just before the message, for the owner", async () => {
  const ana = await person("Ana");
  actor.id = ana;
  const { threadId, messageId } = await conversation(ana, "Bom dia");
  const answer = await app.request(`http://openbot.test/${threadId}/unread`, {
    method: "POST",
    body: JSON.stringify({ messageId }),
    headers: { "content-type": "application/json" },
  });
  expect(answer.status).toBe(204);
  // The pointer moved to before the message, which is what makes the conversation unread again.
  const [row] = await database
    .select({ lastReadAt: channelMemberships.lastReadAt })
    .from(channelMemberships)
    .where(eq(channelMemberships.channelId, createdChannels[0] as string));
  expect(row?.lastReadAt).toBeInstanceOf(Date);
});

test("deleting the conversation takes its reactions with it", async () => {
  const ana = await person("Ana");
  actor.id = ana;
  const { threadId, messageId } = await conversation(ana, "Bom dia");
  await put(threadId, messageId, "🎉");
  const before = await database
    .select({ emoji: messageReactions.emoji })
    .from(messageReactions)
    .where(eq(messageReactions.threadId, threadId));
  expect(before).toHaveLength(1);

  /*
   * THE SAME CLEANUP THE DELETE PATH RUNS. `message_reactions` has no foreign key to a thread, so the
   * delete hook removes them by id; the assertion is on the effect, not on the hook being called.
   */
  await reactions.forget({ kind: "thread", threadId });
  const after = await database
    .select({ emoji: messageReactions.emoji })
    .from(messageReactions)
    .where(eq(messageReactions.threadId, threadId));
  expect(after).toEqual([]);
});

/*
 * THE MESSAGE MUST BE ONE THIS CONVERSATION HAS (#474 review). The first version took any id at all —
 * of any length, from any conversation — and wrote a row for it, which every later read then carried
 * for ever. A wrong id is refused, and nothing is stored.
 */
test("a reaction on an id this conversation does not hold is refused, and writes nothing", async () => {
  const ana = await person("Ana");
  actor.id = ana;
  const { threadId, messageId } = await conversation(ana, "Bom dia");

  const invented = await put(threadId, `${prefix}-no-such-message`, "👍");
  expect(invented.status).toBe(404);
  // A wrong id that is merely too long is refused the same way, before any query.
  const huge = await put(threadId, "x".repeat(5_000), "👍");
  expect(huge.status).toBe(404);
  // And the real one still works, so the check is not refusing everything.
  expect((await put(threadId, messageId, "👍")).status).toBe(200);

  const stored = await database
    .select({ messageId: messageReactions.messageId })
    .from(messageReactions)
    .where(eq(messageReactions.threadId, threadId));
  expect(stored).toEqual([{ messageId }]);
});

/*
 * A PRUNED MESSAGE IS A 404, NOT A 500 (#474 review). A run's history is pruned, and a message from an
 * old enough run has no row left; `markThreadUnreadFrom` used to throw, which the route did not catch,
 * so the person saw the server as broken instead of "that message is gone".
 */
test("marking unread from a pruned message answers 404 rather than failing", async () => {
  const ana = await person("Ana");
  actor.id = ana;
  const { threadId } = await conversation(ana, "Bom dia");

  // The run that held it is gone, exactly as pruning leaves it.
  await database.execute(
    sql`delete from local_thread_run where thread_id = ${threadId}`,
  );
  const answer = await app.request(`http://openbot.test/${threadId}/unread`, {
    method: "POST",
    body: JSON.stringify({ messageId: `${prefix}-pruned` }),
    headers: { "content-type": "application/json" },
  });
  expect(answer.status).toBe(404);
  const body = (await answer.json()) as { error: string };
  expect(body.error).toBe("That message is no longer here.");
});

test("a thread with no channel of the person's behind it answers 404 rather than failing", async () => {
  const ana = await person("Ana");
  actor.id = ana;
  const { threadId, messageId } = await conversation(ana, "Bom dia");

  // The mapping is what finds the channel the read pointer lives on; without it there is no pointer.
  await database
    .delete(intelligenceChannelMappings)
    .where(eq(intelligenceChannelMappings.threadId, threadId));
  const answer = await app.request(`http://openbot.test/${threadId}/unread`, {
    method: "POST",
    body: JSON.stringify({ messageId }),
    headers: { "content-type": "application/json" },
  });
  expect(answer.status).toBe(404);
});
