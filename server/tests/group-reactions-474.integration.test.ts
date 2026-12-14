import { afterAll, afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { eq, inArray, like } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import {
  createGroupConversations,
  createGroupStore,
  GroupNotFoundError,
} from "../src/channels/group";
import { createReactions } from "../src/channels/reactions";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  intelligenceChannelMappings,
  users,
  workItems,
} from "../src/db/schema";
import { messageReactions } from "../src/db/schema/reactions";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * The emoji on a group's messages (#474), through the group service the routes call.
 *
 * A GROUP HAS NO HTTP HARNESS IN THIS SUITE, and its reactions had no test at all: the one-Bot routes
 * are held by `thread-reactions-474.test.ts`, the store by `message-reactions-474.test.ts`, and the
 * group's own rules — membership first, the message has to be in THIS group, the fixed list — were
 * only ever read. These are the rules that decide what a person can write into a conversation that
 * is not theirs.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const threadIdentity = createThreadIdentity("test-deployment");
const channelStore = createChannelStore(database, profileStore, threadIdentity);
const reactions = createReactions(database);
const prefix = `group-reactions-474-${randomUUID()}`;
const createdUsers: string[] = [];
const createdAgents: string[] = [];
const createdChannels: string[] = [];

afterEach(async () => {
  await database.delete(workItems).where(like(workItems.key, `${prefix}%`));
  for (const id of createdChannels.splice(0)) {
    await database
      .delete(messageReactions)
      .where(eq(messageReactions.channelId, id));
    await database
      .delete(intelligenceChannelMappings)
      .where(eq(intelligenceChannelMappings.channelId, id));
    await database.delete(channels).where(eq(channels.id, id));
  }
  if (createdAgents.length) {
    const ids = createdAgents.splice(0);
    await database
      .delete(agentProfiles)
      .where(inArray(agentProfiles.agentId, ids));
    await database.delete(agents).where(inArray(agents.id, ids));
  }
  for (const id of createdUsers.splice(0))
    await database.delete(users).where(eq(users.id, id));
});

afterAll(async () => {
  await database.$client.close();
});

async function person(name: string): Promise<AgentActor> {
  const id = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name });
  createdUsers.push(id);
  return { id, role: "user" };
}

async function bot(owner: AgentActor, name: string) {
  const profile = await profileStore.create(owner, {
    name,
    title: "Tester",
    roleDescription: "Answer briefly.",
    visibility: "private",
  });
  createdAgents.push(profile.id);
  return profile.id;
}

/** The group service as the deployment wires it, with the reactions wired in and Bots that just answer. */
function service() {
  return createGroupConversations({
    store: createGroupStore(database, () => threadIdentity.mint()),
    queue: createWorkQueue(database),
    owner: `${prefix}-replica`,
    roster: async (ownerUserId, channelId) => {
      const actor: AgentActor = { id: ownerUserId, role: "user" };
      const channel = await channelStore.get(actor, channelId);
      if (!channel || channel.agentIds.length < 2) return null;
      const bots = [];
      for (const agentId of channel.agentIds) {
        const profile = await profileStore.get(actor, agentId);
        if (profile) bots.push({ id: agentId, name: profile.name });
      }
      return bots;
    },
    runTurn: async () =>
      ({ replyText: "Certo." }) as Awaited<ReturnType<TurnRunner>>,
    caps: { maxDepth: 1, maxPerRun: 2 },
    mayAddress: async () => true,
    auditStore: { insert: async () => undefined },
    createChannel: async (ownerUserId, agentIds) => {
      const channel = await channelStore.create(
        { id: ownerUserId, role: "user" },
        agentIds,
      );
      createdChannels.push(channel.id);
      return channel;
    },
    progressEveryMs: 0,
    reactions,
    markUnreadFrom: async () => undefined,
  });
}

/** A group of two Bots with one message of the person's in it, and the id that message has. */
async function groupWithAMessage(owner: AgentActor, text: string) {
  const channel = await channelStore.create(owner, [
    await bot(owner, "Ada"),
    await bot(owner, "Grace"),
  ]);
  createdChannels.push(channel.id);
  const conversations = service();
  const messageId = `${prefix}-m-${randomUUID()}`;
  await conversations.send(owner.id, channel.id, { id: messageId, text });
  return { conversations, channelId: channel.id, messageId };
}

const stored = (channelId: string) =>
  database
    .select({ emoji: messageReactions.emoji })
    .from(messageReactions)
    .where(eq(messageReactions.channelId, channelId));

test("a member reacts in the group, the list draws the chip once, and taking it back removes it", async () => {
  const ana = await person("Ana");
  const { conversations, channelId, messageId } = await groupWithAMessage(
    ana,
    "Plan the launch",
  );

  const first = await conversations.react(
    ana.id,
    channelId,
    messageId,
    "🔥",
    "add",
  );
  expect(first.reactions).toEqual([
    { emoji: "🔥", count: 1, people: ["Ana"], mine: true },
  ]);
  // The same emoji again is the same one chip, not two.
  await conversations.react(ana.id, channelId, messageId, "🔥", "add");
  await conversations.react(ana.id, channelId, messageId, "👍", "add");

  const listed = await conversations.list(ana.id, channelId);
  const row = listed.messages.find((message) => message.id === messageId) as
    | { reactions?: { emoji: string; count: number }[] }
    | undefined;
  expect(
    row?.reactions?.map((chip) => `${chip.emoji}${chip.count}`).sort(),
  ).toEqual(["👍1", "🔥1"]);

  const removed = await conversations.react(
    ana.id,
    channelId,
    messageId,
    "🔥",
    "remove",
  );
  expect(removed.reactions.map((chip) => chip.emoji)).toEqual(["👍"]);
  expect((await stored(channelId)).map((one) => one.emoji)).toEqual(["👍"]);
});

test("nobody else can write into the group: not a stranger, not another group's message, not an emoji off the list", async () => {
  const ana = await person("Ana");
  const bruno = await person("Bruno");
  const { conversations, channelId, messageId } = await groupWithAMessage(
    ana,
    "Plan the launch",
  );
  const other = await groupWithAMessage(ana, "Another group");

  // Not a member: the group reads as not there, never as "there but not yours".
  await expect(
    conversations.react(bruno.id, channelId, messageId, "🔥", "add"),
  ).rejects.toBeInstanceOf(GroupNotFoundError);
  // An id nobody holds, and an id that belongs to a different group.
  await expect(
    conversations.react(ana.id, channelId, `${prefix}-nothing`, "🔥", "add"),
  ).rejects.toBeInstanceOf(GroupNotFoundError);
  await expect(
    conversations.react(ana.id, channelId, other.messageId, "🔥", "add"),
  ).rejects.toBeInstanceOf(GroupNotFoundError);
  // An emoji the picker does not offer, however it arrives.
  for (const emoji of ["🦄", "%zz", ""]) {
    await expect(
      conversations.react(ana.id, channelId, messageId, emoji, "add"),
    ).rejects.toBeInstanceOf(GroupNotFoundError);
  }
  // None of it wrote anything, in either group.
  expect(await stored(channelId)).toEqual([]);
  expect(await stored(other.channelId)).toEqual([]);
});
