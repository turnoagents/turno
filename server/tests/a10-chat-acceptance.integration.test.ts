import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type BaseEvent,
  EventType,
  HttpAgent,
  type RunAgentInput,
} from "@ag-ui/client";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { createTurnRunner, type RunnerLike } from "@openbot/toolkit/run-turn";
import { eq } from "drizzle-orm";
import { Observable } from "rxjs";
import { z } from "zod";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import { createBoardStore } from "../src/board/store";
import { boardTools } from "../src/board/tools";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  routines,
  users,
} from "../src/db/schema";
import { offeredMemoryTools } from "../src/memory/tools";
import { useRoutineTools } from "../src/plugins/builtin-routines";
import { createRoutineStore } from "../src/routines/store";
import { createTaskStore } from "../src/tasks/store";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/**
 * A10, the CEO's sentence made real: the person asks in the chat and the agent does it.
 *
 * WHAT THIS PROVES. "cria rotina diária 8h" used to be answered with directions — "go to Routines and
 * add one". Here a real turn runs through the turn runner every chat, task and routine turn goes
 * through, the agent calls `create_routine`, and the assertion is that a routine EXISTS afterwards,
 * read through the store the `/routines` page reads. Not that a tool was offered: that the work was
 * done, and that the person has nothing left to click.
 *
 * THE MODEL IS A SCRIPTED ENDPOINT, the pattern the other suites use: a stand-in AG-UI agent that
 * answers the person's ask with the tool call, exactly as a model that decided to call the tool
 * would. The turn runner, the tool list, the routine store and PostgreSQL are the real ones.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured ? testDatabaseUrlFrom(process.env) : undefined;
const withDb = databaseUrl ? describe : describe.skip;

const suffix = randomUUID().slice(0, 8);
const person = { id: `a10-person-${suffix}`, name: "A10 Person" };
const BOT = `a10-bot-${suffix}`;

let database: ReturnType<typeof createDatabase>;
let routineStore: ReturnType<typeof createRoutineStore>;
let board: ReturnType<typeof createBoardStore>;
let channelId = "";
let threadId = "";
let runTurn: ReturnType<typeof createTurnRunner>;

/** Every input the stand-in agent was run with, so the prompt can be read back. */
const asked: RunAgentInput[] = [];

/** The routine tool, built on the store the Routines page reads. */
const routineTool: HeadlessTool = {
  definition: {
    name: "create_routine",
    description:
      "Set up a routine: an instruction you carry out on a schedule for the person you are talking to.",
    parameters: {
      type: "object",
      properties: {
        instruction: { type: "string" },
        cron: { type: "string" },
        title: { type: "string" },
        timezone: { type: "string" },
        channelId: { type: "string" },
      },
      required: ["instruction", "cron"],
    },
  },
  execute: async (args) => {
    const value = args as {
      instruction: string;
      cron: string;
      title?: string;
      timezone?: string;
      channelId?: string;
    };
    const made = await routineStore.create({
      ownerUserId: person.id,
      agentId: BOT,
      instruction: value.instruction,
      cron: value.cron,
      ...(value.title ? { title: value.title } : {}),
      ...(value.timezone ? { timezone: value.timezone } : {}),
      ...(value.channelId ? { channelId: value.channelId } : {}),
    });
    return `That routine is set: "${made.title}", ${made.cron} ${made.timezone}.`;
  },
};

