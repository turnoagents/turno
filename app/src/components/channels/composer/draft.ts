import type { Attachment } from "@copilotkit/react-core/v2";
import {
  chip,
  getChipsByTrigger,
  isSegmentsEmpty,
  mergeAdjacentTextSegments,
  type Segment,
  segmentsToPlainText,
  text,
} from "prompt-area/helpers";
import i18n from "@/i18n";

/**
 * Pure boundary between prompt-area segments and OpenBot's message draft model.
 */

export const AGENT_TRIGGER = "@";
export const COMMAND_TRIGGER = "/";
/**
 * The connection a message is about. A word joiner is an invisible, one-character marker: the
 * editor uses its length for caret positions, but does not announce a punctuation mark in prose.
 */
export const CONNECTION_TRIGGER = "\u2060";

/** A connection as the composer carries it: the app's key, and the name the chip reads. */
export type ConnectionChip = { key: string; name: string };

/** The chip for one connection, in the same segment shape agent and skill chips use. */
export function connectionChip(connection: ConnectionChip): Segment {
  return chip({
    trigger: CONNECTION_TRIGGER,
    value: connection.key,
    displayText: connection.name,
    // The key again as data, so a future consumer of the chip does not have to parse its value.
    data: { appId: connection.key },
  });
}

export type ComposerDraft = {
  /**
   * Plain text, with chips flattened back to `@Agent` / `/command`.
   *
   * A `/` chip shows a skill's name in the box, but flattens to its command (`/standup`, not
   * `/Standup notes`): the command never changes, while a skill can be renamed, so a message keeps
   * naming the skill it ran, and the transcript can find the skill again to draw its badge.
   */
  text: string;
  /**
   * The single agent this message is addressed to, or `null` to let the channel pick its default.
   *
   * Exactly one responding agent per message, which is enforced on the
   * way in by `enforceSingleAgent` rather than validated here.
   */
  agentId: string | null;
  /** Commands that survive into the sent message, in the order they were typed. */
  commandIds: string[];
  /**
   * The connections this message names. The sentence is already in `text` — that is what the agent
   * reads — and the keys are here for the tests and for a caller that ever gets a field to put them
   * in. A chip the person deleted is simply not in this list.
   */
  connectionKeys: string[];
  isEmpty: boolean;
  attachments: Attachment[];
  /**
   * Optional id to assign to the user message when sent (used by server-queued claims so
   * `local_thread_message.message_id` matches the queued item id for stale-sending deduplication).
   */
  messageId?: string;
  /**
   * Called once the message has been accepted into the conversation transcript (before the model
   * finishes answering), so a claimed server queue item can be confirmed as `sent` immediately.
   */
  onAccepted?: () => void;
};

export function toDraft(
  segments: Segment[],
  attachments: Attachment[] = [],
): ComposerDraft {
  const agentChips = getChipsByTrigger(segments, AGENT_TRIGGER);
  const commandChips = getChipsByTrigger(segments, COMMAND_TRIGGER);
  const connectionChips = getChipsByTrigger(segments, CONNECTION_TRIGGER);

  return {
    text: [
      ...connectionChips.map((segment) =>
        i18n.t("Use the {{app}} app.", { app: segment.displayText }),
      ),
      segmentsToPlainText(
        segments.flatMap((segment) => {
          if (segment.type !== "chip") return segment;
          if (segment.trigger === COMMAND_TRIGGER) {
            // A skill shows its name in the box and keeps its command in the message.
            return { ...segment, displayText: segment.value };
          }
          if (segment.trigger === CONNECTION_TRIGGER) {
            /*
             * A CONNECTION IS SAID IN WORDS. The run has no field to carry which app a message is
             * about — it is text all the way down — so the chip becomes the one sentence an agent can
             * read and act on, in the deployment's own language, at the start of the message.
             */
            return [];
          }
          return segment;
        }),
      ).trim(),
    ]
      .filter(Boolean)
      .join(" "),
    agentId: agentChips.at(-1)?.value ?? null,
    commandIds: commandChips.map((chip) => chip.value),
    connectionKeys: connectionChips.map((chip) => chip.value),
    isEmpty: isSegmentsEmpty(segments),
    attachments,
  };
}

/**
 * A pasted screenshot with no text is the whole feature: `isEmpty` only answers "is there text",
 * so an attachment alone must be enough to unlock Send rather than riding on top of it. An
 * upload still in flight holds the gate either way, since sending would race the file that has
 * not finished becoming a source yet.
 */
export function canSendDraft(draft: ComposerDraft): boolean {
  if (
    draft.attachments.some((attachment) => attachment.status === "uploading")
  ) {
    return false;
  }

  return draft.attachments.length > 0 || !draft.isEmpty;
}

/** Collapse multiple agent mentions to the most recent one while preserving identity on no-op. */
export function enforceSingleAgent(segments: Segment[]): Segment[] {
  const agentChipCount = getChipsByTrigger(segments, AGENT_TRIGGER).length;
  if (agentChipCount <= 1) {
    return segments;
  }

  let remaining = agentChipCount;
  const kept = segments.filter((segment) => {
    if (segment.type !== "chip" || segment.trigger !== AGENT_TRIGGER) {
      return true;
    }
    remaining -= 1;
    return remaining === 0;
  });

  return mergeAdjacentTextSegments(kept);
}

/**
 * What a `/command` does once it has been picked from the dropdown.
 *
 * - `chip` keeps the chip in the message, so the runtime receives it as structured data.
 * - `prompt` expands into editable text, for the channel's seeded suggested prompts.
 * - `action` runs client-side and never reaches the runtime.
 *
 * prompt-area always resolves a dropdown selection into a chip, so `prompt` and `action` are
 * applied here on the next change instead of being special-cased inside the editor.
 */
export type CommandKind = "chip" | "prompt" | "action";

export type CommandOption = {
  id: string;
  name: string;
  description?: string;
  /**
   * The app the skill declares, as the brand id its tools name (`google-drive`), when it declares
   * one. The menu draws that app's own mark beside the name; a skill that declares no app, or one
   * with no mark in `shared/marks`, gets no icon rather than an invented one.
   */
  appId?: string;
  /** Defaults to `chip`. */
  kind?: CommandKind;
  /** Text substituted for the command when `kind` is `prompt`. */
  prompt?: string;
  /** Side effect run when `kind` is `action`. */
  run?: () => void;
};

export type AppliedCommands = {
  segments: Segment[];
  /** Actions to run after the new segments are committed to state. */
  actions: (() => void)[];
};

/**
 * Rewrites `prompt` and `action` command chips, leaving `chip` commands (and everything else)
 * alone. Side effects are returned rather than run so the transform stays pure and testable.
 */
export function applyCommandChips(
  segments: Segment[],
  commands: readonly CommandOption[],
): AppliedCommands {
  const byId = new Map(commands.map((command) => [command.id, command]));
  const actions: (() => void)[] = [];
  let changed = false;

  const rewritten = segments.flatMap<Segment>((segment) => {
    if (segment.type !== "chip" || segment.trigger !== COMMAND_TRIGGER) {
      return [segment];
    }

    const command = byId.get(segment.value);
    const kind = command?.kind ?? "chip";

    if (kind === "prompt") {
      changed = true;
      return command?.prompt ? [text(command.prompt)] : [];
    }

    if (kind === "action") {
      changed = true;
      if (command?.run) {
        actions.push(command.run);
      }
      return [];
    }

    return [segment];
  });

  return {
    segments: changed ? mergeAdjacentTextSegments(rewritten) : segments,
    actions,
  };
}
