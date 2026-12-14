import { afterAll, afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { closeQuestionsInConversation } from "../src/approvals/questions";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  routines,
  users,
} from "../src/db/schema";
import { workItems } from "../src/db/schema/work";
import { createRoutineStore } from "../src/routines/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #8392: a question parked in a conversation ends when that conversation is deleted or archived.
 *
 * The real paths, not only the helper: the channel store's `onDeleted` hook is the same one the
 * server installs, and the routine store's `remove` is the archive path a dedicated conversation
 * takes. Both leave the question row finished in `work_items`, so the inbox stops offering it.
 *
 * Ported from milind-soni/OpenMausBot #8392 (Apache-2.0).
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const deletingStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("close-questions-test"),
  {
    onDeleted: (transaction, input) =>
      closeQuestionsInConversation(
        transaction,
        input,
        "The thread it waited in was archived or closed",
      ),
  },
);
const routineStore = createRoutineStore(database);
const prefix = `close-questions-${randomUUID()}`;
const createdUserIds: string[] = [];
const createdAgentIds: string[] = [];
const createdChannelIds: string[] = [];
const createdQuestions: string[] = [];

afterEach(async () => {
  for (const key of createdQuestions.splice(0)) {
    await database.delete(workItems).where(eq(workItems.key, key));
  }
  for (const userId of createdUserIds) {
    await database.delete(routines).where(eq(routines.ownerUserId, userId));
  }
  for (const channelId of createdChannelIds.splice(0)) {
    await database
      .delete(intelligenceChannelMappings)
      .where(eq(intelligenceChannelMappings.channelId, channelId));
    await database
      .delete(channelMemberships)
      .where(eq(channelMemberships.channelId, channelId));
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

async function createUser(): Promise<AgentActor> {
  const id = `${prefix}-user-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${id}@example.test`,
    name: "Question Cleanup Test User",
  });
  createdUserIds.push(id);
  return { id, role: "user" };
}

async function createAgent(owner: AgentActor) {
  const profile = await profileStore.create(owner, {
    name: "Question Cleanup Bot",
    title: "Ops",
    roleDescription: "Hand work on.",
    visibility: "private",
  });
  createdAgentIds.push(profile.id);
  return profile.id;
}

async function createChannel(owner: AgentActor, agentId: string) {
  const channel = await deletingStore.create(owner, [agentId]);
  createdChannelIds.push(channel.id);
  return channel;
}

async function parkQuestion(
  owner: AgentActor,
  agentId: string,
  channelId: string,
  threadId: string,
) {
  const key = `${prefix}-question-${randomUUID()}`;
  createdQuestions.push(key);
  await database.insert(workItems).values({
    kind: "person.question",
    key,
    payload: {
      actorId: owner.id,
      botId: agentId,
      threadId,
      runId: `${prefix}-run-${randomUUID()}`,
      question: "Which invoice should I pay first?",
      mode: "completed_question",
      channelId,
    },
  });
  return key;
}

async function questionState(key: string) {
  const [row] = await database
    .select({
      finishedAt: workItems.finishedAt,
      lastError: workItems.lastError,
    })
    .from(workItems)
    .where(eq(workItems.key, key));
  return row;
}

async function setUp() {
  const owner = await createUser();
  const agentId = await createAgent(owner);
  const channel = await createChannel(owner, agentId);
  const [mapping] = await database
    .select({ threadId: intelligenceChannelMappings.threadId })
    .from(intelligenceChannelMappings)
    .where(eq(intelligenceChannelMappings.channelId, channel.id));
  if (!mapping) throw new Error("the channel has no thread mapping");
  return { owner, agentId, channel, threadId: mapping.threadId };
}

test("deleting the conversation finishes the question parked in it", async () => {
  const { owner, agentId, channel, threadId } = await setUp();
  const key = await parkQuestion(owner, agentId, channel.id, threadId);

  expect(await deletingStore.softDelete(owner, channel.id)).toBe(true);

  const question = await questionState(key);
  expect(question?.finishedAt).toBeInstanceOf(Date);
  expect(question?.lastError).toBe(
    "The thread it waited in was archived or closed",
  );
});

test("archiving a routine's dedicated conversation finishes the question too", async () => {
  const { owner, agentId, channel, threadId } = await setUp();
  const key = await parkQuestion(owner, agentId, channel.id, threadId);
  const routine = await routineStore.create({
    ownerUserId: owner.id,
    agentId,
    channelId: channel.id,
    dedicatedChannel: true,
    instruction: "Pay the invoices each morning.",
    cron: "0 9 * * *",
  });

  await routineStore.remove(owner.id, routine.id);

  const question = await questionState(key);
  expect(question?.finishedAt).toBeInstanceOf(Date);
  expect(question?.lastError).toBe(
    "The thread it waited in was archived or closed",
  );
  const [archived] = await database
    .select({ archivedAt: channels.archivedAt, deletedAt: channels.deletedAt })
    .from(channels)
    .where(eq(channels.id, channel.id));
  expect(archived?.archivedAt).toBeInstanceOf(Date);
  expect(archived?.deletedAt).toBeNull();
});
