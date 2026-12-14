/**
 * The open CopilotKit runner, made durable in PostgreSQL.
 *
 * `InMemoryAgentRunner` already streams, replays and refuses a second concurrent run on one thread.
 * This subclass keeps that live behaviour and adds three things:
 *
 *  1. every finished run's compacted AG-UI events and message snapshot go to `local_thread_run`;
 *  2. a thread missing from this process (first load, restart, eviction) is rehydrated from
 *     PostgreSQL before it is read, connected to or run;
 *  3. thread ownership is checked against the database, so a restart does not lose who a thread
 *     belongs to.
 *
 * `clearThreads` is deliberately a no-op: durable history is not wiped by a page load.
 *
 * Adapted from jvkassi/synelia-bot (MIT).
 */

import {
  type BaseEvent,
  compactEvents,
  EventType,
  type Message,
} from "@ag-ui/client";
import {
  type AgentRunnerConnectRequest,
  type AgentRunnerRunRequest,
  type AgentRunnerStopRequest,
  InMemoryAgentRunner,
  ThreadAccessDeniedError,
  ɵGLOBAL_STORE,
} from "@copilotkit/runtime/v2";
import type { DeliveredFilePart } from "@openbot/shared/delivered-file";
import {
  type AssistantMessagePhase,
  messagePhaseSignal,
  withMessagePhases,
} from "@openbot/shared/interim-progress";
import type { SkillRevisedPart } from "@openbot/shared/skill-revised";
import { defer, from, mergeMap, Observable, of, switchMap, tap } from "rxjs";
import { type DeliveredParts, withDeliveredParts } from "../files/parts";
import {
  type SkillRevisionParts,
  withSkillRevisionParts,
} from "../plugins/skill-revision-parts";
import {
  createEventRedactor,
  NO_REDACTION,
  type Redactor,
  redactMessages,
  type SecretRedaction,
} from "../secrets/redact";
import type {
  LocalIntelligence,
  LocalThreadSummary,
} from "./local-intelligence";
import { compactReasoningDeltas } from "./reasoning-compaction";
import { withEarlierHistory } from "./thread-history-fill";

type HistoricRun = {
  threadId: string;
  runId: string;
  agentId: string;
  parentRunId?: string | null;
  events: BaseEvent[];
  messages: Message[];
  createdAt?: number;
};

type GlobalStore = {
  peek(threadId: string):
    | {
        historicRuns: HistoricRun[];
        messagesSnapshot: Message[];
        isRunning?: boolean;
      }
    | undefined;
  getOrCreate(threadId: string, ownerId?: string): unknown;
  appendRun(threadId: string, writer: unknown, run: HistoricRun): void;
};

const SERVER_OWNER = "local-server";

/**
 * The messages a finished run is written with: the thread's snapshot, with the `file` parts it
 * delivered put on the turn that produced them.
 *
 * ONE FUNCTION ON PURPOSE. The live screen reads `agent.messages` and a reload reads the stored row,
 * and the two agreeing is the whole of `F1c`: a test that rebuilt this decision itself would pass
 * with the writer broken, which is exactly the shape of the bug it exists to catch.
 */
export function journaledMessages(input: {
  /** The run's own snapshot, when the live store still holds it. */
  snapshot: readonly Message[];
  /** What the run was given, when it does not. */
  input: readonly Message[];
  delivered: readonly DeliveredFilePart[];
  /** The skills this run revised (`SKILL-AUTO`); absent is a run that revised none. */
  revised?: readonly (
    | SkillRevisedPart
    | import("@openbot/shared/delegated-routine").DelegatedRoutinePart
  )[];
  phases?: ReadonlyMap<string, AssistantMessagePhase>;
}): Message[] {
  const messages = input.snapshot.length > 0 ? input.snapshot : input.input;
  // The parts are appended to a turn the journal already holds; a Message is unchanged otherwise,
  // so the cast says what the merge keeps rather than inventing a conversion.
  const withFiles = withDeliveredParts(messages, input.delivered) as Message[];
  const withRevisions = withSkillRevisionParts(
    withFiles,
    input.revised ?? [],
  ) as Message[];
  return input.phases
    ? withMessagePhases(withRevisions, input.phases)
    : withRevisions;
}

