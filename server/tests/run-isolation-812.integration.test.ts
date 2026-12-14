import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, like } from "drizzle-orm";
import { createHandoffDesk, HANDOFF_KIND } from "../src/agents/handoff";
import {
  createHandoffRunner,
  type HandoffWork,
} from "../src/agents/handoff-runner";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { currentRunOrigin, withRunOrigin } from "../src/agents/run-origin";
import { createApprovalQuestions } from "../src/approvals/questions";
import { ApprovalNotFoundError } from "../src/approvals/types";
import {
  createGroupConversations,
  createGroupStore,
  GROUP_TURN_KIND,
} from "../src/channels/group";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  intelligenceChannelMappings,
  responsibilities,
  responsibilityEvents,
  responsibilityRuns,
  users,
  workItems,
} from "../src/db/schema";
import {
  createResponsibilityEngine,
  RESPONSIBILITY_RUN_KIND,
} from "../src/responsibilities/engine";
import { createResponsibilityStore } from "../src/responsibilities/store";
import { ResponsibilityNotFoundError } from "../src/responsibilities/types";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #812 — Real PostgreSQL integration tests proving a response never mixes two people
 * or two concurrent runs across all 5 privacy/isolation scenarios.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const threadIdentity = createThreadIdentity("test-isolation-812");
const channelStore = createChannelStore(database, profileStore, threadIdentity);
const queue = createWorkQueue(database);
const prefix = `iso812-${randomUUID()}`;

const createdUsers: string[] = [];
const createdAgents: string[] = [];
const createdChannels: string[] = [];
const createdResponsibilities: string[] = [];
const createdEventIds: string[] = [];
const createdWorkKeys: string[] = [];

