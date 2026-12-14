/*
 * Reopening a long Bot thread (05/12). A thread of 53 runs and 85,063 events, 76,849 of them
 * reasoning deltas, froze the app: `connect` replayed every run, delta by delta. An idle thread now
 * replays only its last run, joined; a running one its events so far, joined, then live.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import {
  firstValueFrom,
  type Observable,
  of,
  ReplaySubject,
  toArray,
} from "rxjs";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { PostgresAgentRunner } from "../src/persistence/postgres-runner";
import { testDatabaseUrlFrom } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const databaseUrl = configured
  ? testDatabaseUrlFrom({ TEST_DATABASE_URL: configured })
  : undefined;
const db = databaseUrl ? describe : describe.skip;

afterAll(() => ɵGLOBAL_STORE.clear());

/** One stored turn: a question, a long think, a tool call, and an answer. */
function turn(threadId: string, n: number, deltas: number, answered = true) {
  const runId = `r-${n}-${randomUUID()}`;
  const think = `think-${n}`;
  const call = `call-${n}`;
  const events: Record<string, unknown>[] = [
    { type: "RUN_STARTED", threadId, runId },
    { type: "REASONING_START", messageId: think },
    { type: "REASONING_MESSAGE_START", messageId: think, role: "reasoning" },
    ...Array.from({ length: deltas }, () => ({
      type: "REASONING_MESSAGE_CONTENT",
      messageId: think,
      delta: "pensando ",
    })),
    { type: "REASONING_MESSAGE_END", messageId: think },
    { type: "REASONING_END", messageId: think },
    {
      type: "TOOL_CALL_START",
      toolCallId: call,
      toolCallName: "ls",
      parentMessageId: `a-${n}`,
    },
    { type: "TOOL_CALL_ARGS", toolCallId: call, delta: "{}" },
    { type: "TOOL_CALL_END", toolCallId: call },
  ];
  if (answered)
    events.push(
      {
        type: "TOOL_CALL_RESULT",
        toolCallId: call,
        messageId: `t-${n}`,
        content: "ok",
      },
      { type: "TEXT_MESSAGE_START", messageId: `a-${n}`, role: "assistant" },
      {
        type: "TEXT_MESSAGE_CONTENT",
        messageId: `a-${n}`,
        delta: `resposta ${n}`,
      },
      { type: "TEXT_MESSAGE_END", messageId: `a-${n}` },
    );
  events.push({ type: "RUN_FINISHED", threadId, runId });
  return { runId, events };
}

async function seed(store: LocalIntelligence, runs: number, deltas: number) {
  const threadId = `t-${randomUUID()}`;
  await store.getOrCreateThread({ threadId, userId: "owner", agentId: "a" });
  const messages: Record<string, unknown>[] = [];
  for (let n = 0; n < runs; n += 1) {
    const last = n === runs - 1;
    const { runId, events } = turn(threadId, n, deltas, !last);
    messages.push(
      { id: `q-${n}`, role: "user", content: `pergunta ${n}` },
      { id: `a-${n}`, role: "assistant", content: `resposta ${n}` },
    );
    await store.saveRun({
      runId,
      threadId,
      agentId: "a",
      parentRunId: null,
      events,
      messages: [...messages],
      createdAt: Date.now() + n,
      status: "done",
    });
  }
  return threadId;
}

