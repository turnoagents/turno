import { createHash } from "node:crypto";
import {
  type BuiltInAgentClassicConfig,
  type BuiltInAgentConfiguration,
  resolveModel,
} from "@copilotkit/runtime/v2";
import { openParts } from "@openbot/shared/routine-checklist";
import {
  type FinishCheckSignal,
  LAST_STEP_NOTICE,
  LOOP_NOTICE,
  type LoopSignal,
  NO_ANSWER_FINISH_CHECK,
} from "@openbot/shared/run-notices";
import {
  MOST_NUDGES,
  sendBackNudgeFor,
  unkeptPromise,
} from "../unkept-promise";

export { MOST_NUDGES, sendBackNudgeFor };

// Use the model contract of the runtime we actually ship, without a second AI SDK version.
type Model = Extract<
  BuiltInAgentClassicConfig["model"],
  { specificationVersion: "v3" }
>;
type CallOptions = Parameters<Model["doStream"]>[0];
type Prompt = CallOptions["prompt"];
type StreamResult = Awaited<ReturnType<Model["doStream"]>>;
type Part = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;
type GenerateResult = Awaited<ReturnType<Model["doGenerate"]>>;
type Usage = GenerateResult["usage"];

/**
 * One run's state, as the model wrapper keeps it between the steps of a run. One per agent, and so
 * one per run: the runtime clones the agent before every run, and the agent resets it when a run
 * starts (`startRun`).
 */
export type RunSteps = {
  /**
   * Where this run's steps start: how many model turns the conversation already held when its
   * first step was sent. Unset until then.
   */
  before?: number;
  /** Nudges sent since the run last called a tool. See {@link MOST_NUDGES}. */
  nudges?: number;
  /** The parts of the routine this run is a firing of. Empty: not a multi-part routine. */
  parts?: readonly string[];
  /** Everything the model has said in this run, which is what closes a part. */
  said?: string;
  /** Whether this run has called a tool at any step. */
  toolCalled?: boolean;
  /** Whether the one finish check allowed to a run has already been sent. */
  finishChecked?: boolean;
  /** The cycle this run ended on, when it ended because it was repeating itself. */
  loop?: LoopSignal;
};

/** A new run's state: counted from where it starts, never from where an earlier run stopped. */
export function startRun(steps: RunSteps, parts: readonly string[] = []) {
  steps.before = undefined;
  steps.nudges = 0;
  steps.parts = parts;
  steps.said = "";
  steps.toolCalled = false;
  steps.finishChecked = false;
  steps.loop = undefined;
}

/**
 * How long the one finish check may take. The run itself has its own, longer deadline; this one is
 * for the answer the person is waiting on after a silent turn, and a check that hangs must not hold
 * the conversation.
 */
export const FINISH_CHECK_TIMEOUT_MS = 30_000;

function turnsIn(prompt: Prompt): number {
  return prompt.filter((message) => message.role === "assistant").length;
}

/** A one-turn message: in this call's prompt only, never in the conversation. */
function told(prompt: Prompt, text: string): Prompt {
  return [...prompt, { role: "user", content: [{ type: "text", text }] }];
}

/**
 * A Bot's run that always ends by saying something, and does not end on a promise.
 *
 * THE LAST STEP. A run with tools stops after `maxSteps` model steps, and it stopped wherever it
 * was. A Bot that searched once per step spent all eight on searches, and the run ended on the
 * eighth search's results with no answer. So the last step a run is allowed is sent with no tool to
 * choose, and since a routine that ended "I'll fetch the rest now" on exactly that step, with a
 * message that says so: tools are off, answer from what you have, then say what you did not get to
 * and why ({@link LAST_STEP_NOTICE}). Every step before it is untouched.
 *
 * AN UNKEPT PROMISE. A step that ends the run (it called no tool and the model stopped) is held back
 * before the runtime sees it. If its words promise work it did not do ({@link unkeptPromise}), or a
 * routine's part is still open ({@link openParts}), the model is asked again in the same step with
 * the answer it gave and a one-turn nudge after it, and what it does then is streamed on as the
 * rest of that step: a tool call carries the run on as usual. At most {@link MOST_NUDGES} in a row,
 * counted again from nothing after any tool call, and never on the last step, where it has no tools
 * to keep a promise with. The nudge itself is never in the conversation: the next step's prompt holds
 * what the model said and did, not what it was told.
 *
 * WHICH STEP IS LAST IS READ FROM THE PROMPT, NOT COUNTED. The AI SDK retries a failed call with the
 * same prompt, so counting calls would take a step for every retry. Each step adds one assistant turn
 * to the prompt, so the step a call is for is how many the prompt holds past where the run began. A
 * nudged step is still one assistant turn, so a nudge never uses a step up.
 *
 * A LOOP INSTEAD OF A STEP CEILING (#643). A routine has no step budget either: what ends it is the
 * loop, Stop, or the end. The wrapper reads the prompt's tool calls and results, and when the same
 * cycle of one, two or three calls repeats three times with the same results, that step is sent with
 * the tools off and {@link LOOP_NOTICE}, and `steps.loop` is left for the host's report. A call whose
 * result changes (polling a status) is not a loop, however many times it is made.
 *
 * A wrapper around the model because the runtime takes only `maxSteps` and offers no hook between
 * steps, the same reason `withToolSearch` is one. A configuration with no tools, the model the
 * runtime cannot resolve here, is returned as it is.
 */
