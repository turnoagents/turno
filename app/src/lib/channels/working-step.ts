import type { Message, ToolCall } from "@ag-ui/core";
import { isInterimAssistantMessage } from "@openbot/shared/interim-progress";
import { readFiring } from "@openbot/shared/routine-firing";
import { readToolName } from "@openbot/shared/tool-name";
import { reasoningSteps } from "./reasoning-steps";

/**
 * What the working band says, from the turn's own messages (#454).
 *
 * THE LAST ACTION WINS. A turn is a sequence of reasoning summaries, tool calls and the answer; the
 * band names whatever the Bot is on right now. A tool call without its result is the action in
 * progress and reads with the same label the transcript's tool line uses (`readToolName` with
 * `running`), so the two never disagree. A reasoning block reads its last step's title, which is
 * the model's own words and is not translated. The answer starting to arrive is "Writing…"; a turn
 * with nothing yet is "Thinking…".
 *
 * NUMBER OF ACTIONS, NOT NUMBER OF ROWS. A tool step is an action; the message that called it is
 * how the transcript groups them, not a second action. A turn that called three tools says
 * "step 3" even when two of them share one assistant message.
 *
 * NEVER FROM A PREVIOUS TURN. The last message the person sent starts the turn; anything before it
 * belongs to an earlier answer. A routine firing is not a person sending, so it starts no turn and
 * cannot make the band describe work that is not happening.
 *
 * THE LABEL IS EITHER A TRANSLATION KEY OR THE MODEL'S WORDS. Tool labels and the two fallbacks are
 * keys the UI translates; a reasoning title is content and is drawn as written. `labelIsKey` says
 * which, so this module stays free of i18n and of React.
 */
export type WorkingStep = {
  label: string;
  /** True when `label` is a key for the UI; false when it is the model's own sentence. */
  labelIsKey: boolean;
  /** How many tool calls this turn has made. Zero before the first one. */
  actions: number;
  kind: "tool" | "reasoning" | "writing" | "thinking";
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && "text" in part)
        return String((part as { text?: unknown }).text ?? "");
      return "";
    })
    .join("\n");
}

/** The person's own message, not a routine firing that arrived wearing `role: "user"`. */
function isPersonsTurn(message: Message): boolean {
  return (
    message.role === "user" && readFiring(textOf(message.content)) === null
  );
}

/** Calls whose id is reused across runs are split by where their result sits in the history. */
function isAnswered(
  turn: readonly Message[],
  call: ToolCall,
  callIndex: number,
): boolean {
  return turn
    .slice(callIndex + 1)
    .some(
      (message) => message.role === "tool" && message.toolCallId === call.id,
    );
}

export function workingStep(
  messages: readonly Message[],
  agent?: { name?: string } | string,
): WorkingStep | null {
  let start = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && isPersonsTurn(message)) {
      start = index;
      break;
    }
  }
  if (start < 0) return null;

  const agentName = typeof agent === "string" ? agent : agent?.name;
  const belongs = (message: Message) => {
    if (!agentName) return true;
    const name = (message as { name?: unknown }).name;
    return typeof name !== "string" || !name || name === agentName;
  };

  const turn = messages.slice(start + 1);
  let actions = 0;
  let pending: { call: ToolCall } | null = null;
  let last: WorkingStep | null = null;

  for (const [index, message] of turn.entries()) {
    if (!belongs(message)) continue;
    if (message.role === "assistant" && Array.isArray(message.toolCalls)) {
      for (const call of message.toolCalls) {
        if (!call || typeof call.function?.name !== "string") continue;
        actions += 1;
        if (!isAnswered(turn, call, index)) {
          pending = { call };
        }
      }
    }
    if (message.role === "reasoning") {
      const steps = reasoningSteps(textOf(message.content));
      const lastStep = steps.at(-1);
      const title = lastStep?.title || lastStep?.summary;
      if (title)
        last = {
          label: title,
          labelIsKey: false,
          actions,
          kind: "reasoning",
        };
    }
    if (message.role === "assistant") {
      const words = textOf(message.content).trim();
      if (words) {
        if (isInterimAssistantMessage(message)) {
          if (!last || last.kind === "writing") {
            last = {
              label: "Thinking…",
              labelIsKey: true,
              actions,
              kind: "thinking",
            };
          } else {
            last = { ...last, actions };
          }
        } else {
          last = {
            label: "Writing…",
            labelIsKey: true,
            actions,
            kind: "writing",
          };
        }
      }
    }
  }

  if (pending) {
    const { call } = pending;
    return {
      label: readToolName(call.function.name, true).label,
      labelIsKey: true,
      actions,
      kind: "tool",
    };
  }
  return (
    last ?? { label: "Thinking…", labelIsKey: true, actions, kind: "thinking" }
  );
}
