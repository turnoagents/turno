import { afterAll, afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import {
  PERSON_QUESTION_WAITING,
  resumePersonQuestion,
} from "../src/approvals/question-resume";
import {
  createApprovalQuestions,
  personQuestionSchema,
} from "../src/approvals/questions";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  intelligenceChannelMappings,
  routineRuns,
  routines,
  users,
} from "../src/db/schema";
import { workItems } from "../src/db/schema/work";
import { createRoutineStore } from "../src/routines/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * An execution waiting on a person's ANSWER, read and answered from the main conversation (#327).
 *
 * The card in the main conversation carries the open question of the run's own execution thread.
 * Answering it must put the answer back into THAT conversation — the isolated execution — and the
 * work must go on; it must not become a turn of the main conversation.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const channelStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-deployment"),
);
const routineStore = createRoutineStore(database);

const prefix = `routine-run-question-${randomUUID()}`;
const channelIds: string[] = [];
const agentIds: string[] = [];
const questionKeys: string[] = [];

afterEach(async () => {
  if (questionKeys.length)
    await database
      .delete(workItems)
      .where(inArray(workItems.key, questionKeys.splice(0)));
  await database.delete(routines).where(eq(routines.ownerUserId, prefix));
  for (const channelId of channelIds.splice(0)) {
    await database
      .delete(intelligenceChannelMappings)
      .where(eq(intelligenceChannelMappings.channelId, channelId));
    await database.delete(channels).where(eq(channels.id, channelId));
  }
  for (const agentId of agentIds.splice(0)) {
    await database
      .delete(agentProfiles)
      .where(eq(agentProfiles.agentId, agentId));
    await database.delete(agents).where(eq(agents.id, agentId));
  }
  await database.delete(users).where(eq(users.id, prefix));
});

afterAll(async () => {
  await database.$client.close();
});

test("the card carries the execution's open question and the answer resumes that execution", async () => {
  await database.insert(users).values({
    id: prefix,
    email: `${prefix}@example.test`,
    name: "Run Question Test",
  });
  const owner: AgentActor = { id: prefix, role: "user" };
  const profile = await profileStore.create(owner, {
    name: "Desk",
    title: "Sales Operations",
    roleDescription: "Answer questions about orders.",
    visibility: "private",
  });
  agentIds.push(profile.id);
  const main = await channelStore.create(owner, [profile.id]);
  const execution = await channelStore.create(owner, [profile.id]);
  channelIds.push(main.id, execution.id);
  const routine = await routineStore.create({
    ownerUserId: owner.id,
    agentId: profile.id,
    instruction: "Check the order and report it",
    cron: "0 9 * * *",
    timezone: "Europe/Madrid",
    title: "Order check",
    channelId: main.id,
  });

  const questionKey = `question-${randomUUID()}`;
  const runId = `run-${randomUUID()}`;
  const questionText = "What is the order total?";
  questionKeys.push(questionKey);

  await database.insert(routineRuns).values({
    id: runId,
    routineId: routine.id,
    status: "waiting",
    waiting: { kind: PERSON_QUESTION_WAITING },
    executionChannelId: execution.id,
  });
  await database.insert(workItems).values({
    kind: "person.question",
    key: questionKey,
    payload: {
      actorId: owner.id,
      botId: profile.id,
      threadId: execution.threadId,
      runId,
      question: questionText,
      mode: "completed_question",
      channelId: execution.id,
    },
  });

  const listed = await channelStore.mainRuns(owner, profile.id, { limit: 10 });
  const card = listed.runs.find((run) => run.id === runId);
  expect(card?.question).toEqual({ id: questionKey, text: questionText });

  const questions = createApprovalQuestions(database, async () => {});
  const answered = await questions.respond(owner.id, questionKey, "R$ 42,00");
  expect(answered).toEqual({ id: questionKey, queued: true });

  const [response] = await database
    .select()
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, "person.response"),
        eq(workItems.key, questionKey),
      ),
    );
  const payload = response?.payload as {
    question: unknown;
    response: string;
  };
  const saved = personQuestionSchema.parse(payload.question);
  expect(payload.response).toBe("R$ 42,00");
  expect(saved.threadId).toBe(execution.threadId);

  const turns: Parameters<TurnRunner>[0][] = [];
  await resumePersonQuestion({
    ownerUserId: owner.id,
    question: saved,
    response: payload.response,
    messageId: `person-response:${questionKey}`,
    runTurn: async (turn) => {
      turns.push(turn);
      return { replyText: "Recorded." };
    },
  });
  expect(turns).toHaveLength(1);
  expect(turns[0].threadId).toBe(execution.threadId);
  const sent = turns[0].userMessage as { content?: string } | undefined;
  expect(String(sent?.content ?? "")).toContain("R$ 42,00");

  const [closed] = await database
    .select({ finishedAt: workItems.finishedAt })
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, "person.question"),
        eq(workItems.key, questionKey),
      ),
    );
  expect(closed?.finishedAt).not.toBeNull();

  const after = await channelStore.mainRuns(owner, profile.id, { limit: 10 });
  expect(after.runs.find((run) => run.id === runId)?.question).toBeNull();
});

test("an approval waiting is not mistaken for a question", async () => {
  await database.insert(users).values({
    id: prefix,
    email: `${prefix}@example.test`,
    name: "Run Question Test",
  });
  const owner: AgentActor = { id: prefix, role: "user" };
  const profile = await profileStore.create(owner, {
    name: "Desk",
    title: "Sales Operations",
    roleDescription: "Answer questions about orders.",
    visibility: "private",
  });
  agentIds.push(profile.id);
  const main = await channelStore.create(owner, [profile.id]);
  const execution = await channelStore.create(owner, [profile.id]);
  channelIds.push(main.id, execution.id);
  const routine = await routineStore.create({
    ownerUserId: owner.id,
    agentId: profile.id,
    instruction: "Check the order and report it",
    cron: "0 9 * * *",
    timezone: "Europe/Madrid",
    title: "Order check",
    channelId: main.id,
  });
  const runId = `run-${randomUUID()}`;
  await database.insert(routineRuns).values({
    id: runId,
    routineId: routine.id,
    status: "waiting",
    waiting: { kind: "approval", requestId: "approval-1" },
    executionChannelId: execution.id,
  });

  const listed = await channelStore.mainRuns(owner, profile.id, { limit: 10 });
  const card = listed.runs.find((run) => run.id === runId);
  expect(card?.question).toBeNull();
  expect(card?.waiting).toEqual({ kind: "approval", requestId: "approval-1" });
});