export function answersOnLastStep(
  configuration: BuiltInAgentConfiguration,
  steps: RunSteps,
  run: {
    /** Tell the host when the one finish check starts and ends (#608 r2). */
    onFinishCheck?: (signal: FinishCheckSignal) => void;
    /** Tell the host the cycle the run is repeating, before the tools are taken away. */
    onLoop?: (loop: LoopSignal) => void;
  } = {},
): BuiltInAgentConfiguration {
  if ("factory" in configuration) return configuration;
  const { maxSteps } = configuration;
  if (!maxSteps || maxSteps < 2 || !configuration.tools?.length)
    return configuration;
  let model: unknown;
  try {
    model = resolveModel(configuration.model, configuration.apiKey);
  } catch {
    return configuration;
  }
  if (!isModel(model)) return configuration;
  const inner = model;

  /** The call for this step, and whether it is the run's last. */
  const forStep = (options: CallOptions) => {
    const turns = turnsIn(options.prompt);
    steps.before ??= turns;
    const loop = detectLoop(options.prompt, steps.before);
    if (loop) {
      steps.loop = loop;
      run.onLoop?.(loop);
      return {
        last: true,
        call: {
          ...options,
          prompt: told(options.prompt, LOOP_NOTICE),
          toolChoice: { type: "none" as const },
        },
      };
    }
    const step = turns - steps.before + 1;
    return step >= maxSteps
      ? {
          last: true,
          call: {
            ...options,
            prompt: told(options.prompt, LAST_STEP_NOTICE),
            toolChoice: { type: "none" as const },
          },
        }
      : { last: false, call: options };
  };

  /**
   * The nudge an answer that would end the run has earned, or undefined when it may end. `text` is
   * already in `steps.said`, so a part this answer closes counts as closed.
   */
  const nudgeFor = (text: string): string | undefined => {
    const nudge = sendBackNudgeFor({
      text,
      parts: steps.parts,
      said: steps.said ?? "",
      nudges: steps.nudges ?? 0,
    });
    if (!nudge) return undefined;
    steps.nudges = (steps.nudges ?? 0) + 1;
    return nudge;
  };

  /** The same call asked again, with what it answered and the nudge after it. */
  const again = (call: CallOptions, text: string, nudge: string) => ({
    ...call,
    prompt: told(
      [
        ...call.prompt,
        {
          role: "assistant" as const,
          content: [{ type: "text" as const, text }],
        },
      ],
      nudge,
    ),
  });

  /**
   * The one finish check: the run used tools and then stopped without a word. The prompt already
   * carries the tool results; this asks for the answer and takes the tools away, so the model cannot
   * repeat a step it already did. The 30 s signal is the whole check's deadline; Stop's own signal
   * is combined with it.
   */
  const finishCheckCall = (call: CallOptions): CallOptions => {
    const timeout = AbortSignal.timeout(FINISH_CHECK_TIMEOUT_MS);
    return {
      ...call,
      prompt: told(call.prompt, NO_ANSWER_FINISH_CHECK),
      toolChoice: { type: "none" as const },
      abortSignal: call.abortSignal
        ? AbortSignal.any([call.abortSignal, timeout])
        : timeout,
    };
  };

  const doStream = async (options: CallOptions): Promise<StreamResult> => {
    const { last, call } = forStep(options);
    const result = await inner.doStream(call);
    if (last) {
      return { ...result, stream: heard(result.stream) };
    }
    return { ...result, stream: heldToItsWord(result.stream, call) };
  };

  /** The last step's stream, as it is, with what it says kept for the run. */
  const heard = (stream: ReadableStream<Part>) =>
    stream.pipeThrough(
      new TransformStream<Part, Part>({
        transform(part, controller) {
          if (part.type === "text-delta")
            steps.said = `${steps.said ?? ""}${part.delta}`;
          controller.enqueue(part);
        },
      }),
    );

  /**
   * The step's stream, passed on as it arrives, with only its `finish` held until it is known whether
   * the step ends the run with work undone. If it does, the model is asked again and that ask's parts
   * follow on in the same stream, as they arrive, renamed so no text or reasoning id repeats within
   * the step. Its `stream-start` is dropped: a step starts once.
   */
  const heldToItsWord = (
    stream: ReadableStream<Part>,
    call: CallOptions,
  ): ReadableStream<Part> => {
    let reader = stream.getReader();
    let current = call;
    let asked = 0;
    let text = "";
    let called = false;
    let checking = false;
    let earlier: Usage | undefined;
    /**
     * Whether the person has already been shown words this step, which a second ask's first words
     * are set apart from by a paragraph break, so "I'll fetch the rest now." and what follows it do
     * not run together into one sentence.
     */
    let apart = false;
    const renamed = (part: Part): Part =>
      asked > 0 && "id" in part && isNamedPart(part.type)
        ? ({ ...part, id: `${part.id}-${asked}` } as Part)
        : part;
    return new ReadableStream<Part>({
      async pull(controller) {
        // Until something is passed on: a pull that enqueues nothing is not pulled again.
        for (;;) {
          const { done, value: part } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          if (part.type === "stream-start" && asked > 0) continue;
          if (part.type === "text-delta" && apart && part.delta) {
            apart = false;
            const delta = `

${part.delta.trimStart()}`;
            text += delta;
            controller.enqueue(renamed({ ...part, delta }));
            return;
          }
          if (part.type === "text-delta") text += part.delta;
          if (
            part.type === "tool-call" ||
            part.type === "tool-input-start" ||
            part.type === "tool-approval-request"
          ) {
            called = true;
            steps.toolCalled = true;
          }
          if (part.type !== "finish") {
            controller.enqueue(renamed(part));
            return;
          }
          const usage = earlier ? addUsage(earlier, part.usage) : part.usage;
          steps.said = `${steps.said ?? ""}\n${text}`;
          if (checking) {
            checking = false;
            run.onFinishCheck?.({
              checking: false,
              empty: text.trim().length === 0,
            });
          }
          if (called) steps.nudges = 0;
          const finishCheck =
            !called &&
            text.trim().length === 0 &&
            steps.toolCalled === true &&
            steps.finishChecked !== true;
          const nudge = finishCheck
            ? undefined
            : !called && part.finishReason.unified === "stop"
              ? nudgeFor(text)
              : undefined;
          if (!finishCheck && !nudge) {
            controller.enqueue({ ...part, usage });
            return;
          }
          if (finishCheck) {
            steps.finishChecked = true;
            checking = true;
            run.onFinishCheck?.({ checking: true });
          }
          const nextCall = finishCheck
            ? finishCheckCall(current)
            : again(current, text, nudge ?? "");
          let next: StreamResult;
          try {
            next = await inner.doStream(nextCall);
          } catch (error) {
            // A Stop during the check ends the turn without a notice. A check that failed or timed
            // out is a check with no answer: the run ends as it would have without it.
            // The run's own signal, not the check's combined one: a timeout is a check with no
            // answer (the run ends as it would have without it), while Stop ends the turn.
            if (call.abortSignal?.aborted) {
              run.onFinishCheck?.({ checking: false });
              throw error;
            }
            checking = false;
            run.onFinishCheck?.({ checking: false, empty: true });
            controller.enqueue({ ...part, usage });
            return;
          }
          void reader.cancel().catch(() => {});
          reader = next.stream.getReader();
          current = nextCall;
          asked += 1;
          apart = text.trim().length > 0;
          text = "";
          earlier = usage;
        }
      },
      cancel(reason) {
        if (checking) {
          checking = false;
          run.onFinishCheck?.({ checking: false });
        }
        return reader.cancel(reason);
      },
    });
  };

  const doGenerate = async (options: CallOptions): Promise<GenerateResult> => {
    const { last, call } = forStep(options);
    let result = await inner.doGenerate(call);
    if (last) return result;
    let current = call;
    let seen = 0;
    for (;;) {
      const text = result.content
        .slice(seen)
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");
      seen = result.content.length;
      steps.said = `${steps.said ?? ""}\n${text}`;
      const called = result.content.some(
        (part) =>
          part.type === "tool-call" || part.type === "tool-approval-request",
      );
      if (called) {
        steps.nudges = 0;
        steps.toolCalled = true;
        return result;
      }
      if (result.finishReason.unified !== "stop") return result;
      const finishCheck =
        text.trim().length === 0 &&
        steps.toolCalled === true &&
        steps.finishChecked !== true;
      const nudge = finishCheck ? undefined : nudgeFor(text);
      if (!finishCheck && !nudge) return result;
      if (finishCheck) {
        steps.finishChecked = true;
        run.onFinishCheck?.({ checking: true });
      }
      current = finishCheck
        ? finishCheckCall(current)
        : again(current, text, nudge ?? "");
      let next: GenerateResult;
      try {
        next = await inner.doGenerate(current);
      } catch {
        if (finishCheck) run.onFinishCheck?.({ checking: false, empty: true });
        return result;
      }
      if (finishCheck) {
        const answered = next.content.some(
          (part) => part.type === "text" && part.text.trim().length > 0,
        );
        run.onFinishCheck?.({ checking: false, empty: !answered });
      }
      result = {
        ...next,
        content: [...result.content, ...next.content],
        usage: addUsage(result.usage, next.usage),
      };
    }
  };

  const wrapped: Model = {
    specificationVersion: "v3",
    provider: inner.provider,
    modelId: inner.modelId,
    supportedUrls: inner.supportedUrls,
    doGenerate,
    doStream,
  };
  return { ...configuration, model: wrapped };
}

