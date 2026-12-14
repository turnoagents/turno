import { MediaFilter } from "./media";
import type { AguiEvent, HermesApproval, HermesEvent } from "./types";
import { asNumber, asRecord, asString } from "./types";

/**
 * Turn Hermes' run events into AG-UI events.
 *
 * ONE INSTANCE PER STREAM SEGMENT. A segment ends at an approval request; the person's answer starts
 * a new AG-UI run, and the bridge makes a new mapper for it. `lastSeq` and the pending approval live
 * in the bridge, not here.
 *
 * TOOL RESULTS ARE LOSSY ON PURPOSE. Hermes publishes a tool's name, a bounded preview and whether
 * it failed, not its arguments or its full result: the result can contain a credential the model
 * read, and the public event stream is not the place for it. The bridge therefore emits the
 * protocol's TOOL_CALL_* frames with the preview it has, and a result sentence that says whether the
 * tool completed. A person who needs the output sees the agent's final answer.
 */
export type MappingResult = {
  events: AguiEvent[];
  approval?: HermesApproval;
};

export class HermesEventMapper {
  #textOpen = false;
  #messageId: string | undefined;
  #outputChars = 0;
  #finished = false;
  #stopped = false;
  #seq = 0;
  /** Whether any text arrived after the most recent tool call, so `run.completed` is not a repeat. */
  #textAfterTool = false;
  /** Tools whose started/completed pair the bridge emits itself, with their full arguments. */
  readonly #quiet: Set<string>;
  /**
   * Removes `MEDIA:` markers from the streamed text and records the paths (`F1`).
   *
   * The filter sits on the text path rather than after the run because the marker is written by the
   * runtime INTO the answer: by the time `run.completed` arrives it has already been streamed to the
   * person a character at a time. Stripping it there would leave them having watched a path appear
   * and vanish.
   */
  readonly #media = new MediaFilter();

  constructor(
    private readonly run: { threadId: string; runId: string },
    private readonly maxOutputChars: number,
    private readonly safe: (value: string) => string,
    quiet: readonly string[] = [],
  ) {
    this.#quiet = new Set(quiet);
  }

  get finished(): boolean {
    return this.#finished;
  }

  /** The output ceiling was reached, so the caller must stop the Hermes run. */
  get stopped(): boolean {
    return this.#stopped;
  }

  get messageId(): string | undefined {
    return this.#messageId;
  }

  /** Close an open text message before the bridge reports a transport error or a timeout. */
  close(): AguiEvent[] {
    this.#finished = true;
    return this.#closeText();
  }

