import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type BaseEvent,
  EventType,
  HttpAgent,
  type RunAgentInput,
} from "@ag-ui/client";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { SQL } from "bun";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { type AgentChannel, createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { PostgresAgentRunner } from "../src/persistence/postgres-runner";
import { createTaskTurn } from "../src/tasks/turn";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #249, slice 2, through a task's own turn (the board's path).
 *
 * A task's conversation is written by the same `PostgresAgentRunner` every headless turn uses, so
 * its messages must land in `local_thread_message` and read back through `getThreadMessages`, which
 * is the reader the board is wired to (`readThreadMessages` in index.ts). This test runs the real
 * task turn, the real runner and the real store against PostgreSQL; only the model is scripted.
 * `local_thread_run.messages` stays empty for the new run, proving the turn does not fall back to
 * the old per-run snapshot.
 */
const databaseUrl = testDatabaseUrl();
const database = createDatabase(databaseUrl, TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const channelStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("append-only-106-task"),
);
const store = new LocalIntelligence(databaseUrl, { expireLocksAtBoot: false });
const sql = new SQL(databaseUrl);
const prefix = `append106-task-${randomUUID()}`;
const actor: AgentActor = { id: `${prefix}-user`, role: "user" };
let botId = "";
let channel: AgentChannel;

const scripted = (input: RunAgentInput): BaseEvent[] => [
  { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId },
  {
    type: EventType.TEXT_MESSAGE_START,
    messageId: `${input.runId}-reply`,
    role: "assistant",
  },
  {
    type: EventType.TEXT_MESSAGE_CONTENT,
    messageId: `${input.runId}-reply`,
    delta: "Relatório pronto.",
  },
  { type: EventType.TEXT_MESSAGE_END, messageId: `${input.runId}-reply` },
  {
    type: EventType.RUN_FINISHED,
    threadId: input.threadId,
    runId: input.runId,
  },
];

describe("a task turn writes and reads append-only messages (#249)", () => {
  beforeAll(async () => {
    await database.insert(users).values({
      id: actor.id,
      email: `${actor.id}@example.test`,
      name: "Task Turn Person",
    });
    const bot = await profileStore.create(actor, {
      name: "Task Bot",
      title: "Research",
      roleDescription: "Find things out.",
      visibility: "private",
    });
    botId = bot.id;
    channel = await channelStore.create(
      actor,
      [botId],
      undefined,
      null,
      "Task turn",
    );
    await store.ready();
  });

  afterAll(async () => {
    await sql`DELETE FROM local_thread_message WHERE thread_id = ${channel?.threadId ?? ""}`;
    await sql`DELETE FROM local_thread_run WHERE thread_id = ${channel?.threadId ?? ""}`;
    await sql`DELETE FROM local_thread WHERE id = ${channel?.threadId ?? ""}`;
    await sql`DELETE FROM message_reactions WHERE thread_id = ${channel?.threadId ?? ""}`;
    await sql`DELETE FROM channels WHERE id = ${channel?.id ?? ""}`;
    await sql`DELETE FROM users WHERE id = ${actor.id}`;
    await sql`DELETE FROM agent_profiles WHERE agent_id = ${botId}`;
    await sql`DELETE FROM agents WHERE id = ${botId}`;
    await store.close();
    await sql.close();
    await database.$client.close();
  });

  test("the ask and the reply land in local_thread_message and read back", async () => {
    const runner = new PostgresAgentRunner(store);
    const runTurn = createTurnRunner({
      intelligence: store,
      runner,
      admission: async ({ signal }) => signal ?? new AbortController().signal,
      buildAgentFor: async () =>
        new HttpAgent({
          agentId: "task-bot",
          url: "https://agent.example/ag-ui",
          fetch: async (_url, init) => {
            const input = JSON.parse(String(init?.body)) as RunAgentInput;
            const body = scripted(input)
              .map((event) => `data: ${JSON.stringify(event)}\n\n`)
              .join("");
            return new Response(body, {
              headers: { "content-type": "text/event-stream" },
            });
          },
        }),
      toolsForTurn: async () => [],
    });
    const turn = createTaskTurn({
      channels: channelStore,
      actorFor: async (id) => ({ id, role: "user" }),
      runTurn,
    });
    const runId = `task-run-${randomUUID()}`;
    const askId = `task-ask-${randomUUID()}`;

    await turn(
      {
        ownerUserId: actor.id,
        channelId: channel.id,
        agentId: botId,
        threadId: channel.threadId,
      },
      {
        runId,
        askId,
        text: "Monte o relatório",
        signal: new AbortController().signal,
        final: true,
      },
    );

    const runs = (await sql`
      SELECT status, jsonb_array_length(messages) AS snapshot_messages
      FROM local_thread_run WHERE thread_id = ${channel.threadId}`) as {
      status: string;
      snapshot_messages: number;
    }[];
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("done");
    expect(runs[0]?.snapshot_messages).toBe(0);

    const rows = (await sql`
      SELECT message_id, ordinal, role, payload->>'content' AS content
      FROM local_thread_message
      WHERE thread_id = ${channel.threadId} ORDER BY ordinal`) as {
      message_id: string;
      ordinal: number;
      role: string;
      content: string;
    }[];
    expect(rows.map((row) => row.role)).toEqual(["user", "assistant"]);
    expect(rows[0]?.message_id).toBe(askId);
    expect(rows[0]?.content).toBe("Monte o relatório");
    expect(rows[1]?.content).toBe("Relatório pronto.");

    const read = await store.getThreadMessages({
      threadId: channel.threadId,
      userId: actor.id,
    });
    expect(
      read.messages.map((message) => (message as { role: string }).role),
    ).toEqual(["user", "assistant"]);
    expect(read.messages[0]).toMatchObject({
      id: askId,
      content: "Monte o relatório",
    });

    const [channelRow] = (await sql`
      SELECT last_message FROM channels WHERE id = ${channel.id}`) as {
      last_message: string;
    }[];
    expect(channelRow?.last_message).toBe("Relatório pronto.");
  });
});