db("reopening a long thread", () => {
  test("an idle thread replays only its last run, with its reasoning joined", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const threadId = await seed(store, 50, 400);
      ɵGLOBAL_STORE.clear();
      const runner = new PostgresAgentRunner(store);
      const events = (await firstValueFrom(
        runner.connect({ threadId, ownerId: "owner" }).pipe(toArray()),
      )) as BaseEvent[];
      // 50 runs of ~410 events were stored; the replay is one run, joined.
      expect(events.length).toBeLessThan(20);
      const runs = events.filter((event) => event.type === "RUN_STARTED");
      expect(runs).toHaveLength(1);
      const thinking = events.filter(
        (event) => event.type === "REASONING_MESSAGE_CONTENT",
      ) as unknown as { delta: string }[];
      expect(thinking).toHaveLength(1);
      expect(thinking[0]?.delta).toBe("pensando ".repeat(400));
      // The last run left its call unanswered: the call still reaches the screen.
      expect(
        events.some(
          (event) =>
            event.type === "TOOL_CALL_START" &&
            (event as unknown as { toolCallId: string }).toolCallId ===
              "call-49",
        ),
      ).toBe(true);
      expect(events.some((event) => event.type === "TOOL_CALL_RESULT")).toBe(
        false,
      );
    } finally {
      await store.close();
      ɵGLOBAL_STORE.clear();
    }
  });

  test("a running thread gets its run so far joined, then the rest live", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const threadId = await seed(store, 10, 50);
      ɵGLOBAL_STORE.clear();
      const runner = new PostgresAgentRunner(store);
      await runner.hydrate(threadId);
      // The runtime's live run: a subject that replays the run so far to each subscriber.
      const live = new ReplaySubject<BaseEvent>(Number.POSITIVE_INFINITY);
      const { events: soFar } = turn(threadId, 99, 3000, false);
      for (const event of soFar.slice(0, -1)) live.next(event as BaseEvent);
      const state = ɵGLOBAL_STORE.peek(threadId) as unknown as {
        isRunning: boolean;
        subject: ReplaySubject<BaseEvent>;
      };
      state.isRunning = true;
      state.subject = live;

      const seen: BaseEvent[] = [];
      let completed = false;
      runner.connect({ threadId, ownerId: "owner" }).subscribe({
        next: (event) => seen.push(event),
        complete: () => {
          completed = true;
        },
      });
      // Wait for the hydrate promise to settle.
      await Bun.sleep(50);
      expect(seen.length).toBeLessThan(15);
      expect(
        seen.filter((event) => event.type === "REASONING_MESSAGE_CONTENT"),
      ).toHaveLength(1);
      expect(seen.filter((event) => event.type === "RUN_STARTED")).toHaveLength(
        1,
      );

      live.next({
        type: "TEXT_MESSAGE_CONTENT",
        messageId: "a-99",
        delta: "ao vivo",
      } as unknown as BaseEvent);
      live.complete();
      expect(seen.at(-1)).toMatchObject({ delta: "ao vivo" });
      expect(completed).toBe(true);
    } finally {
      await store.close();
      ɵGLOBAL_STORE.clear();
    }
  });

  test("a turn sent from the newest pages runs with the whole conversation", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      // 30 stored turns: 60 messages. The screen holds only the last 4, as after opening one page.
      const threadId = await seed(store, 30, 3);
      ɵGLOBAL_STORE.clear();
      const runner = new PostgresAgentRunner(store);
      const heard: Message[][] = [];
      class Listening extends AbstractAgent {
        constructor() {
          super({ agentId: "a" });
        }
        run(input: RunAgentInput): Observable<BaseEvent> {
          heard.push(input.messages);
          return of(
            {
              type: EventType.RUN_STARTED,
              threadId: input.threadId,
              runId: input.runId,
            },
            {
              type: EventType.RUN_FINISHED,
              threadId: input.threadId,
              runId: input.runId,
            },
          ) as Observable<BaseEvent>;
        }
      }
      const agent = new Listening();
      const screen = [
        { id: "q-28", role: "user", content: "pergunta 28" },
        { id: "a-28", role: "assistant", content: "resposta 28" },
        { id: "q-29", role: "user", content: "pergunta 29" },
        { id: "a-29", role: "assistant", content: "resposta 29" },
        { id: "q-novo", role: "user", content: "e agora?" },
      ] as Message[];
      agent.setMessages(screen);
      const runId = `r-novo-${randomUUID()}`;
      await firstValueFrom(
        runner
          .run({
            threadId,
            agent,
            ownerId: "owner",
            input: {
              threadId,
              runId,
              messages: screen,
              tools: [],
              context: [],
              state: {},
              forwardedProps: {},
            },
          } as never)
          .pipe(toArray()),
      );
      expect(heard).toHaveLength(1);
      const ids = (heard[0] ?? []).map((message) => message.id);
      // Everything stored before the screen's first message, then the screen's own, in order.
      expect(ids).toHaveLength(61);
      expect(ids.slice(0, 2)).toEqual(["q-0", "a-0"]);
      expect(ids.slice(-5)).toEqual(screen.map((message) => message.id));
    } finally {
      await store.close();
      ɵGLOBAL_STORE.clear();
    }
  });

  test("a stop reaches the other connection before the agent ends (#706)", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const threadId = await seed(store, 2, 2);
      ɵGLOBAL_STORE.clear();
      const runner = new PostgresAgentRunner(store);
      await runner.hydrate(threadId);

      const runId = `r-stop-${randomUUID()}`;
      const live = new ReplaySubject<BaseEvent>(Number.POSITIVE_INFINITY);
      live.next({
        type: EventType.RUN_STARTED,
        threadId,
        runId,
      } as BaseEvent);
      const state = ɵGLOBAL_STORE.peek(threadId) as unknown as {
        agent: { abortRun: () => void };
        currentRunId: string;
        isRunning: boolean;
        stopRequested: boolean;
        subject: ReplaySubject<BaseEvent>;
      };
      state.agent = { abortRun: () => {} };
      state.currentRunId = runId;
      state.isRunning = true;
      state.stopRequested = false;
      state.subject = live;
      await store.saveRun({
        runId,
        threadId,
        agentId: "a",
        parentRunId: null,
        events: [],
        messages: [],
        createdAt: Date.now(),
        status: "running",
      });

      const seen: BaseEvent[] = [];
      let completed = false;
      runner.connect({ threadId, ownerId: "owner" }).subscribe({
        next: (event) => seen.push(event),
        complete: () => {
          completed = true;
        },
      });
      for (
        let i = 0;
        i < 50 && !seen.some((e) => e.type === "RUN_STARTED");
        i++
      )
        await Bun.sleep(10);
      expect(seen.some((e) => e.type === "RUN_STARTED")).toBe(true);

      const started = Date.now();
      const stopped = await runner.stop({ threadId, ownerId: "owner", runId });
      for (let i = 0; i < 150 && !completed; i++) await Bun.sleep(10);
      expect(stopped).toBe(true);
      expect(completed).toBe(true);
      expect(Date.now() - started).toBeLessThan(1_500);
      expect(
        seen.find(
          (event) =>
            event.type === EventType.RUN_ERROR &&
            (event as unknown as { code?: string }).code === "STOPPED",
        ),
      ).toBeTruthy();
      // The synthetic connect event must not turn a stopped run's journal into "done".
      expect(await store.runStatus(runId)).toBe("running");
    } finally {
      await store.close();
      ɵGLOBAL_STORE.clear();
    }
  });

  test("another owner gets nothing", async () => {
    const store = new LocalIntelligence(databaseUrl as string, {
      expireLocksAtBoot: false,
    });
    try {
      await store.ready();
      const threadId = await seed(store, 3, 5);
      ɵGLOBAL_STORE.clear();
      const runner = new PostgresAgentRunner(store);
      await runner.hydrate(threadId);
      const events = await firstValueFrom(
        runner.connect({ threadId, ownerId: "someone-else" }).pipe(toArray()),
      );
      expect(events).toEqual([]);
    } finally {
      await store.close();
      ɵGLOBAL_STORE.clear();
    }
  });
});