  push(event: HermesEvent): MappingResult {
    if (this.#finished) return { events: [] };
    const seq = asNumber(event.seq) ?? this.#seq;
    this.#seq = seq + 1;
    switch (asString(event.event)) {
      case "message.delta":
        return { events: this.#delta(asString(event.delta) ?? "") };
      case "tool.started":
        return { events: this.#toolStarted(event, seq) };
      case "tool.completed":
        return { events: this.#toolCompleted(event, seq) };
      case "approval.request":
        return this.#approval(event, seq);
      case "run.completed":
        return { events: this.#completed(event) };
      case "run.interrupted":
        this.#finished = true;
        return {
          events: [
            ...this.#closeText(),
            this.#error("The Hermes run was interrupted.", "run_interrupted"),
          ],
        };
      case "run.failed":
      case "error": {
        this.#finished = true;
        const message = asString(event.message);
        return {
          events: [
            ...this.#closeText(),
            this.#error(
              message
                ? this.safe(message).slice(0, 500)
                : "The Hermes run failed.",
              "run_failed",
            ),
          ],
        };
      }
      default:
        // `approval.settled`, `reasoning.available` and any future progress event are not part of
        // the AG-UI surface. They stay in Hermes' own log.
        return { events: [] };
    }
  }

  #text(delta: string): AguiEvent[] {
    if (!delta) return [];
    if (this.#outputChars + delta.length > this.maxOutputChars) {
      this.#stopped = true;
      this.#finished = true;
      return [
        ...this.#closeText(),
        this.#error(
          "The agent's answer was longer than this bridge accepts.",
          "output_too_large",
        ),
      ];
    }
    this.#outputChars += delta.length;
    this.#textAfterTool = true;
    if (!this.#messageId) this.#messageId = `msg_${this.run.runId}`;
    const events: AguiEvent[] = [];
    if (!this.#textOpen) {
      this.#textOpen = true;
      events.push({
        type: "TEXT_MESSAGE_START",
        messageId: this.#messageId,
        role: "assistant",
      });
    }
    events.push({
      type: "TEXT_MESSAGE_CONTENT",
      messageId: this.#messageId,
      delta,
    });
    return events;
  }

  #delta(delta: string): AguiEvent[] {
    /*
     * Filtered before it becomes events: what the person sees has no marker in it, and the paths the
     * run named are held for the bridge to hand over once the answer is finished.
     */
    return this.#text(this.#media.push(delta));
  }

  /** The files this run named with a `MEDIA:` marker, in the order they appeared. */
  get mediaPaths(): readonly string[] {
    return this.#media.peek();
  }

  /**
   * Everything still held back because the stream ended mid-marker, plus every path found.
   *
   * Called once, when the run completes: a marker at the very end of an answer has no following
   * whitespace to settle it, so the filter is still holding it and it would otherwise be lost.
   */
  flushMedia(): { text: string; paths: string[] } {
    return this.#media.finish();
  }

  #closeText(): AguiEvent[] {
    if (!this.#textOpen || !this.#messageId) return [];
    this.#textOpen = false;
    return [{ type: "TEXT_MESSAGE_END", messageId: this.#messageId }];
  }

  #toolStarted(event: HermesEvent, seq: number): AguiEvent[] {
    const events = this.#closeText();
    this.#textAfterTool = false;
    const toolCallId =
      asString(event.tool_call_id) ?? `tool_${this.run.runId}_${seq}`;
    const toolCallName = asString(event.tool) ?? "tool";
    const parentMessageId = this.#messageId ?? `msg_${this.run.runId}_tools`;
    if (this.#quiet.has(toolCallName)) return this.#closeText();
    const preview = this.safe(asString(event.preview) ?? "");
    events.push({
      type: "TOOL_CALL_START",
      toolCallId,
      toolCallName,
      parentMessageId,
    });
    events.push({
      type: "TOOL_CALL_ARGS",
      toolCallId,
      delta: JSON.stringify(preview ? { preview } : {}),
    });
    events.push({ type: "TOOL_CALL_END", toolCallId });
    return events;
  }

  #toolCompleted(event: HermesEvent, seq: number): AguiEvent[] {
    const toolCallId =
      asString(event.tool_call_id) ?? `tool_${this.run.runId}_${seq}`;
    if (this.#quiet.has(asString(event.tool) ?? "")) return [];
    const failed = event.error === true;
    const preview = this.safe(asString(event.preview) ?? "");
    return [
      {
        type: "TOOL_CALL_RESULT",
        messageId: `tool_result_${this.run.runId}_${toolCallId}`,
        toolCallId,
        content:
          preview ||
          (failed ? "The tool did not complete." : "The tool completed."),
        role: "tool",
      },
    ];
  }

  #approval(event: HermesEvent, _seq: number): MappingResult {
    const promptId = asString(event.prompt_id);
    if (!promptId) {
      this.#finished = true;
      return {
        events: [
          ...this.#closeText(),
          this.#error(
            "The agent asked for approval without an approval id.",
            "invalid_approval",
          ),
        ],
      };
    }
    const choices = Array.isArray(event.choices)
      ? event.choices.filter(
          (choice): choice is string => typeof choice === "string",
        )
      : ["once", "deny"];
    const command = this.safe(asString(event.command) ?? "");
    const description = this.safe(asString(event.description) ?? "");
    const executionGeneration = asNumber(event.execution_generation);
    const approval: HermesApproval = {
      promptId,
      ...(executionGeneration === undefined ? {} : { executionGeneration }),
      command,
      description,
      choices,
      ...(asString(event.tool_call_id)
        ? { toolCallId: asString(event.tool_call_id) as string }
        : {}),
    };
    this.#finished = true;
    const events = this.#closeText();
    events.push({
      type: "CUSTOM",
      name: "hermes.approval.requested",
      value: {
        id: promptId,
        promptId,
        ...(executionGeneration === undefined ? {} : { executionGeneration }),
        command,
        description,
        choices,
      },
    });
    events.push({
      type: "RUN_FINISHED",
      threadId: this.run.threadId,
      runId: this.run.runId,
      outcome: {
        type: "interrupt",
        interrupts: [
          {
            id: promptId,
            reason: "human_input",
            message: description
              ? `Hermes is waiting for approval: ${description}`
              : "Hermes is waiting for approval to run a tool.",
            ...(approval.toolCallId ? { toolCallId: approval.toolCallId } : {}),
            responseSchema: {
              type: "object",
              properties: {
                choice: { type: "string", enum: choices },
              },
              required: ["choice"],
            },
            metadata: {
              hermes: {
                runId: this.run.runId,
                promptId,
                ...(executionGeneration === undefined
                  ? {}
                  : { executionGeneration }),
                command,
                description,
                choices,
              },
            },
          },
        ],
      },
    });
    return { events, approval };
  }

  #completed(event: HermesEvent): AguiEvent[] {
    const events: AguiEvent[] = [];
    const output = asString(event.output) ?? "";
    // A model that streamed no deltas after its tool call leaves the whole answer here; one that
    // did already showed it, and appending the same text again would say it twice.
    if (!this.#textAfterTool && output)
      events.push(...this.#text(this.#media.push(output)));
    /*
     * Whatever the filter still holds, because the answer ended inside a marker. Pushed through the
     * same path so it is emitted as ordinary text (or dropped when it turned out to be a marker).
     */
    const rest = this.flushMedia();
    if (rest.text) events.push(...this.#text(rest.text));
    if (this.#stopped) return events;
    events.push(...this.#closeText());
    this.#finished = true;
    events.push({
      type: "RUN_FINISHED",
      threadId: this.run.threadId,
      runId: this.run.runId,
    });
    return events;
  }

  #error(message: string, code: string): AguiEvent {
    return {
      type: "RUN_ERROR",
      message,
      code,
      threadId: this.run.threadId,
      runId: this.run.runId,
    };
  }
}

/** Read an approval request from a raw event, for the bridge's pending state. */
export function approvalFrom(event: HermesEvent): HermesApproval | undefined {
  const record = asRecord(event);
  if (!record) return undefined;
  const promptId = asString(record.prompt_id);
  if (!promptId) return undefined;
  return {
    promptId,
    command: asString(record.command) ?? "",
    description: asString(record.description) ?? "",
    choices: Array.isArray(record.choices)
      ? record.choices.filter(
          (choice): choice is string => typeof choice === "string",
        )
      : ["once", "deny"],
    ...(asNumber(record.execution_generation) === undefined
      ? {}
      : { executionGeneration: asNumber(record.execution_generation) }),
    ...(asString(record.tool_call_id)
      ? { toolCallId: asString(record.tool_call_id) as string }
      : {}),
  };
}