const isThreadAlreadyRunning = (error: unknown) =>
  error instanceof Error &&
  ((error as { code?: unknown }).code === "THREAD_ALREADY_RUNNING" ||
    error.message === "Thread already running");

/** What a refused concurrent run streams: a terminal event the client can branch on. */
function threadBusyEvents(request: AgentRunnerRunRequest): BaseEvent[] {
  return [
    {
      type: "RUN_STARTED",
      threadId: request.threadId,
      runId: request.input.runId,
    } as BaseEvent,
    {
      type: "RUN_ERROR",
      threadId: request.threadId,
      runId: request.input.runId,
      message: "Thread already running",
      code: "THREAD_ALREADY_RUNNING",
    } as BaseEvent,
  ];
}

/** Tool messages in a snapshot that this run has not seen yet. */
export function newToolMessageIds(
  messages: readonly unknown[],
  seen: ReadonlySet<string>,
): string[] {
  const ids: string[] = [];
  const found = new Set(seen);
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const row = message as { id?: unknown; role?: unknown };
    if (
      row.role === "tool" &&
      typeof row.id === "string" &&
      row.id.length > 0 &&
      !found.has(row.id)
    ) {
      found.add(row.id);
      ids.push(row.id);
    }
  }
  return ids;
}

/** Stamp the new tool rows of a snapshot; exported for the clock regression test. */
export async function recordToolSnapshotTimes(
  store: Pick<LocalIntelligence, "hasStoredMessage" | "recordMessageTimes">,
  threadId: string,
  messages: readonly unknown[],
  seen: Set<string>,
  runId: string,
): Promise<void> {
  for (const messageId of newToolMessageIds(messages, seen)) {
    seen.add(messageId);
    if (await store.hasStoredMessage(threadId, messageId, runId)) continue;
    await store.recordMessageTimes({
      threadId,
      messages: [{ id: messageId }],
      at: Date.now(),
      source: "agent",
    });
  }
}

export class PostgresAgentRunner extends InMemoryAgentRunner {
  readonly #store: LocalIntelligence;
  readonly #hydrated = new Map<string, Promise<void>>();
  readonly #index = new Map<string, LocalThreadSummary>();
  /** Owners known to this process, for the runtime's synchronous accessibility check. */
  readonly #owners = new Map<string, string>();
  readonly #global = ɵGLOBAL_STORE as unknown as GlobalStore;

  readonly #delivered: DeliveredParts | undefined;
  readonly #revised: SkillRevisionParts | undefined;
  readonly #onBusy:
    | ((input: { threadId: string; busy: boolean; ownerId?: string }) => void)
    | undefined;
  /** The values this deployment must keep out of streams, journals and snapshots (#725). */
  readonly #redaction: Pick<SecretRedaction, "for"> | undefined;

  constructor(
    store: LocalIntelligence,
    options: {
      maxThreads?: number;
      maxRunsPerThread?: number;
      /** The runtime's busy signal, so a channel read can say a run is going (#706). */
      onBusy?: (input: {
        threadId: string;
        busy: boolean;
        ownerId?: string;
      }) => void;
      /**
       * The `file` parts runs delivered while this thread's turn was running. Absent keeps the
       * journal as it was: the files stay readable and unannounced, which is the state this was
       * added to end.
       */
      delivered?: DeliveredParts;
      /**
       * The `skill_revised` parts this thread's run wrote (`SKILL-AUTO`). Absent leaves revisions
       * recorded in their own store and unannounced in the conversation.
       */
      revised?: SkillRevisionParts;
      /**
       * Saved secrets masked in everything this runner streams or journals (#725). Absent leaves
       * the text exactly as it came, which is what the older tests and a deployment without a vault
       * expect.
       */
      redaction?: Pick<SecretRedaction, "for">;
    } = {},
  ) {
    super({
      maxThreads: options.maxThreads ?? 500,
      maxRunsPerThread: options.maxRunsPerThread ?? 200,
    });
    this.#store = store;
    this.#delivered = options.delivered;
    this.#revised = options.revised;
    this.#onBusy = options.onBusy;
    this.#redaction = options.redaction;
    store.onThreadChange((change) => this.applyThreadChange(change));
  }

