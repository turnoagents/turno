import { afterAll, afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import type { AppVariables, AuthenticatedActor } from "../src/auth/guards";
import {
  createChannelRoutes,
  createChannelStore,
} from "../src/channels/routes";
import { createReactions } from "../src/channels/reactions";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channelMemberships,
  channels,
  groupMessages,
  users,
} from "../src/db/schema";
import { messageReactions } from "../src/db/schema/reactions";
import { withQuote } from "@openbot/shared/quote";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * The quote in the roster, and a group's reactions when it is deleted (#474 review).
 *
 * TWO THINGS THE FIRST VERSION GOT WRONG, both at this layer:
 *
 * 1. THE PREVIEW AND THE TITLE PRINTED THE TAG. The quote travels inside the message for the Bot, and
 *    the bubble cut it out; `previewOf` (the roster's one line) and `openingOf` (the name a
 *    conversation carries until it is summarized) did not, so a person's list said a conversation
 *    began with `[In reply to: "…"]` in English.
 * 2. ONLY A ONE-BOT CONVERSATION CLEANED UP ITS REACTIONS. A deleted group kept every emoji on
 *    messages nobody could reach again.
 */

const databaseUrl = testDatabaseUrl();
const database = createDatabase(databaseUrl, TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const store = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-quote-474"),
);
const reactions = createReactions(database);
const prefix = `channel-quote-474-${randomUUID()}`;

/**
 * The person the request is made as. Each test sets it, exactly as the deployment resolves its own
 * actor per request; the routes read it through the middleware below.
 */
const actor: AuthenticatedActor = {
  id: "",
  email: "ana@openbot.test",
  role: "user",
};
const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  // BY VALUE, not the shared object: a test that sets `actor.id` after mounting is the deployment's
  // own shape, where every request carries its own person.
  context.set("actor", { ...actor, id: actor.id });
  await next();
};

const app = new Hono<{ Variables: AppVariables }>();
app.route(
  "/",
  createChannelRoutes(
    store,
    requireUser,
    undefined,
    undefined,
    undefined,
    reactions,
  ),
);

const createdUsers: string[] = [];
const createdAgents: string[] = [];
const createdChannels: string[] = [];

afterEach(async () => {
  for (const id of createdChannels.splice(0)) {
    await database
      .delete(messageReactions)
      .where(eq(messageReactions.channelId, id));
    await database.delete(groupMessages).where(eq(groupMessages.channelId, id));
    await database
      .delete(channelMemberships)
      .where(eq(channelMemberships.channelId, id));
    await database.delete(channels).where(eq(channels.id, id));
  }
  for (const id of createdAgents.splice(0)) {
    await database.delete(agentProfiles).where(eq(agentProfiles.agentId, id));
    await database.delete(agents).where(eq(agents.id, id));
  }
  for (const id of createdUsers.splice(0))
    await database.delete(users).where(eq(users.id, id));
});

afterAll(async () => {
  await database.$client.close();
});

async function person(): Promise<AgentActor> {
  const id = `${prefix}-user-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${id}@openbot.test`,
    name: "Ana",
  });
  createdUsers.push(id);
  return { id, role: "user" };
}

async function agentOf(owner: AgentActor): Promise<string> {
  const profile = await profileStore.create(owner, {
    name: "Lia",
    title: "Analista",
    roleDescription: "Responda em português.",
    visibility: "private",
  });
  createdAgents.push(profile.id);
  return profile.id;
}

async function channelOf(owner: AgentActor, agentIds: string[]) {
  const channel = await store.create(owner, agentIds);
  createdChannels.push(channel.id);
  return channel;
}

/** What the roster draws for this conversation: one line, and the name it carries. */
async function rosterLine(owner: AgentActor, channelId: string) {
  const page = await store.list(owner);
  const row = page.channels.find((channel) => channel.id === channelId);
  return { lastMessage: row?.lastMessage ?? null, name: row?.name ?? null };
}

const quoted = withQuote("E o de abril?", "Queres que eu envie o resumo?");

test("the roster's one line is the person's words, not the tag written for the model", async () => {
  const owner = await person();
  actor.id = owner.id;
  const agentId = await agentOf(owner);
  const channel = await channelOf(owner, [agentId]);

  await store.recordActivity(owner, channel.id, {
    agentId: null,
    at: new Date(),
    text: quoted,
  });

  const row = await rosterLine(owner, channel.id);
  expect(row.lastMessage).toBe("E o de abril?");
  expect(row.lastMessage).not.toContain("In reply to");
  expect(row.lastMessage).not.toContain("modelo");
  /*
   * AND THE NAME IS NOT WRITTEN HERE: `openingOf` is the sweep's first title, not the roster's, and
   * the roster row carries no name until the summary lands. The assertion is the one that matters —
   * nothing on this read repeats the tag.
   */
  expect(JSON.stringify(row)).not.toContain("In reply to");
});

test("deleting a group takes its reactions with it", async () => {
  const owner = await person();
  actor.id = owner.id;
  const first = await agentOf(owner);
  const second = await agentOf(owner);
  const channel = await channelOf(owner, [first, second]);

  const messageId = `${prefix}-message-${randomUUID()}`;
  await database.insert(groupMessages).values({
    id: messageId,
    channelId: channel.id,
    ownerUserId: owner.id,
    agentId: first,
    text: "Bom dia",
  });
  await reactions.add({
    conversation: { kind: "channel", channelId: channel.id },
    messageId,
    userId: owner.id,
    emoji: "👍",
  });
  const before = await database
    .select({ emoji: messageReactions.emoji })
    .from(messageReactions)
    .where(eq(messageReactions.channelId, channel.id));
  expect(before).toHaveLength(1);

  const answer = await app.request(`http://openbot.test/${channel.id}`, {
    method: "DELETE",
  });

  expect(answer.status).toBe(204);

  const after = await database
    .select({ emoji: messageReactions.emoji })
    .from(messageReactions)
    .where(eq(messageReactions.channelId, channel.id));
  expect(after).toEqual([]);
});

test("a repeated delete cleans nothing twice and still answers 204", async () => {
  const owner = await person();
  actor.id = owner.id;
  const agentId = await agentOf(owner);
  const channel = await channelOf(owner, [agentId]);
  const first = await app.request(`http://openbot.test/${channel.id}`, {
    method: "DELETE",
  });
  const again = await app.request(`http://openbot.test/${channel.id}`, {
    method: "DELETE",
  });
  expect(first.status).toBe(204);
  expect(again.status).toBe(204);
});
