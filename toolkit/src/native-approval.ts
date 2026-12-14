import { AsyncLocalStorage } from "node:async_hooks";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  Middleware,
  type RunAgentInput,
} from "@ag-ui/client";
import { Observable, type Subscription } from "rxjs";
import { withApprovalContext } from "./continuation";
import {
  HeadlessToolSuspension,
  OPENBOT_WAITING_METADATA,
} from "./headless-tools";
import type { AuditInitiator } from "./initiator";

export { OPENBOT_WAITING_METADATA };

type NativeRun = {
  input: RunAgentInput;
  messages: Message[];
  state: unknown;
  waiting?: HeadlessToolSuspension;
  pending: Set<Promise<unknown>>;
  /**
   * What each call that ran came back with, by its id. A call in the step of one that waits is
   * started beside it and finishes while the run is stopping, after the provider's stream that would
   * have carried its result is gone; see `suspend`.
   */
  results: Map<string, unknown>;
  /**
   * The calls that a suspension has already released from their wait for AG-UI. They started
   * before the run stopped and still have to finish, so they run even though `waiting` is set.
   */
  released: Set<string>;
  abort(): void;
  waitForCall(id: string): Promise<void>;
  /** One anonymous event while a server-side tool runs, so a silent tool is not read as a stall. */
  keepAlive(toolCallId: string): void;
  /** `caller` is the suspended call itself, which cannot be waited for from inside it. */
  suspend(
    error: HeadlessToolSuspension,
    caller?: Promise<unknown>,
  ): Promise<void>;
};

/**
 * How often a server-side tool says it is still running (#576).
 *
 * The stream of a built-in Bot carries the model's events; while a tool executes there are none.
 * The deployment's stall watchdog (`AGENT_STALL_TIMEOUT_MS`) is right to end a Bot that went quiet,
 * but a folder operation waiting on the person's Mac is not quiet: it is a known wait. A heartbeat
 * far below the watchdog's window keeps the stream alive without inventing a result, and the tool's
 * own timeout still ends it with a sentence the model can act on.
 */
export const NATIVE_TOOL_KEEPALIVE_MS = 10_000;
const nativeRuns = new AsyncLocalStorage<NativeRun>();

/**
 * The run a built-in Bot's tools belong to, held by the agent that runs them.
 *
 * THE SCOPE DOES NOT SURVIVE THE MODEL'S STREAM ON BUN. The AI SDK runs a step's tools when the
 * provider's stream ends, from the provider's `flush`, and Bun calls a stream's `flush` with no
 * async context when the end of a fetched body arrives on its own, after the last event: the way a
 * real provider closes its connection a moment after it has finished. So every native tool call in a
 * real conversation ran with no run in scope, and so with no approval context: the gate had no
 * conversation to ask in, and a send to other people was refused outright as "not part of a run
 * that can ask". A fake model that closes its body with its last event keeps the scope, which is how
 * this went unseen.
 *
 * SO THE RUN IS CARRIED BY THE TOOL, NOT LOOKED UP. An agent holds one of these, wraps each of its
 * tools with {@link withinNativeRun}, and hands it to {@link nativeApprovalRun}, which puts the run
 * in it when the run starts. A tool then re-enters exactly that run, however the call reached it.
 * An agent runs one run at a time (a built-in agent refuses a second while one is open), so the run
 * a tool finds is the one that called it by construction. Looking the run up by the call's id
 * instead matched across every person's open runs, and call ids are not unique: two runs numbering
 * their calls alike could fail a call, or ask in another person's conversation.
 */
export type NativeRunScope = { run?: NativeRun };
export const nativeRunScope = (): NativeRunScope => ({});

/** A tool's execute, re-entering the run its agent is in when it is called. */
export function withinNativeRun<A extends unknown[], R>(
  scope: NativeRunScope,
  execute: (...args: A) => R,
): (...args: A) => R {
  return (...args) => {
    const run = scope.run;
    // Only the agent's own run calls its tools, so a call with none has no conversation to ask in.
    if (!run)
      throw new Error(
        "This tool call is not part of a conversation, so it was not run.",
      );
    return nativeRuns.run(run, () => execute(...args));
  };
}