  /** A redactor for this (person, Bot), or the pass-through when the deployment holds no vault. */
  async #redactorFor(owner: string, agentId: string): Promise<Redactor> {
    return this.#redaction ? this.#redaction.for(owner, agentId) : NO_REDACTION;
  }

  applyThreadChange(
    change:
      | { kind: "updated"; thread: LocalThreadSummary }
      | { kind: "deleted"; threadId: string },
  ): void {
    if (change.kind === "deleted") {
      this.#index.delete(change.threadId);
      this.#owners.delete(change.threadId);
    } else {
      this.#index.set(change.thread.id, change.thread);
      this.#owners.set(change.thread.id, change.thread.createdById);
    }
  }

  indexed(threadId: string): LocalThreadSummary | undefined {
    return this.#index.get(threadId);
  }

  /** Load the thread index at boot. Failure is logged, not fatal. */
  async warm(): Promise<void> {
    try {
      for (const thread of await this.#store.listAllThreads()) {
        this.#index.set(thread.id, thread);
        this.#owners.set(thread.id, thread.createdById);
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "local-runner-warm-failed",
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  /** Restore journal-only notices stripped by the runtime's message serializer. */
  async restoreDelegatedNotices(
    threadId: string,
    messages: unknown[],
  ): Promise<unknown[]> {
    const runs = await this.#store.loadRuns(threadId);
    const byId = new Map<string, unknown>();
    for (const run of runs)
      for (const item of run.messages as Array<Record<string, unknown>>) {
        if (
          typeof item.id === "string" &&
          Array.isArray(item.delegatedRoutines)
        )
          byId.set(item.id, item.delegatedRoutines);
      }
    return messages.map((item) => {
      if (!item || typeof item !== "object") return item;
      const message = item as Record<string, unknown>;
      const notices =
        typeof message.id === "string" ? byId.get(message.id) : undefined;
      return notices ? { ...message, delegatedRoutines: notices } : item;
    });
  }

  /** Make sure a thread's history is in the process-wide live store. */
  hydrate(threadId: string): Promise<void> {
    const existing = this.#hydrated.get(threadId);
    if (existing) return existing;
    const loading = (async () => {
      const inMemory = this.#global.peek(threadId);
      // A run in flight must not be replaced by the `running` row this same runner just wrote.
      if (inMemory?.isRunning || (inMemory?.historicRuns.length ?? 0) > 0)
        return;
      const runs = await this.#store.loadRuns(threadId, {
        latestMessagesOnly: true,
      });
      if (runs.length === 0) return;
      const owner = await this.#store.ownerOf(threadId);
      if (owner !== undefined) this.#owners.set(threadId, owner);
      /*
       * A ROW LOADED FROM DISK IS TEXT ABOUT TO BE SHOWN (#725). Rows written before this
       * deployment masked secrets, and any path that stored one outside the runner, are cleaned on
       * the way into the live store; the model's next input reads this store too.
       */
      const redactor = owner
        ? await this.#redactorFor(
            owner,
            runs[runs.length - 1]?.agentId ?? "default",
          )
        : NO_REDACTION;
      const writer = this.#global.getOrCreate(threadId, owner ?? SERVER_OWNER);
      const last = runs.length - 1;
      runs.forEach((run, position) => {
        const eventRedactor = createEventRedactor(redactor);
        const events = (run.events as BaseEvent[]).flatMap((event) =>
          eventRedactor.redact(event),
        );
        this.#global.appendRun(threadId, writer, {
          threadId,
          runId: run.runId,
          agentId: run.agentId,
          parentRunId: run.parentRunId,
          events,
          // The live store keeps one snapshot per thread; only the latest is needed.
          messages:
            position === last
              ? redactMessages(run.messages as Message[], redactor)
              : [],
          createdAt: run.createdAt,
        });
      });
    })();
    // Keep only a load in flight. A resolved promise held here would make a thread evicted from
    // the live store look hydrated for ever, so the next read would never reload it.
    const tracked = loading.finally(() => {
      if (this.#hydrated.get(threadId) === tracked)
        this.#hydrated.delete(threadId);
    });
    this.#hydrated.set(threadId, tracked);
    return tracked;
  }

  override isThreadAccessible(
    threadId: string,
    scope: { ownerId: string },
  ): boolean {
    const owner = this.#owners.get(threadId);
    if (owner !== undefined) return owner === scope.ownerId;
    return super.isThreadAccessible(threadId, scope);
  }

  async #prepare(
    threadId: string,
    ownerId?: string,
    agentId = "default",
  ): Promise<string> {
    const existing = await this.#store.ownerOf(threadId);
    if (existing !== undefined && ownerId !== undefined && existing !== ownerId)
      throw new ThreadAccessDeniedError();
    let owner = existing ?? ownerId ?? SERVER_OWNER;
    if (existing === undefined) {
      const { thread } = await this.#store.getOrCreateThread({
        threadId,
        userId: owner,
        agentId,
      });
      owner = thread.createdById;
      this.#index.set(thread.id, thread);
      this.#owners.set(thread.id, thread.createdById);
    }
    await this.hydrate(threadId);
    return owner;
  }

  /**
   * The people's side of the clock (#490): the last message the request carries, which is the one
   * that started this run, is stamped when the runner receives it. The write is deliberately not
   * awaited: a missing clock must never fail or delay a turn. `recordMessageTimes` is once-only, so
   * replaying the history cannot move an old time.
   */
  #recordInputTimes(request: AgentRunnerRunRequest, at: number): void {
    const last = [...request.input.messages]
      .reverse()
      .find(
        (message) =>
          (message as { role?: unknown }).role === "user" &&
          typeof (message as { id?: unknown }).id === "string",
      );
    if (!last) return;
    const messageId = (last as { id: string }).id;
    /*
     * A reopened conversation sends its whole history. Only a message the journal does not already
     * hold is new; stamping the last user turn unconditionally would give a days-old message the
     * time of whatever routine or approval woke the thread (#490).
     */
    void this.#store
      // The run's own start snapshot carries this message; the history before the run is the
      // question. See `hasStoredMessage`.
      .hasStoredMessage(request.threadId, messageId, request.input.runId)
      .then((known) => {
        if (known) return;
        return this.#store.recordMessageTimes({
          threadId: request.threadId,
          messages: [last],
          at,
          source: "person",
        });
      })
      .catch((error: unknown) =>
        console.error(
          JSON.stringify({
            type: "thread-message-time-failed",
            threadId: request.threadId,
            source: "person",
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
      );
  }

  /**
   * The agent's side of the clock (#490): the first event in this run that names a response message
   * is when the server saw that message begin.
   *
   * The set is per run and deliberately not a type filter: agents stream text as start/content/end,
   * as chunks, or as tool calls attributed to a parent message, and whichever arrives first is the
   * right clock. It is also what keeps a token-by-token stream from attempting one insert per token;
   * the database's `ON CONFLICT DO NOTHING` then handles a replayed run, and a failure is logged and
   * dropped because the turn cannot depend on the clock.
   */
  #recordEventTime(
    threadId: string,
    event: BaseEvent,
    seen: Set<string>,
  ): void {
    const named = event as {
      messageId?: unknown;
      parentMessageId?: unknown;
      role?: unknown;
      type?: unknown;
    };
    const direct =
      typeof named.messageId === "string" && named.messageId
        ? named.messageId
        : undefined;
    const parent =
      named.type === EventType.TOOL_CALL_START &&
      typeof named.parentMessageId === "string" &&
      named.parentMessageId
        ? named.parentMessageId
        : undefined;
    const messageId = direct ?? parent;
    if (!messageId || seen.has(messageId)) return;
    seen.add(messageId);
    void this.#store
      .recordMessageTimes({
        threadId,
        messages: [{ id: messageId }],
        at: Date.now(),
        source: named.role === "user" ? "person" : "agent",
      })
      .catch((error: unknown) =>
        console.error(
          JSON.stringify({
            type: "thread-message-time-failed",
            threadId,
            source: "agent",
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
      );
  }

  /**
   * Tool messages usually arrive only inside a MESSAGES_SNAPSHOT; no per-message event names them,
   * so #recordEventTime never sees them. Stamp each tool message the first time this run's snapshot
   * shows it, but only when `hasStoredMessage` says it is not history.
   */
  #recordSnapshotTimes(
    threadId: string,
    messages: readonly unknown[],
    seen: Set<string>,
    runId: string,
  ): void {
    void recordToolSnapshotTimes(
      this.#store,
      threadId,
      messages,
      seen,
      runId,
    ).catch((error: unknown) =>
      console.error(
        JSON.stringify({
          type: "thread-message-time-failed",
          threadId,
          source: "tool-snapshot",
          error: error instanceof Error ? error.message : String(error),
        }),
      ),
    );
  }

  override run(request: AgentRunnerRunRequest): Observable<BaseEvent> {
    /*
     * The server's clock for the person's message starts here, when the turn is handed to the
     * runner. Hydration below can take a moment on a cold thread; asking `Date.now()` after it would
     * make the clock the time hydration finished rather than the time the message arrived.
     */
    const receivedAt = Date.now();
    return defer(() =>
      from(
        this.#prepare(
          request.threadId,
          request.ownerId,
          request.agent.agentId ?? "default",
        ),
      ),
    ).pipe(
      switchMap((owner) => {
        const agentId = request.agent.agentId ?? "default";
        return from(this.#redactorFor(owner, agentId)).pipe(
          switchMap((redactor) => {
            const ownedRequest = this.#withStoredHistory(
              request.ownerId === undefined
                ? { ...request, ownerId: owner }
                : request,
            );
            this.#recordInputTimes(ownedRequest, receivedAt);
            // Per subscription: a replayed stream gets its own first-sighting set, while the database
            // still refuses to move a time that was already written.
            const seen = new Set<string>();
            this.#onBusy?.({
              threadId: request.threadId,
              busy: true,
              ownerId: owner,
            });
            /*
             * Each subscriber needs its own redactor: the caller and the journal consume the same
             * replay, and one redactor shared by both would see every delta twice and lose the
             * carries between them. `observe` is the one place a redacted event reaches the clock,
             * the live snapshot and the journal.
             */
            const phases = new Map<string, AssistantMessagePhase>();
            const observe = (
              event: BaseEvent,
              eventRedactor: ReturnType<typeof createEventRedactor>,
            ): BaseEvent[] => {
              const safe = eventRedactor.redact(event);
              for (const emitted of safe) {
                this.#recordEventTime(request.threadId, emitted, seen);
                if (emitted.type === EventType.CUSTOM) {
                  const phaseSignal = messagePhaseSignal(emitted);
                  if (phaseSignal) {
                    phases.set(phaseSignal.messageId, phaseSignal.phase);
                  }
                }
                if (emitted.type !== EventType.MESSAGES_SNAPSHOT) continue;
                const snapshot = emitted as { messages?: readonly Message[] };
                if (!snapshot.messages) continue;
                /*
                 * The live snapshot is what an in-process thread read answers from. The base runner
                 * appended the raw snapshot; this event is the redacted one, and the screen must not
                 * be able to read the value back between the turn ending and the journal write.
                 */
                const current = this.#global.peek(request.threadId);
                if (current) {
                  current.messagesSnapshot = withMessagePhases(
                    snapshot.messages,
                    phases,
                  );
                }
                this.#recordSnapshotTimes(
                  request.threadId,
                  snapshot.messages,
                  seen,
                  request.input.runId,
                );
              }
              return safe;
            };
            let raw: Observable<BaseEvent>;
            try {
              raw = super.run(ownedRequest);
            } catch (error) {
              if (isThreadAlreadyRunning(error))
                return of(...threadBusyEvents(request));
              this.#onBusy?.({
                threadId: request.threadId,
                busy: false,
                ownerId: owner,
              });
              throw error;
            }
            /*
             * One redactor per subscriber, not one per run: a second reader of the same replay would
             * otherwise share the carries and see every delta twice.
             */
            const stream = new Observable<BaseEvent>((subscriber) => {
              const own = createEventRedactor(redactor);
              const subscription = raw.subscribe({
                next: (event) => {
                  for (const safe of observe(event, own)) subscriber.next(safe);
                },
                error: (error) => subscriber.error(error),
                complete: () => subscriber.complete(),
              });
              return () => subscription.unsubscribe();
            });
            const runId = request.input.runId;
            // The run starts before this write, but the write is awaited before any streamed event is
            // returned. If the process dies now, the running row still has the person's question.
            const started = this.#store
              .saveRun({
                runId,
                threadId: request.threadId,
                agentId,
                parentRunId: null,
                events: [],
                messages: redactMessages(request.input.messages, redactor),
                createdAt: Date.now(),
                status: "running",
                userId: owner,
              })
              .catch((error: unknown) =>
                console.error(
                  JSON.stringify({
                    type: "local-run-start-persist-failed",
                    threadId: request.threadId,
                    runId,
                    reason:
                      error instanceof Error ? error.message : String(error),
                  }),
                ),
              );
            return from(started).pipe(
              switchMap(() => {
                const persist = (status: string, events: BaseEvent[]) => {
                  const live = this.#global.peek(request.threadId);
                  const run = live?.historicRuns.find(
                    (candidate) => candidate.runId === runId,
                  );
                  /*
                   * A file a run delivered is announced on the turn that produced it, and only here:
                   * the live screen reads `agent.messages` and a reload reads this row, so the part is
                   * put on the message the journal is about to write. Cleared after the write, since a
                   * later turn must not inherit the card.
                   */
                  const delivered = this.#delivered?.of(request.threadId) ?? [];
                  const revised = this.#revised?.of(request.threadId) ?? [];
                  const messages = redactMessages(
                    journaledMessages({
                      snapshot: live?.messagesSnapshot ?? [],
                      input: request.input.messages,
                      delivered,
                      revised,
                      phases,
                    }),
                    redactor,
                  );
                  void this.#store
                    .saveRun({
                      runId,
                      threadId: request.threadId,
                      agentId,
                      parentRunId: run?.parentRunId ?? null,
                      events,
                      messages,
                      createdAt: run?.createdAt ?? Date.now(),
                      status: events.some((event) => event.type === "RUN_ERROR")
                        ? "error"
                        : status,
                      userId: owner,
                    })
                    .then(() => {
                      /*
                       * THE LIVE SNAPSHOT HAS TO CARRY THE SAME TURN THE ROW DOES (#546).
                       *
                       * The base runner appends the run before this write, with the answer it
                       * streamed and without the `file` part: that part is added here, on the
                       * journaled copy. A read after this turn — the screen's own pull, or a
                       * reload — answers from the in-memory snapshot while the thread is still
                       * there, so the card stayed in the database and never reached the screen
                       * until the process restarted. Updating the snapshot is what makes the row
                       * and the live thread the same conversation.
                       *
                       * The events are replaced by their redacted copies too: a later replay of
                       * this live store must not find the value the journal no longer has.
                       *
                       * Only while this run is still the newest one: a turn started in the meantime
                       * owns the snapshot, and writing this older array over it would drop that turn.
                       */
                      if (run) {
                        run.events = events;
                        run.messages = messages;
                      }
                      const current = this.#global.peek(request.threadId);
                      const latest =
                        current?.historicRuns[current.historicRuns.length - 1];
                      if (current && latest?.runId === runId)
                        current.messagesSnapshot = messages;
                      if (delivered.length > 0)
                        this.#delivered?.clear(request.threadId);
                      if (revised.length > 0)
                        this.#revised?.clear(request.threadId);
                    })
                    .catch((error: unknown) =>
                      console.error(
                        JSON.stringify({
                          type: "local-run-persist-failed",
                          threadId: request.threadId,
                          runId,
                          reason:
                            error instanceof Error
                              ? error.message
                              : String(error),
                        }),
                      ),
                    );
                };
                /*
                 * The live runner returns a ReplaySubject, so this second subscriber observes the run
                 * without starting the agent a second time. Its completion fires after appendRun.
                 * It reads the raw replay through its own redactor, and the array it keeps is what
                 * the journal writes.
                 */
                const journalRedactor = createEventRedactor(redactor);
                const persisted: BaseEvent[] = [];
                raw.subscribe({
                  next: (event) =>
                    persisted.push(...observe(event, journalRedactor)),
                  complete: () => {
                    persist("done", persisted);
                    this.#onBusy?.({
                      threadId: request.threadId,
                      busy: false,
                      ownerId: owner,
                    });
                  },
                  error: () => {
                    persist("error", persisted);
                    this.#onBusy?.({
                      threadId: request.threadId,
                      busy: false,
                      ownerId: owner,
                    });
                  },
                });
                return stream;
              }),
            );
          }),
        );
      }),
    );
  }

  override connect(request: AgentRunnerConnectRequest): Observable<BaseEvent> {
    return defer(() => from(this.hydrate(request.threadId))).pipe(
      tap(() => this.#compactReplay(request.threadId)),
      switchMap(() => {
        if (!this.#redaction)
          return this.#quietReplay(request) ?? super.connect(request);
        /*
         * A replay is text the screen is about to show: it goes through the same values as the live
         * stream. The owner is the thread's, not the caller's guess; the Bot is the thread's own.
         */
        return defer(async () => {
          const owner =
            request.ownerId ?? (await this.#store.ownerOf(request.threadId));
          if (!owner) return null;
          const agentId =
            this.#index.get(request.threadId)?.agentId ??
            (await this.#store.agentOf(request.threadId)) ??
            "default";
          return this.#redaction?.for(owner, agentId) ?? null;
        }).pipe(
          switchMap((redactor) => {
            const events = this.#quietReplay(request) ?? super.connect(request);
            if (!redactor) return events;
            const eventRedactor = createEventRedactor(redactor);
            return events.pipe(
              mergeMap((event) => eventRedactor.redact(event)),
            );
          }),
        );
      }),
    );
  }

  /**
   * A THREAD WITH NOTHING RUNNING REPLAYS ONLY ITS LAST RUN (05/12).
   *
   * The runtime's `connect` replays every run the thread ever had. The screen does not draw its past
   * from that replay: the transcript comes from `/messages` (`getThreadMessagesPage`) and is merged
   * in by id. What the screen needs from the join is the last run: how it ended, its answer and any
   * call it left unanswered. Replaying the rest made a long Bot thread hand the web view thousands of
   * events on every open and every re-join, and kept the app unclickable.
   *
   * With a run going or a stop pending, nothing changes: the runtime's own `connect` streams the
   * past and the live run, as it always did. The visibility rule is the runtime's (`peekVisible`).
   */
  #quietReplay(
    request: AgentRunnerConnectRequest,
  ): Observable<BaseEvent> | undefined {
    const visible = (
      this as unknown as {
        peekVisible?: (
          threadId: string,
          scope: { ownerId?: string },
        ) =>
          | {
              historicRuns: HistoricRun[];
              isRunning?: boolean;
              stopRequested?: boolean;
            }
          | undefined;
      }
    ).peekVisible?.(request.threadId, { ownerId: request.ownerId });
    if (!visible) return undefined;
    if (visible.isRunning || visible.stopRequested) {
      /*
       * A RUN GOING: ITS EVENTS SO FAR, JOINED, THEN THE REST LIVE. The live subject replays the
       * whole current run on subscribe, synchronously, delta by delta; a Bot thinking for twenty
       * minutes had twenty thousand of them. Those are gathered while the subscription replays,
       * joined like the stored runs, sent at once, and every later event passes straight through.
       */
      const live = (visible as { subject?: Observable<BaseEvent> | null })
        .subject;
      if (!live) return undefined;
      return new Observable<BaseEvent>((subscriber) => {
        const replayed: BaseEvent[] = [];
        let replaying = true;
        let ended: { failed: boolean; error?: unknown } | null = null;
        const subscription = live.subscribe({
          next: (event) => {
            if (replaying) replayed.push(event);
            else subscriber.next(event);
          },
          error: (error) => {
            if (replaying) ended = { failed: true, error };
            else subscriber.error(error);
          },
          complete: () => {
            if (replaying) ended = { failed: false };
            else subscriber.complete();
          },
        });
        replaying = false;
        for (const event of compactEvents(compactReasoningDeltas(replayed)))
          subscriber.next(event);
        const done = ended as { failed: boolean; error?: unknown } | null;
        if (done?.failed) subscriber.error(done.error);
        else if (done) subscriber.complete();
        return () => subscription.unsubscribe();
      });
    }
    const last = visible.historicRuns[visible.historicRuns.length - 1];
    if (!last) return undefined;
    return of(...compactEvents(last.events));
  }

  /**
   * THE MODEL GETS THE WHOLE CONVERSATION, WHATEVER THE SCREEN HAS LOADED (05/12).
   *
   * The screen holds the newest page of the transcript plus the last run (see `#quietReplay`), and
   * the turn it sends carries only that. The stored snapshot is the whole conversation: the messages
   * it has before the first one the screen sent are put back in front, so a long thread does not
   * reach the model cut to its last page. Only what comes before the screen's first message is added;
   * what the screen sent is kept as sent, in its order.
   */
  #withStoredHistory(request: AgentRunnerRunRequest): AgentRunnerRunRequest {
    const stored = this.#global.peek(request.threadId)?.messagesSnapshot ?? [];
    const sent = request.agent.messages as Message[];
    const merged = withEarlierHistory(stored, sent);
    if (merged === sent) return request;
    request.agent.setMessages(merged);
    return {
      ...request,
      input: { ...request.input, messages: merged },
    };
  }

  /** Runs whose replay already went through `compactReasoningDeltas`. */
  readonly #compacted = new WeakSet<HistoricRun>();

  /**
   * The replay `connect` sends is every stored run; their reasoning deltas are joined once per run
   * so reopening a long thread does not hand the screen tens of thousands of tiny events. A run still
   * streaming is not in `historicRuns` yet, so a live turn is never rewritten under its subscriber.
   */
  #compactReplay(threadId: string): void {
    const store = this.#global.peek(threadId);
    if (!store) return;
    for (const run of store.historicRuns) {
      if (this.#compacted.has(run)) continue;
      run.events = compactReasoningDeltas(run.events);
      this.#compacted.add(run);
    }
  }

  override async stop(request: AgentRunnerStopRequest) {
    /*
     * THE SECOND DEVICE MUST HEAR THE STOP FROM THIS PROCESS (05/12, #706).
     *
     * `InMemoryAgentRunner.stop` aborts the agent and waits for that run's own stream to end. A
     * model request that does not honour the abort, or a stream stuck behind it, leaves every
     * other browser watching this thread without a terminal event: its Stop stays up and its turn
     * stays "running" long after the person pressed Stop. The stop response is the fact; the live
     * replay is where the other screens hear it, so it is written there before this call returns.
     * If the agent finishes first, its own terminal event wins and there is nothing to write.
     */
    const live = this.#global.peek(request.threadId) as unknown as
      | { currentRunId?: string | null }
      | undefined;
    const stoppedRunId = request.runId ?? live?.currentRunId ?? undefined;
    // A headless turn does not carry an owner; the thread in PostgreSQL does.
    const owner =
      request.ownerId ?? (await this.#store.ownerOf(request.threadId));
    const stopped = await super.stop({
      ...request,
      ...(owner === undefined ? {} : { ownerId: owner }),
    });
    if (stopped) {
      this.#onBusy?.({
        threadId: request.threadId,
        busy: false,
        ...(owner === undefined ? {} : { ownerId: owner }),
      });
      this.#publishStopped(request.threadId, stoppedRunId);
    }
    return stopped;
  }

  /**
   * Tell every live connect subscriber that the run stopped, even when the agent's own stream has
   * not ended yet. Only the run still current under the stopped store is answered: a newer run that
   * took the thread in the meantime must not be closed by an old stop.
   */
  #publishStopped(threadId: string, runId: string | undefined): void {
    const store = this.#global.peek(threadId) as unknown as
      | {
          currentRunId?: string | null;
          stopRequested?: boolean;
          subject?: {
            next: (event: BaseEvent) => void;
            complete: () => void;
          } | null;
        }
      | undefined;
    if (!store?.stopRequested || !store.subject) return;
    const subject = store.subject;
    if (runId !== undefined && store.currentRunId !== runId) return;
    subject.next({
      type: EventType.RUN_ERROR,
      threadId,
      ...(runId === undefined ? {} : { runId }),
      message: "Run stopped by user",
      code: "STOPPED",
    } as BaseEvent);
    subject.complete();
  }

  /** Called by the wrapper before the runtime's synchronous thread read endpoints. */
  async prepareThreadRead(threadId: string): Promise<void> {
    await this.hydrate(threadId);
  }

  override listThreads(scope?: { ownerId: string }) {
    const owner = scope?.ownerId;
    return [...this.#index.values()]
      .filter(
        (thread) =>
          !thread.archived &&
          (owner === undefined || thread.createdById === owner),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((thread) => ({
        id: thread.id,
        name: thread.name,
        agentId: thread.agentId,
        organizationId: "" as const,
        createdById: thread.createdById,
        archived: false as const,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
      }));
  }

  override clearThreads(): void {
    // Durable history is not wiped by a page load.
  }
}