afterEach(async () => {
  await database.delete(workItems).where(like(workItems.key, `${prefix}%`));
  if (createdWorkKeys.length) {
    await database
      .delete(workItems)
      .where(inArray(workItems.key, createdWorkKeys.splice(0)));
  }
  if (createdResponsibilities.length) {
    const ids = createdResponsibilities.splice(0);
    await database
      .delete(responsibilityRuns)
      .where(inArray(responsibilityRuns.responsibilityId, ids));
    await database
      .delete(responsibilities)
      .where(inArray(responsibilities.id, ids));
  }
  if (createdEventIds.length) {
    await database
      .delete(responsibilityEvents)
      .where(inArray(responsibilityEvents.id, createdEventIds.splice(0)));
  }
  for (const id of createdChannels.splice(0)) {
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
  for (const id of createdUsers.splice(0)) {
    await database.delete(users).where(eq(users.id, id));
  }
});

afterAll(async () => {
  await database.$client.close();
});

async function createPerson(label: string): Promise<AgentActor> {
  const id = `${prefix}-${label}-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: label });
  createdUsers.push(id);
  return { id, role: "user" };
}

async function createPublicBot(owner: AgentActor, name: string) {
  const profile = await profileStore.create(owner, {
    name,
    title: "Assistant",
    roleDescription: "Answer strictly for the active principal.",
    visibility: "public",
  });
  createdAgents.push(profile.id);
  return profile.id;
}

describe("#812 — run principal and cross-person isolation in PostgreSQL", () => {
  test("1. A and B mention the same agent in the same Space almost together: each reply cites only its owner and no tool sees the other's text", async () => {
    const personA = await createPerson("alice");
    const personB = await createPerson("bob");
    const sharedBot = await createPublicBot(personA, "Luna");
    const sideBot = await createPublicBot(personA, "Helper");

    const channel = await channelStore.create(personA, [sharedBot, sideBot]);
    createdChannels.push(channel.id);

    const store = createGroupStore(database, () => threadIdentity.mint());
    const [bobRow] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, personB.id));
    await store.addMember(channel.id, bobRow!.email);

    const observedByOwner = new Map<
      string,
      {
        threadId: string;
        principal: ReturnType<typeof currentRunOrigin>;
        instruction: string;
        userMessage: string;
      }
    >();

    // Barrier so both workers run their turns concurrently in the same Space.
    let arrived = 0;
    let releaseBarrier!: () => void;
    const bothInFlight = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    const runTurn: TurnRunner = async (input) => {
      const principal = currentRunOrigin();
      const userMessage = String(input.userMessage?.content ?? "");
      // Simulate a tool call inside the turn reading active principal & prompt.
      const toolSeen = {
        threadId: input.threadId,
        principal,
        instruction: input.instruction,
        userMessage,
      };
      observedByOwner.set(input.ownerUserId, toolSeen);
      input.onText?.(`draft-for-${input.ownerUserId}`);
      arrived += 1;
      if (arrived === 2) releaseBarrier();
      await bothInFlight;
      return {
        replyText: `Reply for ${input.ownerUserId}: ${input.instruction.includes("SECRET_A") ? "SECRET_A" : "SECRET_B"}`,
      };
    };

    const makeWorker = (replica: string) =>
      createGroupConversations({
        store,
        queue,
        owner: `${prefix}-${replica}`,
        roster: async (ownerUserId, channelId) => {
          const actor: AgentActor = { id: ownerUserId, role: "user" };
          const ch = await channelStore.get(actor, channelId);
          if (!ch || ch.agentIds.length < 2) return null;
          const bots = [];
          for (const id of ch.agentIds) {
            const p = await profileStore.get(actor, id);
            if (p) bots.push({ id, name: p.name });
          }
          return bots;
        },
        runTurn,
        caps: { maxDepth: 1, maxPerRun: 2 },
        mayAddress: async () => true,
        auditStore: { insert: async () => undefined },
        progressEveryMs: 0,
      });

    const workerA = makeWorker("replica-a");
    const workerB = makeWorker("replica-b");

    const msgA = `${prefix}-msg-a`;
    const msgB = `${prefix}-msg-b`;
    await workerA.send(personA.id, channel.id, {
      id: msgA,
      text: "@Luna process SECRET_A",
      agentId: sharedBot,
    });
    await workerB.send(personB.id, channel.id, {
      id: msgB,
      text: "@Luna process SECRET_B",
      agentId: sharedBot,
    });

    await Promise.all([workerA.sweep(), workerB.sweep()]);

    const obsA = observedByOwner.get(personA.id);
    const obsB = observedByOwner.get(personB.id);
    expect(obsA).toBeDefined();
    expect(obsB).toBeDefined();
    // Distinct threads per owner in the same Space.
    expect(obsA!.threadId).not.toBe(obsB!.threadId);
    // Each run declared its own principal.
    expect(obsA!.principal).toEqual({
      origin: "owner",
      ownerUserId: personA.id,
    });
    expect(obsB!.principal).toEqual({
      origin: "owner",
      ownerUserId: personB.id,
    });
    // Neither turn's instruction or in-flight transcript leaked the other's text or partial reply.
    expect(obsA!.instruction).toContain("SECRET_A");
    expect(obsA!.instruction).not.toContain("SECRET_B");
    expect(obsA!.userMessage).not.toContain("SECRET_B");
    expect(obsA!.userMessage).not.toContain(`draft-for-${personB.id}`);

    expect(obsB!.instruction).toContain("SECRET_B");
    expect(obsB!.instruction).not.toContain("SECRET_A");
    expect(obsB!.userMessage).not.toContain(`draft-for-${personA.id}`);

    const { messages } = await workerA.list(personA.id, channel.id);
    const replyA = messages.find((m) => m.id === `${msgA}:${sharedBot}`);
    const replyB = messages.find((m) => m.id === `${msgB}:${sharedBot}`);
    expect(replyA?.ownerUserId).toBe(personA.id);
    expect(replyA?.text).toContain("SECRET_A");
    expect(replyA?.text).not.toContain("SECRET_B");
    expect(replyB?.ownerUserId).toBe(personB.id);
    expect(replyB?.text).toContain("SECRET_B");
    expect(replyB?.text).not.toContain("SECRET_A");
  });

  test("2. A and B in separate conversations with an open question for A: B replying does not close A's question", async () => {
    const personA = await createPerson("alice-q");
    const personB = await createPerson("bob-q");
    const questions = createApprovalQuestions(database, async () => undefined);

    const questionId = `${prefix}-q-a`;
    createdWorkKeys.push(questionId);
    await database.insert(workItems).values({
      kind: "person.question",
      key: questionId,
      payload: {
        actorId: personA.id,
        botId: "general-assistant",
        threadId: `${prefix}-thread-a`,
        runId: randomUUID(),
        question: "Approve Q3 budget?",
        mode: "completed_question",
      },
    });

    // B cannot see A's question and cannot close it.
    expect(await questions.list(personB.id)).toEqual([]);
    await expect(
      questions.respond(personB.id, questionId, "Yes, from B"),
    ).rejects.toBeInstanceOf(ApprovalNotFoundError);

    // A's question is still open and untouched.
    const stillOpen = await questions.list(personA.id);
    expect(stillOpen.some((q) => q.id === questionId)).toBe(true);

    // Only A can close A's question.
    await questions.respond(personA.id, questionId, "Yes, from A");
    expect(await questions.list(personA.id)).toEqual([]);
  });

  test("3. Two webhook routines with grouping call the same helper simultaneously: the second never enters the first's run", async () => {
    const ownerA = await createPerson("wh-a");
    const ownerB = await createPerson("wh-b");
    const askerA = await createPublicBot(ownerA, "IntakeA");
    const askerB = await createPublicBot(ownerB, "IntakeB");
    const helper = await createPublicBot(ownerA, "SharedHelper");

    const desk = createHandoffDesk({
      queue,
      profiles: profileStore,
      mayAddress: async () => true,
      actorFor: async (userId) => ({ id: userId, role: "user" }),
      auditStore: { insert: async () => undefined },
      caps: { maxDepth: 2, maxPerRun: 3 },
    });

    const runA = randomUUID();
    const runB = randomUUID();
    const threadA = `${prefix}-wh-thread-a`;
    const threadB = `${prefix}-wh-thread-b`;

    const [resA, resB] = await Promise.all([
      withRunOrigin(
        { origin: "external", channel: "webhook", ownerUserId: ownerA.id },
        () =>
          desk.send({
            from: {
              actorId: ownerA.id,
              botId: askerA,
              threadId: threadA,
              runId: runA,
              depth: 0,
              runOrigin: "external",
              runOriginChannel: "webhook",
            },
            target: helper,
            envelope: { task: "Handle webhook group-alpha payload" },
          }),
      ),
      withRunOrigin(
        { origin: "external", channel: "webhook", ownerUserId: ownerB.id },
        () =>
          desk.send({
            from: {
              actorId: ownerB.id,
              botId: askerB,
              threadId: threadB,
              runId: runB,
              depth: 0,
              runOrigin: "external",
              runOriginChannel: "webhook",
            },
            target: helper,
            envelope: { task: "Handle webhook group-beta payload" },
          }),
      ),
    ]);
    expect(resA.ok).toBe(true);
    expect(resB.ok).toBe(true);

    // Track all delivered hops across two concurrent runner replicas.
    const delivered: Array<{
      actorId: string;
      runId: string;
      threadId: string;
      task: string;
      runOrigin?: string;
    }> = [];

    const makeRunner = (replica: string) =>
      createHandoffRunner({
        queue,
        owner: `${prefix}-${replica}`,
        limit: 1,
        sign: (w) => `sig:${w.actorId}:${w.runId}`,
        auditStore: { insert: async () => undefined },
        delivery: {
          deliver: async ({ work }) => {
            delivered.push({
              actorId: work.actorId,
              runId: work.runId,
              threadId: work.threadId,
              task: work.task,
              runOrigin: work.runOrigin,
            });
            return {
              answer: work.answerIn ? null : `Helper done for ${work.runId}`,
            };
          },
        },
      });

    // Claim and deliver both forward hops concurrently.
    const runner1 = makeRunner("r1");
    const runner2 = makeRunner("r2");
    await Promise.all([runner1.sweep(), runner2.sweep()]);

    // Cleanup hop & relay rows created with hashed keys.
    const hopRows = await database
      .select({ key: workItems.key, payload: workItems.payload })
      .from(workItems)
      .where(eq(workItems.kind, HANDOFF_KIND));
    for (const row of hopRows) {
      const p = row.payload as Partial<HandoffWork>;
      if (p.runId === runA || p.runId === runB) {
        createdWorkKeys.push(row.key);
      }
    }

    const forwardA = delivered.find((d) => d.runId === runA);
    const forwardB = delivered.find((d) => d.runId === runB);
    expect(forwardA).toBeDefined();
    expect(forwardB).toBeDefined();
    expect(forwardA!.actorId).toBe(ownerA.id);
    expect(forwardA!.threadId).toBe(threadA);
    expect(forwardA!.task).toContain("group-alpha");
    expect(forwardA!.task).not.toContain("group-beta");
    expect(forwardA!.runOrigin).toBe("external");

    expect(forwardB!.actorId).toBe(ownerB.id);
    expect(forwardB!.threadId).toBe(threadB);
    expect(forwardB!.task).toContain("group-beta");
    expect(forwardB!.task).not.toContain("group-alpha");
    expect(forwardB!.runOrigin).toBe("external");

    // Verify relays queued back strictly to each run's own thread.
    const relayRows = hopRows.filter(
      (row) =>
        row.key.startsWith("relay:") &&
        ((row.payload as Partial<HandoffWork>).runId === runA ||
          (row.payload as Partial<HandoffWork>).runId === runB),
    );
    expect(relayRows).toHaveLength(2);
    const relayA = relayRows.find(
      (r) => (r.payload as Partial<HandoffWork>).runId === runA,
    )?.payload as Partial<HandoffWork>;
    const relayB = relayRows.find(
      (r) => (r.payload as Partial<HandoffWork>).runId === runB,
    )?.payload as Partial<HandoffWork>;
    expect(relayA.answerIn).toBe(threadA);
    expect(relayA.actorId).toBe(ownerA.id);
    expect(relayA.answer).toContain(runA);
    expect(relayB.answerIn).toBe(threadB);
    expect(relayB.actorId).toBe(ownerB.id);
    expect(relayB.answer).toContain(runB);
  });

  test("4. One routine with two calls of the same group: response and receipt carry the right group", async () => {
    const owner = await createPerson("group-routine");
    const botId = await createPublicBot(owner, "TriageBot");
    const ch = await channelStore.create(owner, [botId]);
    createdChannels.push(ch.id);

    const store = createResponsibilityStore(database, {
      resolveTarget: async (ownerUserId, agentId, channelId) => {
        if (
          ownerUserId === owner.id &&
          agentId === botId &&
          channelId === ch.id
        ) {
          return { threadId: ch.threadId };
        }
        return null;
      },
    });
    const goal = await store.create(owner.id, {
      agentId: botId,
      channelId: ch.id,
      title: "Webhook triage",
      instruction: "Process incoming grouped webhook calls.",
      successCriteria: "Each call answered with its group.",
      subscriptions: [{ source: "webhook", eventType: "ticket.updated" }],
    });
    createdResponsibilities.push(goal.id);

    const receipts: Array<{
      runId: string;
      eventId: string;
      group: string;
      callSeq: number;
      replyText: string;
    }> = [];

    const engine = createResponsibilityEngine({
      store,
      queue,
      runTurn: async (ctx) => {
        const payload = ctx.event.payload as {
          conversationGroup: string;
          seq: number;
        };
        return {
          replyText: `Processed ${payload.conversationGroup}#${payload.seq}`,
        };
      },
      onReply: async (ctx, replyText) => {
        const payload = ctx.event.payload as {
          conversationGroup: string;
          seq: number;
        };
        receipts.push({
          runId: ctx.runId,
          eventId: ctx.eventId,
          group: payload.conversationGroup,
          callSeq: payload.seq,
          replyText,
        });
      },
    });

    const first = await engine.ingest({
      ownerUserId: owner.id,
      source: "webhook",
      externalId: `${prefix}-grp-1`,
      type: "ticket.updated",
      payload: { conversationGroup: "group-42", seq: 1 },
    });
    const second = await engine.ingest({
      ownerUserId: owner.id,
      source: "webhook",
      externalId: `${prefix}-grp-2`,
      type: "ticket.updated",
      payload: { conversationGroup: "group-42", seq: 2 },
    });
    createdEventIds.push(first.eventId, second.eventId);
    createdWorkKeys.push(...first.runIds, ...second.runIds);

    const report = await engine.dispatch({
      owner: `${prefix}-worker`,
      limit: 10,
    });
    expect(report.succeeded).toHaveLength(2);
    expect(receipts).toHaveLength(2);
    expect(
      receipts.map((r) => [r.group, r.callSeq, r.replyText]).sort(),
    ).toEqual([
      ["group-42", 1, "Processed group-42#1"],
      ["group-42", 2, "Processed group-42#2"],
    ]);
    // Both runs belong to distinct runIds & eventIds, and both persisted their exact replyText.
    const runs = await store.listRuns(owner.id, goal.id);
    expect(runs.map((r) => r.replyText).sort()).toEqual([
      "Processed group-42#1",
      "Processed group-42#2",
    ]);
  });

  test("5. Restart mid-run: resumed run does not adopt a message from another owner", async () => {
    const ownerA = await createPerson("restart-a");
    const ownerB = await createPerson("restart-b");
    const botId = await createPublicBot(ownerA, "WorkerBot");
    const chA = await channelStore.create(ownerA, [botId]);
    createdChannels.push(chA.id);

    const store = createResponsibilityStore(database, {
      resolveTarget: async (ownerUserId, agentId, channelId) => {
        if (
          ownerUserId === ownerA.id &&
          agentId === botId &&
          channelId === chA.id
        ) {
          return { threadId: chA.threadId };
        }
        return null;
      },
    });
    const goal = await store.create(ownerA.id, {
      agentId: botId,
      channelId: chA.id,
      title: "Durable run",
      instruction: "Execute ownerA task only.",
      successCriteria: "Completed for ownerA.",
      subscriptions: [{ source: "webhook", eventType: "job.start" }],
    });
    createdResponsibilities.push(goal.id);

    const ingested = await store.ingestEvent({
      ownerUserId: ownerA.id,
      source: "webhook",
      externalId: `${prefix}-restart-1`,
      type: "job.start",
      payload: { ownerTag: "ownerA-only" },
    });
    createdEventIds.push(ingested.eventId);
    const runId = ingested.runIds[0]!;
    createdWorkKeys.push(runId);

    // Start the run so it is in "running" state (simulating worker crash mid-run).
    const started = await store.beginRun(runId);
    expect(started?.ownerUserId).toBe(ownerA.id);

    // After restart, recovery marks the interrupted run as failed and does NOT replay/adopt anything.
    const recovered = await store.beginRun(runId, { recovered: true });
    expect(recovered).toBeNull();
    const [afterCrash] = await store.listRuns(ownerA.id, goal.id);
    expect(afterCrash?.status).toBe("failed");

    // Also verify a waiting run cannot be resumed with a message from another owner (ownerB).
    const ingested2 = await store.ingestEvent({
      ownerUserId: ownerA.id,
      source: "webhook",
      externalId: `${prefix}-restart-2`,
      type: "job.start",
      payload: { ownerTag: "ownerA-waiting" },
    });
    createdEventIds.push(ingested2.eventId);
    const waitingRunId = ingested2.runIds[0]!;
    createdWorkKeys.push(waitingRunId);

    await store.beginRun(waitingRunId);
    await store.settleRun(waitingRunId, {
      status: "waiting",
      waiting: { kind: "approval", approvalId: `${prefix}-appr` },
      error: "Waiting for ownerA",
    });

    await expect(
      store.resumeWaiting(ownerB.id, waitingRunId, {
        content: "Injected message from B",
      }),
    ).rejects.toBeInstanceOf(ResponsibilityNotFoundError);

    // Clean up any queued work item for waitingRunId if resumed by ownerA.
    const [stillWaiting] = await database
      .select()
      .from(responsibilityRuns)
      .where(eq(responsibilityRuns.id, waitingRunId));
    expect(stillWaiting?.status).toBe("waiting");
    expect(stillWaiting?.continuation).toBeNull();

    // Clean up work item created for responsibility runs
    await database
      .delete(workItems)
      .where(
        and(
          eq(workItems.kind, RESPONSIBILITY_RUN_KIND),
          inArray(workItems.key, [runId, waitingRunId]),
        ),
      );
    // Clean up any group turn keys if created
    await database
      .delete(workItems)
      .where(
        and(
          eq(workItems.kind, GROUP_TURN_KIND),
          like(workItems.key, `${prefix}%`),
        ),
      );
  });
});