withDb("A10: the agent configures the app from the chat", () => {
  beforeAll(async () => {
    database = createDatabase(databaseUrl as string, TEST_POOL);
    await database
      .insert(users)
      .values({ id: person.id, email: `${person.id}@example.test` });
    await database.insert(agents).values({
      id: BOT,
      name: "Planner",
      type: "built_in",
      configuration: {},
    });
    await database.insert(agentProfiles).values({
      agentId: BOT,
      ownerUserId: person.id,
      title: "Planner",
      roleDescription: "Plans the team's work.",
      avatarSeed: BOT,
      visibility: "private",
    });
    const channelsStore = createChannelStore(
      database,
      createAgentProfileStore(
        database,
        new URL("https://managed.example.test/ag-ui"),
      ),
      createThreadIdentity("a10"),
    );
    const made = await channelsStore.create({ id: person.id, role: "user" }, [
      BOT,
    ]);
    channelId = made.id;
    threadId = made.threadId;

    routineStore = createRoutineStore(database);
    useRoutineTools(routineStore);
    board = createBoardStore(database, createTaskStore(database));

    const runner: RunnerLike = {
      run: ({ agent, input }) => {
        asked.push(input as RunAgentInput);
        return new Observable((subscriber) => {
          agent
            .runAgent(input, { onEvent: ({ event }) => subscriber.next(event) })
            .then(
              () => subscriber.complete(),
              (error) => subscriber.error(error),
            );
        });
      },
      stop: async () => true,
    };

    runTurn = createTurnRunner({
      admission: serverTurnAdmission,
      intelligence: {
        getOrCreateThread: async () => undefined,
        getThreadMessages: async () => ({ messages: [] }),
        ɵacquireThreadLock: async () => undefined,
        ɵrenewThreadLock: async () => undefined,
        ɵcleanupThreadLock: async () => undefined,
      },
      runner,
      /*
       * The model, as a scripted endpoint: the person's ask is answered with the tool call a model
       * that decided to set the routine up would make, and the result closes the turn.
       */
      buildAgentFor: async () =>
        new HttpAgent({
          agentId: BOT,
          url: "https://agent.example/ag-ui",
          fetch: async (_url, init) => {
            const input = JSON.parse(String(init?.body)) as RunAgentInput;
            const answered = (input.messages ?? []).some(
              (message) => message.role === "tool",
            );
            const events: BaseEvent[] = [
              {
                type: EventType.RUN_STARTED,
                threadId: input.threadId,
                runId: input.runId,
              },
              ...(answered
                ? [
                    {
                      type: EventType.TEXT_MESSAGE_START,
                      messageId: "reply",
                      role: "assistant" as const,
                    },
                    {
                      type: EventType.TEXT_MESSAGE_CONTENT,
                      messageId: "reply",
                      delta: "Pronto, a rotina está criada.",
                    },
                    {
                      type: EventType.TEXT_MESSAGE_END,
                      messageId: "reply",
                    },
                  ]
                : [
                    {
                      type: EventType.TOOL_CALL_START,
                      toolCallId: "call",
                      toolCallName: "create_routine",
                      parentMessageId: "call-message",
                    },
                    {
                      type: EventType.TOOL_CALL_ARGS,
                      toolCallId: "call",
                      delta: JSON.stringify({
                        instruction: "Enviar o resumo do dia",
                        cron: "0 8 * * *",
                        title: "Resumo da manhã",
                        timezone: "America/Sao_Paulo",
                        channelId,
                      }),
                    },
                    { type: EventType.TOOL_CALL_END, toolCallId: "call" },
                  ]),
              {
                type: EventType.RUN_FINISHED,
                threadId: input.threadId,
                runId: input.runId,
              },
            ] as BaseEvent[];
            return new Response(
              events
                .map((event) => `data: ${JSON.stringify(event)}\n\n`)
                .join(""),
              { headers: { "content-type": "text/event-stream" } },
            );
          },
        }),
      toolsForTurn: async () => {
        const board_ = boardTools({
          database,
          store: board,
          ownerUserId: person.id,
          agentId: BOT,
        });
        const memory = offeredMemoryTools("team", {
          store: {} as never,
          ingestion: {} as never,
          ownerUserId: person.id,
          agentId: BOT,
        });
        return [routineTool, ...asHeadless(board_), ...asHeadless(memory)];
      },
    } as never);
  });

  afterAll(async () => {
    await database.delete(routines).where(eq(routines.ownerUserId, person.id));
    await database.delete(channels).where(eq(channels.id, channelId));
    await database.delete(users).where(eq(users.id, person.id));
    await database.delete(agents).where(eq(agents.id, BOT));
    await database.$client.close();
  });

  test("'cria rotina diária 8h' creates the routine the person sees on /routines", async () => {
    await runTurn({
      ownerUserId: person.id,
      routineId: `ask-${randomUUID()}`,
      agentId: BOT,
      threadId,
      instruction: "cria rotina diária 8h",
      initiator: { kind: "person" } as never,
    });

    const made = (await routineStore.listFor(person.id)).find(
      (routine) => routine.title === "Resumo da manhã",
    );
    expect(made).toBeDefined();
    // The page's own words for the schedule, and the zone the person speaks in.
    expect(made?.schedule).toContain("08:00");
    expect(made?.timezone).toBe("America/Sao_Paulo");
    expect(made?.channelId).toBe(channelId);
  });
});

/** A `GrantedTool` as the headless turn runner takes one, which is what a real turn is handed. */
function asHeadless(
  tools: {
    name: string;
    description: string;
    parameters: z.ZodType;
    execute: (args: unknown) => Promise<string>;
  }[],
): HeadlessTool[] {
  return tools.map((tool) => ({
    definition: {
      name: tool.name,
      description: tool.description,
      parameters: z.toJSONSchema(tool.parameters) as never,
    },
    execute: (args) => tool.execute(args),
  }));
}