export async function executeNativeApprovalTool<T>(
  name: string,
  args: unknown,
  toolCallId: string | undefined,
  initiator: AuditInitiator | undefined,
  execute: () => Promise<T>,
): Promise<T> {
  const run = nativeRuns.getStore();
  if (!run || !toolCallId) return execute();
  if (run.waiting && !run.released.has(toolCallId)) throw run.waiting;
  /*
   * THE WHOLE CALL IS PENDING, FROM ITS WAIT FOR AG-UI TO ITS RESULT. A step starts its calls
   * together; one of them suspends while a sibling is still waiting for its AG-UI capture. If only
   * the execution were pending, `suspend` would see nothing to wait for, end the run, and the
   * sibling would never answer: its call stays open and its result never reaches the conversation.
   * Registered before the wait, so a stop sees a call that has already started.
   */
  let call: Promise<T> | undefined;
  call = (async (): Promise<T> => {
    await run.waitForCall(toolCallId);
    if (run.waiting && !run.released.has(toolCallId)) throw run.waiting;
    const callMessage = run.messages.find(
      (message) =>
        message.role === "assistant" &&
        message.toolCalls?.some((call) => call.id === toolCallId),
    );
    if (!callMessage)
      throw new Error(
        "The native tool call was not captured in its AG-UI conversation.",
      );
    const continuation = {
      runId: run.input.runId,
      threadId: run.input.threadId,
      toolCallId,
      toolName: name,
      args,
      messages: run.messages,
      state: run.state,
      context: run.input.context,
      forwardedProps: run.input.forwardedProps,
      initiator,
    };
    const pending = Promise.resolve().then(() =>
      withApprovalContext(continuation, execute),
    );
    /*
     * A SERVER TOOL THAT TAKES MINUTES IS NOT A STALL (#576). The run's stream is silent while the
     * model waits for the tool, and the stall watchdog would end the turn for a Bot that was working.
     * One anonymous event per keepalive window is enough for the stream to stay alive; it carries no
     * result and the app ignores it.
     */
    const keepAlive = setInterval(
      () => run.keepAlive(toolCallId),
      NATIVE_TOOL_KEEPALIVE_MS,
    );
    keepAlive.unref?.();
    try {
      const result = await pending;
      run.results.set(toolCallId, result);
      return result;
    } catch (error) {
      if (error instanceof HeadlessToolSuspension && !run.waiting) {
        run.waiting = error;
        await run.suspend(error, call);
      }
      throw error;
    } finally {
      clearInterval(keepAlive);
    }
  })();
  run.pending.add(call);
  try {
    return await call;
  } finally {
    run.pending.delete(call);
  }
}

