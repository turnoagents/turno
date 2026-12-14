import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  Middleware,
  type RunAgentInput,
  type RunFinishedEvent,
  type Tool,
  type ToolCall,
} from "@ag-ui/client";
import { HARNESS_OWN_TOOLS } from "@openbot/shared/harness-own-tools";
import {
  UNFINISHED_TURN_EVENT,
  type UnfinishedTurnReason,
  type UnfinishedTurnReport,
  unfinishedTurnSummary,
} from "@openbot/shared/run-notices";
import { OPENBOT_WAITING_METADATA } from "@openbot/shared/waiting";
import { Observable, type Subscription } from "rxjs";
import { withApprovalContext } from "./continuation";
import { firingChecklist } from "./firing-checklist";
import { sendBackNudgeFor } from "./unkept-promise";
import type { AuditInitiator } from "./initiator";

/**
 * What a person reads when a Bot's stream ends with neither an answer nor an error.
 *
 * It used to read "Remote agent ended without a terminal event.", in red under the message: seen on
 * OpenBot Desktop when the LangGraph harness died on a provider's refusal it did not catch. The
 * harness now ends every run with an error of its own, so this is for a Bot that still does not.
 */
export const RUN_ENDED_EARLY =
  "The Bot stopped before it finished answering. Try again.";

/** Prefix for one-turn send-back user messages, never persisted in conversation snapshots (#718). */
export const SEND_BACK_ID_PREFIX = "send-back:";

/** Client tools supplied by OpenBot when the caller has no browser. */
export type HeadlessTool = {
  definition: Tool;
  /**
   * Executed when called but never offered to the model. For a tool the Bot does not hold, so a
   * call it makes anyway gets a governed refusal rather than going unanswered.
   */
  hidden?: boolean;
  /**
   * Started with the other calls of its step rather than after them. Calls are otherwise run one at
   * a time, in order, because a browser's clicks and typing depend on the page the last one left.
   */
  concurrent?: boolean;
  execute(
    args: unknown,
    context: { toolCallId: string; signal: AbortSignal },
  ): Promise<unknown>;
  /**
   * Best-effort work when the turn is over, on every exit: answered, failed, or cancelled.
   *
   * A tool that writes something for the turn — a secret's file is the one this exists for — cannot
   * wait for the next turn to remove it, because the next turn may belong to another Bot on the same
   * computer. Cleanup never replaces the turn's own outcome: a rejection here is swallowed after the
   * other tools had their turn.
   */
  cleanup?(): Promise<void> | void;
};

/** Where a suspended run's waiting details ride on its AG-UI interrupt. Shared with the browser. */
export { OPENBOT_WAITING_METADATA };

export type HeadlessWaiting = {
  kind: string;
  requestId?: string;
  /** True when the action's own rule asks on every call, so no standing answer may decide it. */
  alwaysAsks?: boolean;
  [key: string]: unknown;
};

/** A durable request remains open; continuing the Bot would invent a human answer. */
export class HeadlessToolSuspension extends Error {
  constructor(
    message: string,
    readonly waiting: HeadlessWaiting,
  ) {
    super(message);
    this.name = "HeadlessToolSuspension";
  }
}

export const MAX_TOOL_SEGMENTS = 30;

function isSendBackMessage(message: { id?: unknown }): boolean {
  return (
    typeof message.id === "string" && message.id.startsWith(SEND_BACK_ID_PREFIX)
  );
}

function stripSendBackFromEvent(event: BaseEvent): BaseEvent {
  if (event.type !== EventType.MESSAGES_SNAPSHOT) return event;
  const snapshot = event as BaseEvent & { messages?: Message[] };
  if (!Array.isArray(snapshot.messages)) return event;
  if (!snapshot.messages.some(isSendBackMessage)) return event;
  return {
    ...snapshot,
    messages: snapshot.messages.filter((m) => !isSendBackMessage(m)),
  } as BaseEvent;
}

function classifyUnfinishedReason(
  code: unknown,
  message: string,
): UnfinishedTurnReason {
  if (
    code === "AGENT_STREAM_STALLED" ||
    /\b(?:timed out|timeout|stopped responding)\b/i.test(message)
  ) {
    return "time";
  }
  if (
    code === "provider_context_too_long" ||
    /context_length_exceeded|maximum context length|context window|prompt is too long|input is too long|too many (?:input )?tokens/i.test(
      message,
    )
  ) {
    return "context";
  }
  if (
    code === "OPENBOT_STEP_LIMIT" ||
    /continuation limit was reached|step limit/i.test(message)
  ) {
    return "steps";
  }
  return "provider";
}