type ToolPair = { tool: string; call: string; result: string };

/**
 * The completed tool call/result pairs in a prompt, in the order the calls were made.
 *
 * A result is paired by `toolCallId`, and only completed pairs count: a call whose result has not
 * arrived yet says nothing about a loop. The call is canonicalised (sorted object keys) and the
 * result is hashed, so two calls are the same only when their arguments and outcomes are the same.
 */
function toolPairs(prompt: Prompt, fromAssistantTurn: number): ToolPair[] {
  const results = new Map<string, string>();
  for (const message of prompt) {
    if (message.role !== "assistant" && message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.type === "tool-result")
        results.set(part.toolCallId, hash(canonicalJson(part.output)));
    }
  }
  const pairs: ToolPair[] = [];
  let assistantTurn = 0;
  for (const message of prompt) {
    if (message.role !== "assistant") continue;
    if (assistantTurn >= fromAssistantTurn) {
      for (const part of message.content) {
        if (part.type !== "tool-call") continue;
        const result = results.get(part.toolCallId);
        if (result === undefined) continue;
        pairs.push({
          tool: part.toolName,
          call: hash(canonicalJson({ tool: part.toolName, input: part.input })),
          result,
        });
      }
    }
    assistantTurn += 1;
  }
  return pairs;
}