class NativeStream extends AbstractAgent {
  constructor(
    private readonly source: () => Observable<BaseEvent>,
    input: RunAgentInput,
  ) {
    super({ initialMessages: input.messages, initialState: input.state });
  }
  run() {
    return this.source();
  }
}
class NativeApprovalMiddleware extends Middleware {
  constructor(private readonly scope?: NativeRunScope) {
    super();
  }
  run(input: RunAgentInput, next: AbstractAgent) {
    return new Observable<BaseEvent>((subscriber) => {
      let subscription: Subscription | undefined;
      const captured = new Set<string>();
      /** The calls whose start, but not yet whose end, has gone out in this run. */
      const started = new Set<string>();
      /** The calls whose result has already gone out in this run. */
      const answered = new Set<string>();
      const awaiting = new Map<
        string,
        {
          resolve(): void;
          reject(error: Error): void;
          timer: ReturnType<typeof setTimeout>;
        }
      >();
      const run: NativeRun = {
        input,
        messages: input.messages,
        state: input.state,
        pending: new Set(),
        results: new Map(),
        released: new Set(),
        abort: () => subscriber.complete(),
        keepAlive(toolCallId) {
          if (subscriber.closed || run.waiting) return;
          subscriber.next({
            type: EventType.CUSTOM,
            name: "openbot.tool.pending",
            value: { toolCallId },
          } as BaseEvent);
        },
        waitForCall(id) {
          if (captured.has(id)) return Promise.resolve();
          return new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              awaiting.delete(id);
              reject(
                new Error(
                  "The native tool call was not emitted through AG-UI.",
                ),
              );
            }, 2_000);
            awaiting.set(id, { resolve, reject, timer });
          });
        },
        async suspend(error, caller) {
          // Stop the provider, then let every call it already started settle before ending the run.
          // Unsubscribing alone cannot cancel a database transaction: another call may still be
          // opening an approval. A subagent withdraws those requests after this terminal event.
          subscription?.unsubscribe();
          /*
           * CLOSE WHAT THE STOPPED STREAM LEFT OPEN. A call whose start went out but whose end had
           * not been read yet stays active in AG-UI's event checker, which then refuses the
           * RUN_FINISHED that ends the interruption: "Cannot send 'RUN_FINISHED' while tool calls
           * are still active" (#616). The call's arguments were complete enough for the model to
           * start it, so its end is sent here; the result follows once the call settles.
           */
          for (const toolCallId of started) {
            if (captured.has(toolCallId)) continue;
            captured.add(toolCallId);
            subscriber.next({
              type: EventType.TOOL_CALL_END,
              toolCallId,
            } as BaseEvent);
          }
          started.clear();
          /*
           * A CALL STILL WAITING FOR ITS CAPTURE HAS ALREADY STARTED. Its end will never come now,
           * so it is released here and runs with the rest of the step; `released` lets it past the
           * `waiting` check that refuses calls from a next step.
           */
          for (const toolCallId of awaiting.keys())
            run.released.add(toolCallId);
          for (const pending of awaiting.values()) {
            clearTimeout(pending.timer);
            pending.resolve();
          }
          awaiting.clear();
          await Promise.allSettled(
            [...run.pending].filter((pending) => pending !== caller),
          );
          if (subscriber.closed) return;
          /*
           * A CALL THAT RAN IS ANSWERED WITH WHAT IT DID. The AI SDK starts a step's calls together,
           * so one allowed beside the call that waits has reached the app by now, and its result
           * would have come back on the stream this stopped. Left out, the turn picked up after the
           * person decides answered it "Not run", and the Bot did it a second time: a sheet's tabs
           * added twice. Sent as the provider's stream sends a result, so the thread keeps it and
           * the picked-up turn answers with it (`notRunBeside` in run-turn.ts).
           */
          for (const [toolCallId, result] of run.results) {
            if (answered.has(toolCallId)) continue;
            answered.add(toolCallId);
            subscriber.next({
              type: EventType.TOOL_CALL_RESULT,
              role: "tool",
              messageId: crypto.randomUUID(),
              toolCallId,
              content: serializedResult(result),
            } as BaseEvent);
          }
          subscriber.next({
            type: EventType.CUSTOM,
            name: "openbot.headless.waiting",
            value: { ...error.waiting, message: error.message },
          });
          subscriber.next({
            type: EventType.RUN_FINISHED,
            runId: input.runId,
            threadId: input.threadId,
            outcome: {
              type: "interrupt",
              interrupts: [
                {
                  id: String(
                    error.waiting.continuation &&
                      typeof error.waiting.continuation === "object" &&
                      "toolCallId" in error.waiting.continuation
                      ? error.waiting.continuation.toolCallId
                      : (error.waiting.requestId ?? "approval"),
                  ),
                  reason: "human_input",
                  message: error.message,
                  // Also on the interrupt: a run relayed through Intelligence arrives without the
                  // CUSTOM event above, and the interrupt is what a headless turn still sees.
                  metadata: {
                    [OPENBOT_WAITING_METADATA]: {
                      ...error.waiting,
                      message: error.message,
                    },
                  },
                },
              ],
            },
          });
          subscriber.complete();
        },
      };
      // Kept after the run ends: a call still arriving belongs to it, and finds it waiting or done.
      if (this.scope) this.scope.run = run;
      subscription = nativeRuns.run(run, () =>
        this.runNextWithState(input, next).subscribe({
          next({ event, messages, state }) {
            run.messages = messages;
            run.state = state;
            if (!run.waiting) {
              subscriber.next(event);
              if (
                event.type === EventType.TOOL_CALL_START &&
                typeof event.toolCallId === "string"
              )
                started.add(event.toolCallId);
              if (
                event.type === EventType.TOOL_CALL_RESULT &&
                typeof event.toolCallId === "string"
              )
                answered.add(event.toolCallId);
            }
            if (
              event.type === EventType.TOOL_CALL_END &&
              typeof event.toolCallId === "string"
            ) {
              started.delete(event.toolCallId);
              captured.add(event.toolCallId);
              const pending = awaiting.get(event.toolCallId);
              if (pending) {
                clearTimeout(pending.timer);
                awaiting.delete(event.toolCallId);
                pending.resolve();
              }
            }
          },
          error: (error) => subscriber.error(error),
          complete: () => subscriber.complete(),
        }),
      );
      return () => {
        subscription?.unsubscribe();
        for (const pending of awaiting.values()) {
          clearTimeout(pending.timer);
          pending.reject(new Error("The native tool run was stopped."));
        }
        awaiting.clear();
      };
    });
  }
}
/** A tool's result as the built-in agent puts it on the stream: as JSON. */
function serializedResult(result: unknown): string {
  try {
    return JSON.stringify(result) ?? "null";
  } catch {
    return "[Unserializable tool result]";
  }
}

export function nativeApprovalRun(
  input: RunAgentInput,
  source: () => Observable<BaseEvent>,
  /** Where this run is put for the agent's tools to find. See {@link NativeRunScope}. */
  scope?: NativeRunScope,
) {
  return new NativeApprovalMiddleware(scope).run(
    input,
    new NativeStream(source, input),
  );
}