function latestUserGoal(messages: readonly Message[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user" || isSendBackMessage(message ?? {})) continue;
    if (typeof message.content === "string" && message.content.trim()) {
      return message.content.trim();
    }
  }
  return "finish the remaining steps of the request.";
}

/**
 * Executes AG-UI client tools inside the Intelligence run and enforces uniform unfinished-turn
 * send-backs and unfinished-turn reports across all engines (Claude Code, Codex, OpenCode,
 * LangGraph, Hermes — #718, adapted from CopilotKit/OpenBot 2cbef09a139ae1034b46f9a80c58b8e334a05a35).
 */
export class HeadlessToolsMiddleware extends Middleware {
  private readonly maxSegments: number;

  constructor(
    private readonly tools: HeadlessTool[],
    private readonly initiator?: AuditInitiator,
    options: { maxSegments?: number } = {},
  ) {
    super();
    const names = tools.map((tool) => tool.definition.name);
    if (new Set(names).size !== names.length)
      throw new Error("Headless tool names must be unique.");
    this.maxSegments = options.maxSegments ?? MAX_TOOL_SEGMENTS;
  }

  run(
    originalInput: RunAgentInput,
    next: AbstractAgent,
  ): Observable<BaseEvent> {
    return new Observable((subscriber) => {
      const controller = new AbortController();
      const tools = new Map(
        this.tools.map((tool) => [tool.definition.name, tool]),
      );
      // A browser chat offers its own computer tools; a plugin added beside them must not answer those.
      const callerOffers = new Set(
        originalInput.tools
          .map((tool) => tool.name)
          .filter((name) => !tools.has(name)),
      );
      const executed = new Set<string>();
      const completedTools: string[] = [];
      const toolNameByCallId = new Map<string, string>();
      const checklist = firingChecklist(originalInput.messages);
      let nudges = 0;
      let saidSoFar = "";
      let lastPromiseOrLeft = "";
      let subscription: Subscription | undefined;
      let started = false;
      /*
       * A pause is not an end: the turn will resume, and the file a step wrote may still be read by
       * the command that comes after the person's answer. The sweep is the backstop for that file,
       * not this turn's cleanup.
       */
      let suspended = false;
      /*
       * ONE cleanup for the whole turn, whichever way it ends. The observable's teardown also calls
       * it, so a Stop that closes the subscriber first does not leave the tool's files behind; the
       * flag makes the second call a no-op.
       */
      let cleaned = false;
      const cleanup = async () => {
        if (cleaned) return;
        cleaned = true;
        await Promise.allSettled(
          this.tools.map((tool) =>
            Promise.resolve().then(() => tool.cleanup?.()),
          ),
        );
      };

      const buildUnfinishedReport = (
        reason: UnfinishedTurnReason,
        fallbackLeft?: string,
      ): UnfinishedTurnReport => {
        const left =
          lastPromiseOrLeft.trim() ||
          fallbackLeft?.trim() ||
          latestUserGoal(originalInput.messages);
        return {
          reason,
          done: [...completedTools],
          left,
        };
      };

      const emitUnfinishedError = (
        baseEvent: BaseEvent & { code?: unknown; message?: unknown },
      ) => {
        const rawMessage =
          typeof baseEvent.message === "string"
            ? baseEvent.message
            : RUN_ENDED_EARLY;
        const reason = classifyUnfinishedReason(baseEvent.code, rawMessage);
        const hasProgress =
          completedTools.length > 0 ||
          saidSoFar.trim().length > 0 ||
          reason === "steps" ||
          reason === "time" ||
          reason === "context";
        if (!hasProgress && rawMessage === RUN_ENDED_EARLY) {
          subscriber.next(baseEvent);
          return;
        }
        const report = buildUnfinishedReport(reason);
        const summary = unfinishedTurnSummary(report);
        subscriber.next({
          type: EventType.CUSTOM,
          name: UNFINISHED_TURN_EVENT,
          value: report,
        } as BaseEvent);
        /*
         * A provider refusal is already in the person's words ("out of credit", "the Bot couldn't
         * start"): keep it whole. The custom event above still carries the summary to the app. Only
         * the harness's own stops (steps, time, context) and the no-message early end get the
         * summary appended.
         */
        const combinedMessage =
          reason === "provider" && rawMessage !== RUN_ENDED_EARLY
            ? rawMessage
            : rawMessage === RUN_ENDED_EARLY ||
                rawMessage.includes("What was done:") ||
                rawMessage.includes("O que foi feito:")
              ? rawMessage === RUN_ENDED_EARLY
                ? summary
                : rawMessage
              : `${rawMessage} (${summary})`;
        subscriber.next({
          ...baseEvent,
          type: EventType.RUN_ERROR,
          message: combinedMessage,
        } as BaseEvent);
      };

      const work = async () => {
        let request: RunAgentInput = {
          ...originalInput,
          // The checklist is already in a remote Bot's standing role; a harness can echo the
          // firing, so it stays off the message the person wrote.
          messages: originalInput.messages,
          tools: [
            ...originalInput.tools.filter((tool) => !tools.has(tool.name)),
            ...this.tools
              .filter((tool) => !tool.hidden)
              .map((tool) => tool.definition),
          ],
        };
        for (let segment = 0; segment <= this.maxSegments; segment += 1) {
          if (subscriber.closed) return;
          const historical = new Set(
            request.messages.flatMap((message) =>
              message.role === "assistant"
                ? (message.toolCalls ?? []).map((call) => call.id)
                : [],
            ),
          );
          const emitted = new Set<string>();
          const inputIds = new Set(
            request.messages.map((message) => message.id),
          );
          let messages = request.messages;
          let state = request.state;
          let terminal: RunFinishedEvent | undefined;
          let failed = false;
          let segmentText = "";
          /*
           * A provider stream can close without RUN_FINISHED: the model connection ended, a proxy
           * cut it, or the runtime gave up. One clean retry of the same request is enough to tell
           * a transient cut from a provider that keeps doing it; only the second failure becomes
           * the person's sentence. The log keeps the observed event types and whether the stream
           * completed or errored, so the routine's failure has a cause beyond the user message.
           */
          for (let attempt = 0; attempt < 2; attempt += 1) {
            emitted.clear();
            messages = request.messages;
            state = request.state;
            terminal = undefined;
            failed = false;
            segmentText = "";
            let produced = false;
            const observed: string[] = [];
            /*
             * Reasoning and step events are held until something with an effect arrives (or the
             * stream ends). A failed attempt then discards them, so the retry cannot leave a
             * half-open or duplicated reasoning message in the conversation.
             */
            const pending: BaseEvent[] = [];
            const flush = () => {
              for (const item of pending)
                subscriber.next(stripSendBackFromEvent(item));
              pending.length = 0;
            };
            await new Promise<void>((resolve, reject) => {
              subscription = this.runNextWithState(
                request,
                new InvocationTransport(next, request),
              ).subscribe({
                next: ({
                  event,
                  messages: updatedMessages,
                  state: updatedState,
                }) => {
                  observed.push(String(event.type));
                  if (observed.length > 12) observed.shift();
                  messages = updatedMessages.filter(
                    (m) => !isSendBackMessage(m),
                  );
                  state = updatedState;
                  if (
                    event.type === EventType.TEXT_MESSAGE_CONTENT ||
                    event.type === EventType.TEXT_MESSAGE_CHUNK
                  ) {
                    const delta = (event as { delta?: unknown }).delta;
                    if (typeof delta === "string") segmentText += delta;
                  }
                  if (event.type === EventType.TOOL_CALL_START) {
                    const callId = String(event.toolCallId);
                    emitted.add(callId);
                    const callName = (event as { toolCallName?: unknown })
                      .toolCallName;
                    if (typeof callName === "string")
                      toolNameByCallId.set(callId, callName);
                  }
                  if (event.type === EventType.TOOL_CALL_RESULT) {
                    const callId = String(
                      (event as { toolCallId?: unknown }).toolCallId ?? "",
                    );
                    const name = toolNameByCallId.get(callId) ?? callId;
                    if (name && !completedTools.includes(name))
                      completedTools.push(name);
                  }
                  if (event.type === EventType.MESSAGES_SNAPSHOT) {
                    for (const message of messages) {
                      if (message.role !== "assistant") continue;
                      for (const call of message.toolCalls ?? []) {
                        if (!historical.has(call.id)) {
                          emitted.add(call.id);
                          toolNameByCallId.set(call.id, call.function.name);
                        }
                      }
                    }
                  }
                  if (event.type === EventType.RUN_FINISHED) {
                    flush();
                    terminal = event as RunFinishedEvent;
                    return;
                  }
                  if (event.type === EventType.RUN_STARTED) {
                    if (started) return;
                    started = true;
                    subscriber.next(event);
                    return;
                  }
                  if (event.type === EventType.RUN_ERROR) {
                    flush();
                    failed = true;
                    console.error(
                      JSON.stringify({
                        type: "headless-tools-stream-error",
                        attempt,
                        code: event.code,
                        message: event.message,
                      }),
                    );
                    // A run that never started has no work to report: forward its own error, so
                    // the host's unreachable/refusal sentence is the one the person reads.
                    if (!started) {
                      subscriber.next(event);
                      return;
                    }
                    emitUnfinishedError(
                      event as BaseEvent & {
                        code?: unknown;
                        message?: unknown;
                      },
                    );
                    return;
                  }
                  /*
                   * White list: only events that cannot leave a half-finished action are held and
                   * retried. Anything else — tool calls, text, chunks, or a snapshot with a new
                   * message — is output already produced, so it is forwarded and the attempt may
                   * not be replayed.
                   */
                  const type = String(event.type);
                  const snapshot = event as {
                    messages?: readonly {
                      id?: unknown;
                      role?: unknown;
                      toolCalls?: readonly { id?: string }[];
                    }[];
                  };
                  const historyOnlySnapshot =
                    event.type === EventType.MESSAGES_SNAPSHOT &&
                    (snapshot.messages ?? [])
                      .filter((m) => !isSendBackMessage(m))
                      .every(
                        (message) =>
                          typeof message.id === "string" &&
                          inputIds.has(message.id) &&
                          !(message.toolCalls ?? []).some(
                            (call) => call.id && !historical.has(call.id),
                          ),
                      );
                  const safe =
                    type === EventType.RUN_STARTED ||
                    type.startsWith("STEP_") ||
                    type.startsWith("REASONING_") ||
                    type.startsWith("THINKING_") ||
                    type.startsWith("STATE_") ||
                    type === EventType.RAW ||
                    historyOnlySnapshot;
                  if (safe) {
                    pending.push(event);
                    return;
                  }
                  produced = true;
                  flush();
                  subscriber.next(stripSendBackFromEvent(event));
                },
                error: (error) => {
                  console.error(
                    JSON.stringify({
                      type: "headless-tools-stream-error",
                      attempt,
                      error:
                        error instanceof Error ? error.message : String(error),
                      observed,
                    }),
                  );
                  reject(error);
                },
                complete: resolve,
              });
            });
            if (subscriber.closed || failed) return;
            if (terminal) break;
            if (produced) {
              flush();
              console.error(
                JSON.stringify({
                  type: "headless-tools-stream-ended",
                  attempt,
                  observed,
                  reason: "not retried: stream already produced output",
                }),
              );
              break;
            }
            pending.length = 0;
            console.error(
              JSON.stringify({
                type: "headless-tools-stream-ended",
                attempt,
                observed,
                reason:
                  attempt === 0
                    ? "provider stream closed without RUN_FINISHED; retrying once"
                    : "provider stream closed without RUN_FINISHED after one retry",
              }),
            );
          }
          if (!terminal) throw new Error(RUN_ENDED_EARLY);
          if (!segmentText.trim()) {
            const lastAssistant = [...messages]
              .reverse()
              .find((m) => m.role === "assistant");
            if (lastAssistant && typeof lastAssistant.content === "string") {
              segmentText = lastAssistant.content;
            }
          }
          if (segmentText.trim()) {
            saidSoFar = `${saidSoFar}\n${segmentText}`.trim();
          }
          if (emitted.size > 0) {
            nudges = 0;
          }
          const answered = new Set(
            messages.flatMap((message) =>
              message.role === "tool" ? [message.toolCallId] : [],
            ),
          );
          const pending: ToolCall[] = messages.flatMap((message) =>
            message.role === "assistant"
              ? (message.toolCalls ?? []).filter(
                  (call) =>
                    emitted.has(call.id) &&
                    !historical.has(call.id) &&
                    !answered.has(call.id) &&
                    !executed.has(call.id),
                )
              : [],
          );
          const owned = pending.filter(
            (call) =>
              tools.has(call.function.name) ||
              (call.function.name.startsWith("computer_") &&
                !callerOffers.has(call.function.name)),
          );
          /*
           * A call the harness runs itself, which it has yet to reach. It is answered in the
           * harness's next run, once this side's results come back, so it never ends the turn for
           * the caller, who has nothing to answer it with. See `HARNESS_OWN_TOOLS`.
           */
          const forTheCaller = pending.filter(
            (call) =>
              !owned.includes(call) &&
              !HARNESS_OWN_TOOLS.has(call.function.name),
          );
          if (owned.length === 0) {
            // Ended on its own call with nothing for anyone else to answer: nobody will.
            if (
              pending.length > 0 &&
              forTheCaller.length === 0 &&
              terminal.outcome?.type !== "interrupt"
            )
              throw new Error(RUN_ENDED_EARLY);
            if (
              pending.length === 0 &&
              terminal.outcome?.type !== "interrupt"
            ) {
              const nudge = sendBackNudgeFor({
                text: segmentText,
                parts: checklist.parts,
                said: saidSoFar,
                nudges,
              });
              if (nudge && segment < this.maxSegments) {
                nudges += 1;
                lastPromiseOrLeft = segmentText.trim();
                const cleanedMessages = messages.filter(
                  (m) => !isSendBackMessage(m),
                );
                const lastMsg = cleanedMessages.at(-1);
                const alreadySaid =
                  lastMsg?.role === "assistant" &&
                  lastMsg.content === segmentText;
                const withAssistant =
                  segmentText.trim() && !alreadySaid
                    ? [
                        ...cleanedMessages,
                        {
                          id: `assistant-segment-${segment}`,
                          role: "assistant" as const,
                          content: segmentText,
                        },
                      ]
                    : cleanedMessages;
                request = {
                  ...request,
                  messages: [
                    ...withAssistant,
                    {
                      id: `${SEND_BACK_ID_PREFIX}${segment + 1}`,
                      role: "user",
                      content: nudge,
                    },
                  ],
                  state,
                  resume: undefined,
                };
                continue;
              }
            }
            subscriber.next(terminal);
            return;
          }
          if (segment === this.maxSegments)
            throw Object.assign(
              new Error("The headless tool continuation limit was reached."),
              { code: "OPENBOT_STEP_LIMIT" },
            );
          const results = new Map<string, string>();
          const run = async (call: ToolCall, seen: Message[]) => {
            const tool = tools.get(call.function.name);
            if (!tool)
              throw new Error(
                `The tool ${call.function.name} is unavailable for this headless turn.`,
              );
            const args: unknown = JSON.parse(call.function.arguments || "{}");
            const continuation = {
              runId: request.runId,
              threadId: request.threadId,
              toolCallId: call.id,
              toolName: call.function.name,
              args,
              messages: seen,
              state,
              context: request.context,
              forwardedProps: request.forwardedProps,
              initiator: this.initiator,
            };
            return withApprovalContext(continuation, () =>
              tool.execute(args, {
                toolCallId: call.id,
                signal: controller.signal,
              }),
            );
          };
          /*
           * A tool that may run beside the others is started now, with them all, and its result is
           * taken in order below like any other. One that is never reached, because an earlier call
           * stopped the run, is stopped with it by the abort on teardown; its rejection is observed
           * here so it is not reported as unhandled.
           */
          const early = new Map<string, Promise<unknown>>();
          for (const call of owned) {
            if (!tools.get(call.function.name)?.concurrent) continue;
            const started = run(call, messages);
            started.catch(() => undefined);
            early.set(call.id, started);
          }
          for (const call of owned) {
            if (subscriber.closed) return;
            executed.add(call.id);
            let content: string;
            let error: string | undefined;
            try {
              const result = await (early.get(call.id) ?? run(call, messages));
              content =
                typeof result === "string" ? result : JSON.stringify(result);
              if (content === undefined)
                throw new Error(
                  `The tool ${call.function.name} returned no result.`,
                );
              if (!completedTools.includes(call.function.name)) {
                completedTools.push(call.function.name);
              }
            } catch (failure) {
              if (failure instanceof HeadlessToolSuspension) {
                failure.waiting.continuation ??= {
                  runId: request.runId,
                  threadId: request.threadId,
                  toolCallId: call.id,
                  toolName: call.function.name,
                  args: JSON.parse(call.function.arguments || "{}"),
                  messages,
                  state,
                  context: request.context,
                  forwardedProps: request.forwardedProps,
                  initiator: this.initiator,
                };
                suspended = true;
                subscriber.next({
                  type: EventType.CUSTOM,
                  name: "openbot.headless.waiting",
                  value: {
                    ...failure.waiting,
                    message: failure.message,
                    toolCallId: call.id,
                  },
                });
                subscriber.next({
                  ...terminal,
                  outcome: {
                    type: "interrupt",
                    interrupts: [
                      {
                        id: call.id,
                        toolCallId: call.id,
                        reason: "human_input",
                        message: failure.message,
                        metadata: { openbotWaiting: failure.waiting },
                      },
                    ],
                  },
                });
                return;
              }
              error =
                failure instanceof Error ? failure.message : String(failure);
              content = JSON.stringify({ ok: false, error });
            }
            if (subscriber.closed) return;
            const message: Message = {
              id: crypto.randomUUID(),
              role: "tool",
              toolCallId: call.id,
              content,
              ...(error ? { error } : {}),
            };
            messages = [...messages, message];
            results.set(call.id, content);
            // AG-UI 1.0's TOOL_CALL_RESULT has no `error` field and validation strips one; the
            // refusal travels in `content`, and on the tool message, which keeps `error`.
            subscriber.next({
              type: EventType.TOOL_CALL_RESULT,
              messageId: message.id,
              toolCallId: call.id,
              role: "tool",
              content,
            });
          }
          const interrupts =
            terminal.outcome?.type === "interrupt"
              ? terminal.outcome.interrupts
              : [];
          const unresolved = interrupts.filter(
            (interrupt) => !results.has(interrupt.toolCallId ?? interrupt.id),
          );
          if (forTheCaller.length > 0 || unresolved.length > 0) {
            subscriber.next(
              unresolved.length > 0
                ? {
                    ...terminal,
                    outcome: { type: "interrupt", interrupts: unresolved },
                  }
                : terminal,
            );
            return;
          }
          request = {
            ...request,
            messages: messages.filter((m) => !isSendBackMessage(m)),
            state,
            resume:
              interrupts.length > 0
                ? interrupts.map((interrupt) => ({
                    interruptId: interrupt.id,
                    status: "resolved" as const,
                    payload: results.get(interrupt.toolCallId ?? interrupt.id),
                  }))
                : undefined,
          };
        }
      };
      // Observable teardown owns cancellation; both asynchronous exits are observed.
      work().then(
        async () => {
          if (!suspended) await cleanup();
          subscriber.complete();
        },
        async (error: unknown) => {
          await cleanup();
          if (subscriber.closed) return;
          // Nothing arrived, so there is no turn to summarize; let the host say what failed.
          if (!started) {
            subscriber.error(error);
            return;
          }
          const code =
            typeof (error as { code?: unknown } | undefined)?.code === "string"
              ? (error as { code: string }).code
              : "OPENBOT_HEADLESS_TOOL_ERROR";
          const message =
            error instanceof Error ? error.message : String(error);
          emitUnfinishedError({
            type: EventType.RUN_ERROR,
            code,
            message,
          } as BaseEvent & { code?: unknown; message?: unknown });
          subscriber.complete();
        },
      );
      return () => {
        controller.abort();
        subscription?.unsubscribe();
        // Teardown cannot await, but cleanup starts now rather than never; the turn is over either
        // way, and the flag keeps it from running twice.
        void cleanup();
      };
    });
  }
}

/** AG-UI accumulation reads transport history, so seed each continuation explicitly. */
class InvocationTransport extends AbstractAgent {
  constructor(
    private readonly transport: AbstractAgent,
    input: RunAgentInput,
  ) {
    super({ initialMessages: input.messages, initialState: input.state });
  }
  run(input: RunAgentInput) {
    return this.transport.run(input);
  }
}