/**
 * The cycle a prompt ends on, or null.
 *
 * Sizes 1, 2 and 3 are checked from the last completed calls: the same call (name and canonical
 * arguments) and the same result, three times in a row. `[A,A,A]`, `[A,B,A,B,A,B]` and
 * `[A,B,C,A,B,C,A,B,C]` are loops; `[A,A,A]` with a different result each time (a poll) is not.
 */
function detectLoop(
  prompt: Prompt,
  fromAssistantTurn: number,
): LoopSignal | null {
  const pairs = toolPairs(prompt, fromAssistantTurn);
  for (const size of [1, 2, 3]) {
    const count = size * 3;
    if (pairs.length < count) continue;
    const tail = pairs.slice(-count);
    let repeated = true;
    for (let round = 1; round < 3 && repeated; round += 1) {
      for (let index = 0; index < size; index += 1) {
        const first = tail[index];
        const next = tail[round * size + index];
        if (first.call !== next.call || first.result !== next.result) {
          repeated = false;
          break;
        }
      }
    }
    if (repeated) {
      return { tool: tail[tail.length - 1].tool, times: 3 };
    }
  }
  return null;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? "undefined" : encoded;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
    .join(",")}}`;
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** The parts whose `id` names a block of text or reasoning, which a second ask in one step reuses. */
function isNamedPart(type: string): boolean {
  return type.startsWith("text-") || type.startsWith("reasoning-");
}

function add(a: number | undefined, b: number | undefined) {
  return a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
}

/** Two asks in one step are billed as one: what the step cost is what both of them cost. */
function addUsage(a: Usage, b: Usage): Usage {
  return {
    ...b,
    inputTokens: {
      total: add(a.inputTokens.total, b.inputTokens.total),
      noCache: add(a.inputTokens.noCache, b.inputTokens.noCache),
      cacheRead: add(a.inputTokens.cacheRead, b.inputTokens.cacheRead),
      cacheWrite: add(a.inputTokens.cacheWrite, b.inputTokens.cacheWrite),
    },
    outputTokens: {
      total: add(a.outputTokens.total, b.outputTokens.total),
      text: add(a.outputTokens.text, b.outputTokens.text),
      reasoning: add(a.outputTokens.reasoning, b.outputTokens.reasoning),
    },
  };
}

function isModel(model: unknown): model is Model {
  return (
    typeof model === "object" &&
    model !== null &&
    (model as { specificationVersion?: unknown }).specificationVersion === "v3"
  );
}
