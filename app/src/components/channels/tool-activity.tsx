import { CopilotKitContext } from "@copilotkit/react-core/v2/context";
import {
  readConnectPrompt,
  SHOW_APP_ACCESS_TOOL,
} from "@openbot/shared/connect-prompt";
import { READ_ATTACHMENT_TOOL } from "@openbot/shared/read-attachment";
import {
  READ_RESULT_PART,
  withoutPartNote,
} from "@openbot/shared/read-result-part";
import { researchRoleOfTool } from "@openbot/shared/research";
import {
  readSubagentResult,
  SUBAGENT_TOOL,
  type SubagentResult,
} from "@openbot/shared/subagent";
import {
  answersTheModel,
  connectorName,
  ownToolAttempt,
  readToolName,
} from "@openbot/shared/tool-name";
import { lowerFirst } from "@openbot/shared/tool-name-words";
import {
  IconChevronRight,
  IconFileText,
  IconFolder,
  IconPlug,
  IconSearch,
  IconSubtask,
  IconTool,
  IconWorld,
} from "@tabler/icons-react";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { Streamdown } from "streamdown";
import { PendingApprovals } from "@/components/approvals/inline-approval";
import { TrashUndoLine } from "@/components/approvals/trash-undo-line";
import { BrandMark } from "@/components/marks/brand-mark";
import { AppInitial } from "@/components/plugins/plugin-logo";
import { approvalUndosQueryOptions } from "@/lib/approvals";
import { personOutcome as outcomeForPerson } from "@/lib/brand";
import { connectorMarkId } from "@/lib/connectors/marks";
import { codingLook, foreignCodingCall } from "@/lib/copilot/coding-calls";
import { readBackWhenCut } from "@/lib/copilot/live-window";
import { coalesceTodoListCalls } from "@/lib/copilot/todo-list";
import {
  type FolderNames,
  FolderNamesContext,
  folderStepBody,
  folderStepSubject,
} from "@/lib/folders/folder-steps";
import { markdownComponents, markdownPlugins } from "@/lib/markdown";
import {
  RESEARCH_RESULTS_LABELS,
  type ResearchSource,
  readResearchSources,
} from "@/lib/plugins/research-results";
import {
  asText,
  CUT_OFF_SENTENCE,
  cutOffStep,
  forDisplay,
  forPerson,
  REFUSAL_MARKER,
  refusalOf,
  toolResultFailed,
  UNOFFERED_TOOL_SENTENCE,
  unofferedTool,
} from "@/lib/plugins/tool-result";
import { siteMarkId } from "@/lib/sources/site-marks";
import { readTeamBotConsent } from "@/lib/team-bots";
import {
  awaitingFreshLook,
  browserStepDetails,
  isBrowserStep,
} from "./browser-activity";
import type { VisibleChatItem } from "./chat-messages";
import { codingOutcome, lookStep } from "./coding-tool-cards";
import { ResearchResults } from "./research-results";
import { SubtaskStep } from "./subtask-step";
import { ToolLine, useDrawnOnceOpened } from "./tool-line";

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

/** Adjacent things a Bot did, drawn as one line that opens to each of them. */
export type ToolGroup = {
  kind: "tools";
  id: string;
  steps: ToolItem[];
};

type WorkText = Extract<VisibleChatItem, { kind: "text" }> & {
  role: "assistant";
};
type WorkReasoning = Extract<VisibleChatItem, { kind: "reasoning" }>;

/** One entry of a work block: a step title, a thought, or a tool call. */
export type WorkEntry = WorkText | WorkReasoning | ToolItem;

/**
 * Everything a Bot did between the person's message and its answer, drawn as one block (#649).
 *
 * The final answer is not in here: it is the last assistant text after the last tool or thought,
 * and the transcript draws it as ordinary prose below the block. An approval card, a question to
 * the person, a request for help and a failed step also stay outside; the block closes before them
 * and a new one opens after.
 */
export type WorkGroup = {
  kind: "work";
  id: string;
  /** When the server first saw the person's message; the block's duration starts here. */
  startedAt?: string;
  entries: WorkEntry[];
};

export type TranscriptItem = VisibleChatItem | ToolGroup | WorkGroup;

/**
 * Fold a turn's work into one block, so a reply that thought, searched, read two pages and checked
 * Drive reads as one thing the Bot did rather than six lines before the answer (#649).
 *
 * The block takes reasoning, the short texts the Bot writes between tools, and every call drawn as a
 * plain line: browser steps, connector (MCP) tools, and any other tool the app has no component for,
 * such as an external agent's `run_command`. A tool the app draws itself, a chart or a request for
 * help, stays where it is, and so does a refusal that asks the person to connect their own account,
 * because a question for the person must never sit behind a disclosure.
 *
 * A coding harness's reads and searches fold too, though the app draws them, because Claude Code
 * folds them: a run of Read, Grep, Glob and plain `ls`, `cat` or `grep` commands is one line saying
 * "Read 3 files and searched for 2 patterns" (its changelog, 2.1.0 to 2.1.89). Its edits, writes,
 * other commands and plan keep their own rows, as they do there.
 *
 * `isDrawn` says which tools the app draws itself; the transcript reads it from `useDrawnTool`.
 *
 * EVERY TURN IS ONE WORK BLOCK, AND IT KEEPS ITS ROW ID FOR ITS WHOLE LIFE (#649). The block takes
 * the row id of its first entry, so the row is not rebuilt as reasoning and short texts arrive
 * around its tools. `rowIds` remembers which row each entry was drawn in, and a block reuses the row
 * of the first of its entries no earlier block in this pass has claimed. Block ids carry a `work:`
 * prefix, so they can never collide with a single row's id. The final answer, the approval card, the
 * question to the person, the request for help and the failed step are not entries: they close the
 * block and are drawn where they are.
 */
export function groupToolSteps(
  items: readonly VisibleChatItem[],
  isDrawn: (name: string) => boolean,
  rowIds: Map<string, string> = new Map(),
  options: GroupOptions = {},
): TranscriptItem[] {
  const segments: TranscriptItem[] = [];
  let turn: VisibleChatItem[] = [];
  let startedAt: string | undefined;
  const flush = () => {
    if (turn.length > 0) {
      segments.push(...groupTurn(turn, startedAt, isDrawn, options));
      turn = [];
    }
    startedAt = undefined;
  };
  for (const item of items) {
    // Nothing happened, and the Bot looks and goes again: not a step to show (`awaitingFreshLook`).
    if (item.kind === "tool" && awaitingFreshLook(item)) continue;
    const person =
      item.kind === "attachments" ||
      (item.kind === "text" && item.role === "user");
    if (person) {
      flush();
      if (item.kind === "text") startedAt = item.at;
      turn.push(item);
      continue;
    }
    turn.push(item);
  }
  flush();

  // Runs and blocks claim their rows first, so each keeps its row when its first step leaves it...
  const claimed = new Set<string>();
  const runIds = new Map<ToolGroup, string>();
  const workIds = new Map<WorkGroup, string>();
  for (const segment of segments) {
    if (segment.kind === "tools") {
      const kept = segment.steps
        .map((step) => rowIds.get(step.id))
        .find((id) => id !== undefined && !claimed.has(id));
      const id = kept ?? `group:${segment.steps[0]?.id ?? ""}`;
      claimed.add(id);
      runIds.set(segment, id);
      for (const step of segment.steps) rowIds.set(step.id, id);
      continue;
    }
    if (segment.kind !== "work") continue;
    const kept = segment.entries
      .map((entry) => rowIds.get(entry.id))
      .find((id) => id !== undefined && !claimed.has(id));
    const id = kept ?? `work:${segment.entries[0]?.id ?? ""}`;
    claimed.add(id);
    workIds.set(segment, id);
    for (const entry of segment.entries) rowIds.set(entry.id, id);
  }

  // ...and a lone call that stops folding (its answer asks the person) keeps the row it had.
  return segments.map((segment): TranscriptItem => {
    if (segment.kind === "tools")
      return { ...segment, id: runIds.get(segment) ?? "" };
    if (segment.kind === "work")
      return { ...segment, id: workIds.get(segment) ?? "" };
    if (segment.kind !== "tool") return segment;
    const previous = rowIds.get(segment.id);
    if (previous === undefined || claimed.has(previous)) return segment;
    claimed.add(previous);
    return { ...segment, id: previous };
  });
}

/** The tools that stop the block because the person has to answer something. */
const ASKS_THE_PERSON = new Set([
  "ask_person",
  "computer_request_help",
  "computer_request_secret",
  "computer_request_sign_in",
]);

/** What the transcript knows when it groups: a waiting approval owns its row, outside the block. */
type GroupOptions = {
  pendingApprovals?: ReadonlySet<string>;
  /**
   * False when more than one Bot speaks in the conversation. The turn has no author per item, so a
   * block would swallow one Bot's answer into the other's work; a group keeps the plain tool lines.
   */
  blocks?: boolean;
};

/**
 * One turn, from the person's message to its answer, cut into a block and the rows that must stay
 * outside it.
 *
 * THE LAST ASSISTANT TEXT IS ALWAYS OUTSIDE THE BLOCK (#670). It used to be the answer only when no
 * tool or thought followed it; a call after the report (a delivery, a last write) swallowed the
 * report into the collapsed block. The report now closes the block, and the calls after it are drawn
 * as their own rows instead of starting a second block. A block with no tool or thought in it is not
 * a block at all: its texts are ordinary prose.
 */
function groupTurn(
  items: readonly VisibleChatItem[],
  startedAt: string | undefined,
  isDrawn: (name: string) => boolean,
  options: GroupOptions,
): TranscriptItem[] {
  const workAt = (item: VisibleChatItem) =>
    (item.kind === "reasoning" && options.blocks !== false) ||
    (item.kind === "tool" && foldable(item, isDrawn));
  const coalesced = coalesceTodoListCalls(items);
  const firstWork = coalesced.findIndex(workAt);
  if (firstWork < 0) return [...coalesced];
  const lastText = coalesced.findLastIndex(
    (item) =>
      item.kind === "text" && item.role === "assistant" && !item.interim,
  );
  // A text before any work is a step title, not the turn's answer.
  const answer = lastText > firstWork ? lastText : -1;

  const out: TranscriptItem[] = [];
  let entries: WorkEntry[] = [];
  const close = () => {
    if (entries.length === 0) return;
    const thought = entries.some((entry) => entry.kind === "reasoning");
    const words = entries.some((entry) => entry.kind === "text");
    if (!thought && !words) {
      // A run of tools with no thought and no words keeps the line it always had (#454).
      out.push({
        kind: "tools",
        id: "",
        steps: entries as ToolItem[],
      });
    } else if (entries.some((entry) => entry.kind !== "text")) {
      out.push({ kind: "work", id: "", startedAt, entries });
    } else {
      out.push(...entries);
    }
    entries = [];
  };
  let afterAnswer = false;
  coalesced.forEach((item, index) => {
    if (index === answer) {
      close();
      out.push(item);
      afterAnswer = true;
      return;
    }
    // Calls after the report are rows of their own, not a second collapsed block.
    if (afterAnswer) {
      out.push(item);
      return;
    }
    if (isWorkEntry(item, isDrawn, options)) {
      entries.push(item);
      return;
    }
    close();
    out.push(item);
  });
  close();
  return out;
}

/** Whether one row is part of the work: a thought, a step title, or a tool the app draws as a line. */
function isWorkEntry(
  item: VisibleChatItem,
  isDrawn: (name: string) => boolean,
  options: GroupOptions,
): item is WorkEntry {
  const blocks = options.blocks !== false;
  if (item.kind === "reasoning") return blocks;
  if (item.kind === "text")
    return blocks && item.role === "assistant" && !item.interim;
  if (item.kind !== "tool") return false;
  if (!foldable(item, isDrawn)) return false;
  if (options.pendingApprovals?.has(item.toolCall.id)) return false;
  if (ASKS_THE_PERSON.has(item.toolCall.function.name)) return false;
  if (toolResultFailed(item.result)) return false;
  return true;
}

/**
 * The computer tools the work block draws as its own read, edit and command rows (#670).
 *
 * These have a renderer of their own, so `isDrawn` would keep them out of the block and a turn that
 * read a file then ran a command became several "1 step" blocks. The block already classifies them
 * (`READ_TOOLS`/`EDIT_TOOLS`/`COMMAND_TOOLS`); they fold here as the `host_*` ones do.
 */
const WORK_BLOCK_COMPUTER_TOOLS = new Set([
  "computer_read_file",
  "computer_edit_file",
  "computer_write_file",
  "computer_run_command",
]);

function foldable(item: ToolItem, isDrawn: (name: string) => boolean): boolean {
  if (isBrowserStep(item)) return true;
  const name = item.toolCall.function.name;
  const args = item.toolCall.function.arguments;
  if (codingLook(name, args) !== null) return true;
  /*
   * A subtask is work, like a search, so it folds into the same line. It used to be drawn as a card
   * of its own, task and answer and steps, and a Bot that started three of them beside a search put
   * five boxes between a question and its answer. Its row opens to all of that instead.
   */
  if (name === SUBAGENT_TOOL) return true;
  // Another harness's tool under one of Claude Code's names is not drawn as Claude Code's.
  if (
    !name.startsWith("mcp__") &&
    isDrawn(name) &&
    !foreignCodingCall(name, args) &&
    !WORK_BLOCK_COMPUTER_TOOLS.has(name)
  )
    return false;
  /*
   * The app-access card is drawn from a server tool's answer, so no renderer registers it and the
   * registry cannot say so. Never folded — not even while its answer is still on the way, or the
   * card would land inside a group and then jump out of it.
   */
  if (name === SHOW_APP_ACCESS_TOOL) return false;
  return !asksThePerson(item.result);
}

const NOTHING_DRAWN: readonly { name: string }[] = [];

/**
 * Whether the app draws a tool itself, read from the chat library's own renderer registry.
 *
 * Read from the registry rather than kept as a list here, because every `useRenderTool` and
 * `useFrontendTool` already registers its name there, and a list would fall behind the first tool
 * added without it. Taken from the context directly, not through `useCopilotKit`, because that
 * throws outside a provider and the transcript is drawn without one in places. With no provider
 * nothing is drawn. A `*` renderer draws every tool it is asked about, so nothing outside MCP folds.
 */
export function useDrawnTool(): (name: string) => boolean {
  const copilotkit = useContext(CopilotKitContext)?.copilotkit;
  const subscribe = useCallback(
    (onChange: () => void) =>
      copilotkit
        ? copilotkit.subscribe({ onRenderToolCallsChanged: onChange })
            .unsubscribe
        : () => {},
    [copilotkit],
  );
  const renderers = useSyncExternalStore(
    subscribe,
    () => copilotkit?.renderToolCalls ?? NOTHING_DRAWN,
  );
  return useMemo(() => {
    const names = new Set(renderers.map((renderer) => renderer.name));
    return names.has("*") ? () => true : (name) => names.has(name);
  }, [renderers]);
}

/**
 * Whether this refusal is a question for the person rather than a line about what a Bot did.
 *
 * Both of these draw a card with something to press — a Team Bot asking to act as them, and an app
 * they cannot use yet (not connected, lost at the vendor, or a team account nobody connected) — and neither may sit behind a disclosure for the same reason: a question
 * nobody can see is a conversation that has stopped without saying so.
 */
function asksThePerson(result: string | undefined): boolean {
  if (result === undefined) return false;
  const answer = asText(result);
  if (!answer.startsWith(REFUSAL_MARKER)) return false;
  const body = answer.slice(REFUSAL_MARKER.length).trim();
  return readTeamBotConsent(body) !== null || readConnectPrompt(body) !== null;
}

/** The app a tool item draws a card for, or null when it draws none. */
function cardApp(item: ToolItem): string | null {
  if (item.result === undefined) return null;
  const answer = asText(item.result);
  const prompt = answer.startsWith(REFUSAL_MARKER)
    ? readConnectPrompt(answer.slice(REFUSAL_MARKER.length).trim())
    : item.toolCall.function.name === SHOW_APP_ACCESS_TOOL
      ? readConnectPrompt(answer)
      : null;
  return prompt?.serverId ?? null;
}

/**
 * One card per app per turn.
 *
 * A refused call already draws the app's card, and a Bot told to show the card for an app it cannot
 * use often calls `show_app_access` for the same app straight after, which drew the same card again.
 * The refused call is kept, because it is what the Bot did; a later `show_app_access` for an app
 * whose card that turn already drew is dropped. A person's next message starts a new turn.
 */
export function dropRepeatedAppCards(
  items: readonly VisibleChatItem[],
): VisibleChatItem[] {
  const drawn = new Set<string>();
  return items.filter((item) => {
    if (item.kind === "text" && item.role === "user") drawn.clear();
    if (item.kind !== "tool") return true;
    const app = cardApp(item);
    if (app === null) return true;
    const repeat =
      drawn.has(app) && item.toolCall.function.name === SHOW_APP_ACCESS_TOOL;
    drawn.add(app);
    return !repeat;
  });
}

type StepKind =
  | "search"
  | "fetch"
  | "browser"
  | "connector"
  | "tool"
  // A coding harness's reads and searches, counted as Claude Code counts them.
  | "file"
  | "pattern"
  | "directory"
  // Part of the work given to a subagent: a fresh run of the same Bot. See `SubtaskStep`.
  | "subtask";

export type StepDetails = {
  id: string;
  kind: StepKind;
  label: string;
  /** What it was done to: a query, a page, a connector. Muted beside the label. */
  detail?: string;
  href?: string;
  pending: boolean;
  failed: boolean;
  refused: boolean;
  /**
   * Under way when its run was cut off, so nobody knows how it ended. Neither done, failed nor still
   * running: it is named as it was while under way, and counted apart from what the run did.
   * Ported from CopilotKit/OpenBot, #1696 and #2235 (MIT).
   */
  interrupted?: boolean;
  reason?: string;
  /** Pages a browser step opened, or a fetch read; zero for anything else. */
  pages: number;
  /** The connector a connector step reached, said the way a person would. */
  connector?: string;
  /**
   * The attached file a `read_attachment` step read part of: its id, name when the answer carries
   * one, and how many parts this row stands for.
   */
  attachment?: { id: string; name?: string; parts: number };
  /**
   * A connector step whose own label already says what it did, so the line reads label then detail
   * instead of leading with the app's name ("Read the next part of an answer  … part 2 of 3").
   */
  ownLine?: boolean;
  /** The vendored mark for that connector, when `shared/marks` has one. */
  mark?: string;
  inputs: [string, string][];
  output?: string;
  /** The output is a file, a command's output or a search's matches: drawn as it came, not as markdown. */
  verbatim?: boolean;
  /**
   * The pages a web search found or a page read returned, read out of the provider's answer. When
   * set, the step opens to these and nothing else: its inputs were the model's (an objective, a
   * session id) and its output was the provider's JSON.
   */
  sources?: ResearchSource[];
  /** A subtask's own facts, which its row reads to find and draw the steps it took. */
  subtask?: {
    toolCallId: string;
    task?: string;
    /** Null while it works, after a turn that stopped before it answered, or when it was refused. */
    result: SubagentResult | null;
  };
};

function objectOf(value: string | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value ?? "");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * The name of the attached file a `read_attachment` step read part of, from the server's answer
 * (`{ attachment_id, name, offset, text, next_offset, total_length }`), or undefined while it runs or
 * when it was refused. One reading for a step on a line of its own and one folded with others.
 */
export function attachmentReadName(
  answer: string | undefined,
): string | undefined {
  const read = objectOf(answer);
  return typeof read.name === "string" && read.name.trim()
    ? read.name.trim()
    : undefined;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (Array.isArray(value)) {
      const found = value.find(
        (entry): entry is string => typeof entry === "string" && !!entry.trim(),
      );
      if (found) return found.trim();
    }
  }
  return undefined;
}

function urlsOf(args: Record<string, unknown>): string[] {
  const urls = Array.isArray(args.urls) ? args.urls : [args.url];
  return urls.filter(
    (url): url is string => typeof url === "string" && !!url.trim(),
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** A value from a tool's arguments, short enough for one line. */
function inputValue(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}

/**
 * The arguments a step lists when it is opened, as a person reads them.
 *
 * A folder step's `grantId` is the id OpenBot gave the folder grant ("host-grant-74138-…"), written
 * for the model; the line already names the file, and Settings > Computer the folder. Listed, an
 * opened "Save a file" read "grantId  host-grant-74138-1794115092137885000" above the file's path.
 */
function readableInputs(
  name: string,
  args: Record<string, unknown>,
): [string, string][] {
  return Object.entries(args)
    .filter(([key]) => !(name.startsWith("host_") && key === "grantId"))
    .map(([key, value]) => [key, inputValue(value)] as [string, string]);
}

export function stepDetails(step: ToolItem): StepDetails {
  return detailsOf(step, NO_FOLDERS);
}

/** No folder names: one value, so a step read with none is read once (`detailsOf`). */
export const NO_FOLDERS: FolderNames = new Map();

/** `stepDetails`, naming a folder step's folder from the conversation's folder names. */
export function stepDetailsIn(
  folders: FolderNames,
): (step: ToolItem) => StepDetails {
  return (step) => detailsOf(step, folders);
}

/**
 * EACH STEP READ ONCE FOR AS LONG AS IT STAYS THE SAME. Every draw of a turn's line reads every step
 * of it (`WorkLine`), and a turn of 1,700 steps was read again in full at every event, its results
 * decoded and its tools named each time (the nightly soak's sampling profile). A step is read again
 * only when its call, its result, or what it is read with changes. Kept by call id for each way of
 * reading it (the folder names), so the line and the rows that read the same step differently never
 * put each other's out. The oldest let go first past {@link DETAILS_KEPT}.
 *
 * Ported from CopilotKit/OpenBot #3343 (MIT).
 */
type KeptDetails = {
  name: string;
  args: string;
  result: string | undefined;
  details: StepDetails;
};
const detailsKept = new WeakMap<FolderNames, Map<string, KeptDetails>>();
const DETAILS_KEPT = 8_192;

function keptFor(folders: FolderNames): Map<string, KeptDetails> {
  let kept = detailsKept.get(folders);
  if (!kept) {
    kept = new Map();
    detailsKept.set(folders, kept);
  }
  return kept;
}

function detailsOf(step: ToolItem, folders: FolderNames): StepDetails {
  const kept = keptFor(folders);
  const key = step.id;
  const known = kept.get(key);
  const { name, arguments: args } = step.toolCall.function;
  if (
    known &&
    known.name === name &&
    known.args === args &&
    known.result === step.result
  )
    return known.details;
  const details = readDetails(step, folders);
  kept.delete(key);
  if (kept.size >= DETAILS_KEPT) {
    const oldest = kept.keys().next().value;
    if (oldest !== undefined) kept.delete(oldest);
  }
  kept.set(key, { name, args, result: step.result, details });
  return details;
}

function readDetails(step: ToolItem, folders: FolderNames): StepDetails {
  if (cutOffStep(step.result)) {
    // Read as the step it was while under way, then marked: what the Bot was told is not shown.
    const { result: _told, ...underWay } = step;
    const details = readDetails(underWay as ToolItem, folders);
    const { subtask: _subtask, ...rest } = details;
    return {
      ...rest,
      // A subtask's own row reads its result; a cut-off one has none, so it is an ordinary step.
      kind: details.kind === "subtask" ? "tool" : details.kind,
      pending: false,
      failed: false,
      refused: false,
      interrupted: true,
      pages: 0,
      output: CUT_OFF_SENTENCE,
    };
  }
  const args = objectOf(step.toolCall.function.arguments);
  const inputs = readableInputs(step.toolCall.function.name, args);
  if (isBrowserStep(step)) {
    const browser = browserStepDetails(step);
    return {
      id: step.id,
      kind: "browser",
      label: browser.label ?? "Used the browser",
      ...(browser.title ? { detail: browser.title } : {}),
      ...(browser.href ? { href: browser.href } : {}),
      pending: browser.pending,
      failed: browser.failed,
      refused: false,
      ...(browser.reason ? { reason: browser.reason } : {}),
      pages: browser.visited ? 1 : 0,
      inputs,
    };
  }

  const name = step.toolCall.function.name;
  if (name === SUBAGENT_TOOL) return subtaskDetails(step, args);
  const look = codingLook(name, step.toolCall.function.arguments);
  if (look !== null) {
    // Running whenever it has no result: whether the turn still is, the step's status says.
    const outcome = codingOutcome(step.result, true);
    const { label, detail } = lookStep(name, args, look, outcome);
    const output = outcome.text.replace(/\s+$/, "");
    return {
      id: step.id,
      kind: look,
      label,
      ...(detail ? { detail } : {}),
      pending: step.result === undefined,
      failed: outcome.state === "failed",
      refused: false,
      pages: 0,
      inputs: [],
      ...(output ? { output, verbatim: true } : {}),
    };
  }
  const answer = step.result === undefined ? undefined : asText(step.result);
  // Behind the marker, or a step the person declined on the conversation's card. See `refusalOf`.
  const reason = refusalOf(answer);
  const refused = reason !== undefined;
  // A refusal is said in the person's words, never in the sentence written for the Bot.
  // An outside-content result (a search, a page, a file, command output) is drawn as its summary.
  // A long answer's part is the app's own text, without OpenBot's note to the Bot after it.
  const part = answer === undefined ? undefined : withoutPartNote(answer);
  const body = refused
    ? outcomeForPerson(reason)
    : answer === undefined
      ? undefined
      : forPerson(part?.text ?? answer);
  // A tool whose answer is for the model, not the person; see `ServerToolLine`.
  const own = answersTheModel(name);
  // A tool the Bot was never offered: the runtime's answer lists every tool it has, for the model.
  const unoffered = unofferedTool(step.result);
  const outcome = {
    id: step.id,
    pending: step.result === undefined,
    failed: !refused && (unoffered || toolResultFailed(step.result)),
    refused,
    // Neither what it was given nor what it said: both were for the model (a tool search's query
    // and limit), so the line says what it did and does not open.
    inputs: own ? [] : inputs,
    ...(body && !own && folderStepBody(name, body)
      ? {
          output: unoffered
            ? UNOFFERED_TOOL_SENTENCE
            : (folderStepBody(name, body) ?? ""),
        }
      : {}),
  };
  // A folder step names its file and folder ("todo.txt in share"), never a grant id.
  const folderSubject = folderStepSubject(name, args, folders);
  // Reading part of a file attached to the conversation: a file, named by the answer.
  if (name === READ_ATTACHMENT_TOOL) {
    const id =
      typeof args.attachment_id === "string" ? args.attachment_id : step.id;
    const fileName = attachmentReadName(answer);
    return {
      ...outcome,
      kind: "file",
      label:
        (refused ? ownToolAttempt(name) : null) ??
        readToolName(name, outcome.pending).label,
      ...(fileName ? { detail: fileName } : {}),
      attachment: { id, ...(fileName ? { name: fileName } : {}), parts: 1 },
      pages: 0,
    };
  }
  // Reading on a long answer's part: the app's own answer, in words, not the model's call.
  if (name === READ_RESULT_PART) {
    const app = appOfRead(args);
    const detail = partRead(args, part);
    return {
      ...outcome,
      label: "Read the next part of an answer",
      ...(detail ? { detail } : {}),
      // What it was given is for the model: the read's tool name and arguments, and a number.
      inputs: [],
      pages: 0,
      // The part it read, in the app's own words: the step opens to them.
      ...(part?.text ? { output: part.text } : {}),
      // The folded line still counts it with the app's answer, read on.
      kind: "connector",
      ...(app
        ? { connector: connectorName(app), ownLine: true }
        : { kind: "tool" }),
    };
  }
  // Not a connector: one of this deployment's own tools, or one an external agent runs itself.
  // Named in words, never as an identifier.
  if (!name.startsWith("mcp__")) {
    const named = readToolName(name, outcome.pending);
    const mark = named.connector ? connectorMarkId(named.connector) : null;
    return {
      ...outcome,
      kind: "tool",
      // Beside "Blocked", what was tried: "Save a file", not "Saved a file", which did not happen.
      label: (refused ? ownToolAttempt(name) : null) ?? named.label,
      ...(named.connector ? { connector: named.connector } : {}),
      ...(mark ? { mark } : {}),
      ...(folderSubject ? { detail: folderSubject } : {}),
      pages: 0,
    };
  }

  const [, server = "", ...rest] = name.split("__");
  const role = researchRoleOfTool(server, rest.join("__"));
  const { label, detail } = readToolName(name);
  const urls = role === "fetch" ? urlsOf(args) : [];
  const sources =
    role && !outcome.failed && !refused && body
      ? readResearchSources(body)
      : null;
  const base = { ...outcome, label, ...(sources ? { sources } : {}) };
  if (role === "search") {
    const query = firstString(
      args.query,
      args.objective,
      args.search_queries,
      args.queries,
    );
    return {
      ...base,
      kind: "search",
      ...(query ? { detail: query } : {}),
      pages: 0,
    };
  }
  if (role === "fetch") {
    const [first, ...more] = urls;
    const href = first && /^https?:\/\//.test(first) ? first : undefined;
    return {
      ...base,
      kind: "fetch",
      ...(first
        ? {
            detail: more.length
              ? `${hostOf(first)} and ${more.length} more`
              : hostOf(first),
          }
        : {}),
      ...(href && !more.length ? { href } : {}),
      pages: Math.max(urls.length, 1),
    };
  }
  const mark = connectorMarkId(server);
  return {
    ...base,
    kind: "connector",
    ...(detail ? { detail } : {}),
    pages: 0,
    connector: connectorName(server),
    ...(mark ? { mark } : {}),
  };
}

/**
 * Which answer a `read_result_part` step read on in, and which part, in words: "Get transcript on
 * Fireflies, part 2 of 3". The call names the read by the tool's name the Bot was offered, which
 * for a Bot at an address has no `mcp__` in front (`server__tool`), and the part by its number; how
 * many there are is in the note after the part it read.
 *
 * Ported from CopilotKit/OpenBot, #2612 (MIT).
 */
function readOf(args: Record<string, unknown>): string {
  const tool = typeof args.tool === "string" ? args.tool.trim() : "";
  return tool.startsWith("mcp__") || !tool.includes("__")
    ? tool
    : `mcp__${tool}`;
}

/** The app whose answer a `read_result_part` step read on in, by its key, when it is an app's. */
function appOfRead(args: Record<string, unknown>): string | undefined {
  const [prefix, server] = readOf(args).split("__");
  return prefix === "mcp" && server ? server : undefined;
}

/** The words beside a `read_result_part` step: see `readOf`. */
function partRead(
  args: Record<string, unknown>,
  part: { part?: number; parts?: number } | undefined,
): string | undefined {
  const whole = readOf(args);
  const read = whole ? readToolName(whole) : undefined;
  const named = read
    ? read.detail
      ? `${read.label} on ${read.detail}`
      : read.label
    : undefined;
  const number =
    part?.part ??
    (typeof args.part === "number"
      ? args.part
      : typeof args.part === "string" && /^\d+$/.test(args.part.trim())
        ? Number(args.part)
        : undefined);
  const which =
    number === undefined
      ? undefined
      : part?.parts
        ? `part ${number} of ${part.parts}`
        : `part ${number}`;
  if (named && which) return `${named}, ${which}`;
  return (
    named ??
    (which ? which.charAt(0).toUpperCase() + which.slice(1) : undefined)
  );
}

/**
 * A subtask as a step: what it was asked to do, and how it ended.
 *
 * Stopping before an action that needs approval is not a failure. Nothing was done, and the Bot that
 * started it does that action itself, in the conversation, where the person is asked. So the row
 * says it was handed back and nothing more urgent: the approval card, when there is one, is the
 * Bot's own, further down.
 */
function subtaskDetails(
  step: ToolItem,
  args: Record<string, unknown>,
): StepDetails {
  const task =
    typeof args.task === "string" && args.task.trim()
      ? args.task.trim()
      : undefined;
  const answer = step.result === undefined ? undefined : asText(step.result);
  const refused = answer?.startsWith(REFUSAL_MARKER) ?? false;
  const result =
    answer === undefined || refused ? null : readSubagentResult(answer);
  const output = refused
    ? answer?.slice(REFUSAL_MARKER.length).trim()
    : result && "answer" in result
      ? result.answer
      : result && "error" in result
        ? result.error
        : undefined;
  return {
    id: step.id,
    kind: "subtask",
    label: "Subagent",
    ...(task ? { detail: task } : {}),
    pending: answer === undefined,
    failed:
      !refused &&
      answer !== undefined &&
      (result === null || "error" in result),
    refused,
    pages: 0,
    inputs: [],
    ...(output ? { output } : {}),
    subtask: {
      toolCallId: step.toolCall.id,
      ...(task ? { task } : {}),
      result,
    },
  };
}

function joinPhrases(phrases: string[]): string {
  if (phrases.length <= 1) return phrases[0] ?? "";
  return `${phrases.slice(0, -1).join(", ")} and ${phrases.at(-1)}`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The site a page is on, as people say it: the host without `www.`. Empty when the address is not one. */
function siteOf(href: string | undefined): string {
  if (!href) return "";
  try {
    const { hostname, protocol } = new URL(href);
    if (protocol !== "http:" && protocol !== "https:") return "";
    return hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * What a group of steps did, as one phrase: "Searched the web and read 2 pages".
 *
 * Counted by kind rather than listed, because the list is what the line opens to. Research is
 * never attributed to a provider; a connector is named, because which system was reached is the
 * person's own fact.
 */
type Translate = (
  key: string,
  options: Record<string, unknown> & { defaultValue: string },
) => string;

/** The English sentence a caller with no catalogue gets, so a test and a log still read. */
const englishOnly: Translate = (_key, options) => options.defaultValue;

export function summarise(
  all: readonly StepDetails[],
  t: Translate = englishOnly,
): string {
  // A step cut off under way is not something the run did. The line counts it beside this.
  const steps = all.filter((step) => !step.interrupted);
  if (steps.length === 0 && all.length > 0)
    return all.length === 1
      ? t("1 step interrupted", { defaultValue: "1 step interrupted" })
      : t("{{count}} steps interrupted", {
          count: all.length,
          defaultValue: `${all.length} steps interrupted`,
        });
  const of = (kind: StepKind) => steps.filter((step) => step.kind === kind);
  const say = (
    key: string,
    options: Record<string, unknown>,
    fallback: string,
  ) => t(key, { ...options, defaultValue: fallback });
  const phrases: string[] = [];
  // Claude Code's own words for a run of reads and searches.
  const files = of("file").length;
  if (files)
    phrases.push(
      say(
        "read {{count}} file",
        { count: files },
        `read ${plural(files, "file", "files")}`,
      ),
    );
  const patterns = of("pattern").length;
  if (patterns)
    phrases.push(
      say(
        "searched for {{count}} pattern",
        { count: patterns },
        `searched for ${plural(patterns, "pattern", "patterns")}`,
      ),
    );
  const directories = of("directory").length;
  if (directories)
    phrases.push(
      say(
        "listed {{count}} directory",
        { count: directories },
        `listed ${plural(directories, "directory", "directories")}`,
      ),
    );
  if (of("search").length)
    phrases.push(say("searched the web", {}, "searched the web"));
  const read = of("fetch").reduce((sum, step) => sum + step.pages, 0);
  if (read)
    phrases.push(
      say(
        "read {{count}} page",
        { count: read },
        `read ${plural(read, "page", "pages")}`,
      ),
    );
  const browser = of("browser");
  const browsed = browser.reduce((sum, step) => sum + step.pages, 0);
  // One site is named, as a person would say where they went: "Browsed example.com", "Browsed 3 pages on gov.uk".
  const sites = [
    ...new Set(
      browser.filter((step) => step.pages > 0).map((step) => siteOf(step.href)),
    ),
  ];
  const site = sites.length === 1 ? sites[0] : undefined;
  if (browsed && site)
    phrases.push(
      browsed === 1
        ? say("browsed {{site}}", { site }, `browsed ${site}`)
        : say(
            "browsed {{count}} page on {{site}}",
            { count: browsed, site },
            `browsed ${plural(browsed, "page", "pages")} on ${site}`,
          ),
    );
  else if (browsed)
    phrases.push(
      say(
        "browsed {{count}} page",
        { count: browsed },
        `browsed ${plural(browsed, "page", "pages")}`,
      ),
    );
  else if (browser.length)
    phrases.push(say("used the browser", {}, "used the browser"));
  const connectors = [
    ...new Set(of("connector").map((step) => step.connector ?? "")),
  ].filter(Boolean);
  if (connectors.length === 1) {
    const name = connectors[0] as string;
    phrases.push(
      say(
        "used {{name}}",
        { name: t(name, { defaultValue: name }) },
        `used ${name}`,
      ),
    );
  } else if (connectors.length > 1)
    phrases.push(
      say(
        "used {{count}} connector",
        { count: connectors.length },
        `used ${plural(connectors.length, "connector", "connectors")}`,
      ),
    );
  const subtasks = of("subtask").length;
  if (subtasks)
    phrases.push(
      say(
        "ran {{count}} subagent",
        { count: subtasks },
        subtasks === 1 ? "ran a subagent" : `ran ${subtasks} subagents`,
      ),
    );
  const tools = of("tool").length;
  if (tools)
    phrases.push(
      say(
        "used {{count}} tool",
        { count: tools },
        `used ${plural(tools, "tool", "tools")}`,
      ),
    );
  const sentence = joinPhrases(phrases);
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

const KIND_ICONS = {
  search: IconSearch,
  fetch: IconFileText,
  browser: IconWorld,
  connector: IconPlug,
  tool: IconTool,
  file: IconFileText,
  pattern: IconSearch,
  directory: IconFolder,
  subtask: IconSubtask,
} as const;

export function StepIcon({
  kind,
  mark,
  name,
  size = "size-4",
}: {
  kind: StepKind;
  /** A connector's vendored mark. Drawn instead of the kind's icon when it exists. */
  mark?: string;
  name?: string;
  size?: string;
}) {
  if (mark) return <BrandMark className={size} id={mark} name={name ?? mark} />;
  /*
   * An app with no vendored mark keeps its initial, never the generic key: a list of "Gmail" and
   * "Shopify" rows all showing the same key says nothing about which app was reached.
   */
  if (name)
    return (
      <span className={`${size} flex shrink-0 items-center justify-center`}>
        <AppInitial name={name} />
      </span>
    );
  const Icon = KIND_ICONS[kind];
  return <Icon aria-hidden className={`${size} shrink-0`} stroke={2} />;
}

/**
 * One small icon per kind of step, overlapped, in the order they first happened.
 *
 * The first is drawn on top. Drawn the other way, each circle's ring cuts into the icon before it,
 * and a magnifying glass with its handle cut off reads as the letter C.
 */
function IconStack({
  kinds,
  app,
  site,
}: {
  kinds: StepKind[];
  /** The group's only app, whose mark replaces the stack: two apps keep the stack. */
  app?: string;
  /**
   * The one page the group went to, when there is exactly one browser step (#457). Its site's mark
   * takes the world's place, so a line that opened google.com reads as Google instead of as "the
   * browser". A site with no vendored mark keeps the world, which is the README's rule.
   */
  site?: string;
}) {
  if (app)
    return (
      <span aria-hidden className="flex items-center">
        <span className="relative flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground ring-2 ring-background">
          <StepIcon
            kind="tool"
            mark={connectorMarkId(app) ?? undefined}
            name={app}
            size="size-4"
          />
        </span>
      </span>
    );
  const mark = site ? siteMarkId(site) : null;
  if (mark && kinds.length === 1 && kinds[0] === "browser")
    return (
      <span aria-hidden className="flex items-center">
        <span className="relative flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground ring-2 ring-background">
          <BrandMark className="size-4" id={mark} name={mark} />
        </span>
      </span>
    );
  return (
    <span aria-hidden className="flex items-center">
      {kinds.map((kind, index) => (
        <span
          key={kind}
          style={{ zIndex: kinds.length - index }}
          className={`relative flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground ring-2 ring-background ${
            index > 0 ? "-ml-1.5" : ""
          }`}
        >
          <StepIcon kind={kind} size="size-4" />
        </span>
      ))}
    </span>
  );
}

export function StepStatus({
  step,
  active,
}: {
  step: StepDetails;
  active: boolean;
}) {
  const { t } = useTranslation();
  if (step.pending)
    return (
      <span className="shrink-0 text-muted-foreground">
        {active ? t("In progress") : t("Not completed")}
      </span>
    );
  if (step.interrupted)
    return (
      <span className="shrink-0 text-muted-foreground">{t("Interrupted")}</span>
    );
  if (step.refused)
    return <span className="shrink-0 text-destructive">{t("Blocked")}</span>;
  if (step.failed)
    return (
      <span className="shrink-0 text-amber-600 dark:text-amber-500">
        {t("Didn't work")}
      </span>
    );
  return null;
}

/** One step, as a folded line opens to it. Also how a subtask's card lists the steps it took. */
export function StepRow({
  step,
  active,
}: {
  step: StepDetails;
  active: boolean;
}) {
  const { t, i18n } = useTranslation();
  // What the step got back is drawn once the step is opened; a long turn's thousands are not.
  // Ported from CopilotKit/OpenBot, #2782 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
  const contents = useDrawnOnceOpened(false);
  if (step.kind === "subtask")
    return <SubtaskStep active={active} step={step} />;
  /*
   * The step still working shimmers, as the group's own line does while it runs. "In progress" in
   * muted text beside a label drawn exactly like the finished steps above it read as one more static
   * row: a person watching four "Fetch emails" lines and a fifth with no result took the Bot for dead.
   */
  const running = active && step.pending;
  const label = t(step.label);
  /*
   * A connector leads its action with the app's own name, as a person says it: "Gmail: buscar
   * e-mails", not "Fetch emails gmail". The raw server key never reaches the line.
   */
  const action = i18n.language.startsWith("en") ? label : lowerFirst(label);
  const shown = step.connector
    ? step.ownLine
      ? action
      : `${t(step.connector, { defaultValue: step.connector })}: ${action}`
    : label;
  const line = (
    <span className="flex min-w-0 items-center gap-2">
      <StepIcon kind={step.kind} mark={step.mark} name={step.connector} />
      <span className={running ? "shrink-0 tool-line-running" : "shrink-0"}>
        {shown}
      </span>
      {step.href ? (
        <a
          href={step.href}
          target="_blank"
          rel="noopener noreferrer"
          className="truncate text-muted-foreground underline decoration-muted-foreground/40 underline-offset-2 hover:decoration-current"
        >
          {step.detail ?? step.href}
        </a>
      ) : step.detail && (!step.connector || step.ownLine) ? (
        <span className="truncate text-muted-foreground">{step.detail}</span>
      ) : null}
      <StepStatus step={step} active={active} />
    </span>
  );
  const reason =
    step.failed && step.kind === "browser" ? (
      <p className="mt-0.5 pl-6 text-destructive">
        {step.reason ?? "Couldn't finish this step."}
      </p>
    ) : null;
  // A browser step says everything it has in its line. Anything else opens to what it was given
  // and what came back, which no other place in the transcript shows.
  if (step.kind === "browser" || (!step.inputs.length && !step.output))
    return (
      <li className="min-w-0">
        {line}
        {reason}
      </li>
    );
  return (
    <li className="min-w-0">
      <details className="tool-line min-w-0" onToggle={contents.onToggle}>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a summary is its details' own control; the press only draws what it opens to (`useDrawnOnceOpened`). */}
        <summary
          className="flex cursor-pointer list-none items-center gap-1.5"
          onClick={contents.onSummaryClick}
        >
          <span
            aria-hidden
            className="tool-line-chevron shrink-0 text-muted-foreground motion-safe:transition-transform"
          >
            <IconChevronRight className="size-3.5" />
          </span>
          {line}
        </summary>
        {contents.drawn ? (
          <div className="mt-1.5 space-y-2 pl-5">
            {step.sources ? (
              <ResearchResults
                label={
                  RESEARCH_RESULTS_LABELS[
                    step.kind === "search" ? "search" : "fetch"
                  ]
                }
                sources={step.sources}
              />
            ) : null}
            {step.inputs.length && !step.sources ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted-foreground">
                {step.inputs.map(([key, value]) => (
                  <div className="contents" key={key}>
                    <dt>{key}</dt>
                    <dd className="min-w-0 break-words text-foreground/80">
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {step.output && !step.sources ? (
              <StepOutput
                output={step.output}
                stepId={step.id}
                verbatim={step.verbatim}
              />
            ) : null}
          </div>
        ) : null}
      </details>
    </li>
  );
}

/**
 * The "Apagou · Desfazer" line, at the step that deleted the file (#625 r2).
 *
 * The undo route gives the file's name and the conversation, not the tool call. The line is drawn
 * under the tool row whose command names that file, so it reads where the action happened instead
 * of floating above the composer. A row with no matching command (a read, a write) draws nothing.
 */
export function ToolUndoLine({
  threadId,
  steps,
}: {
  threadId?: string;
  steps: readonly {
    toolCall: { function: { arguments: string } };
  }[];
}) {
  const client = useContext(QueryClientContext);
  if (!client) return null;
  return <ToolUndoLineQuery steps={steps} threadId={threadId} />;
}

function ToolUndoLineQuery({
  threadId,
  steps,
}: {
  threadId?: string;
  steps: readonly {
    toolCall: { function: { arguments: string } };
  }[];
}) {
  const undos = useQuery(approvalUndosQueryOptions());
  if (!threadId || undos.error) return null;
  const commands = steps.flatMap((step) => {
    const args = objectOf(step.toolCall.function.arguments);
    return typeof args.command === "string" ? [args.command] : [];
  });
  const view = (undos.data ?? []).find(
    (entry) =>
      entry.threadId === threadId &&
      commands.some((command) => command.includes(entry.allowedWithUndo.label)),
  );
  return view ? <TrashUndoLine view={view} /> : null;
}

/**
 * What a step got back, in a soft box cut to a few lines and faded at the foot, with Show all to
 * read the rest. Not a scrolling box: inside the group's own list, a second scrollbar beside the
 * first was the hardest thing on the screen to read past.
 */
export function StepOutput({
  output,
  stepId,
  verbatim,
}: {
  output: string;
  stepId?: string;
  verbatim?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (stepId) readBackWhenCut(stepId);
  }, [stepId]);
  const [long, setLong] = useState(false);
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (element) setLong(element.scrollHeight > element.clientHeight + 1);
  }, []);
  return (
    <div className="rounded-md bg-muted/50 px-3 py-2">
      <div
        className={`relative ${open ? "" : "max-h-40 overflow-hidden"}`}
        ref={measure}
      >
        {verbatim ? (
          <pre className="font-mono whitespace-pre-wrap break-words">
            {output}
          </pre>
        ) : (
          <div className="[&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:text-xs [&_h1]:font-medium [&_h2]:font-medium [&_h3]:font-medium">
            <Streamdown
              components={markdownComponents}
              plugins={markdownPlugins}
            >
              {forDisplay(output)}
            </Streamdown>
          </div>
        )}
        {long && !open ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-muted to-transparent" />
        ) : null}
      </div>
      {long ? (
        <button
          className="mt-1 text-muted-foreground hover:text-foreground"
          onClick={() => setOpen(!open)}
          type="button"
        >
          {open ? t("Show less") : t("Show all")}
        </button>
      ) : null}
    </div>
  );
}

export function ToolActivity({
  group,
  active,
}: {
  group: ToolGroup;
  /** This is the newest row of a turn still in flight, so a step without a result is running. */
  active: boolean;
}) {
  const { t, i18n } = useTranslation();
  const folders = useContext(FolderNamesContext);
  const steps = group.steps.map(stepDetailsIn(folders));
  const running = active && steps.some((step) => step.pending);
  const current = steps.find((step) => step.pending);
  const working = steps.filter(
    (step) => step.pending && step.kind === "subtask",
  ).length;
  const issues = steps.filter((step) => step.failed || step.refused).length;
  // Said beside what the run did, unless the line itself already says every step was interrupted.
  const interrupted = steps.every((step) => step.interrupted)
    ? 0
    : steps.filter((step) => step.interrupted).length;
  const kinds = [...new Set(steps.map((step) => step.kind))];
  const apps = [
    ...new Set(
      steps
        .map((step) => step.connector)
        .filter((app): app is string => Boolean(app)),
    ),
  ];
  /*
   * A PÍLULA "Usou o navegador" COM A LOGO DO SITE (#457). Um grupo só de navegação mostra a marca
   * do único site que abriu, no lugar do globo: a referência do CEO desenha a logo, e um globo numa
   * linha que diz "google.com" não diz nada. Uma só fonte, porque com duas o globo é a resposta
   * honesta — a linha não escolhe entre sites.
   */
  const browserLinks = steps.filter(
    (step) => step.kind === "browser" && step.href,
  );
  const browserSite =
    kinds.length === 1 && kinds[0] === "browser" && browserLinks.length === 1
      ? siteOf(browserLinks[0]?.href)
      : undefined;
  // The folded line draws its own steps, so a waiting approval gets its card beside it, not inside.
  return (
    <>
      <ToolLine
        bare
        // The step lines stay visible while folded: a subtask's progress and a running step are
        // the person's signal. What each step got back is lazy in `StepRow`.
        icon={
          <IconStack
            kinds={kinds}
            app={apps.length === 1 ? apps[0] : undefined}
            site={browserSite}
          />
        }
        label={
          running && working
            ? working === 1
              ? t("Working with a subagent…")
              : t("Working with {{count}} subagents…", { count: working })
            : running && current
              ? `${current.connector ? `${t(current.connector, { defaultValue: current.connector })}: ` : ""}${current.connector && !i18n.language.startsWith("en") ? lowerFirst(t(current.label)) : t(current.label)}…`
              : summarise(steps, (key, options) =>
                  t(key, options as Record<string, unknown>),
                )
        }
        detail={
          [
            issues
              ? t(issues === 1 ? "{{count}} issue" : "{{count}} issues", {
                  count: issues,
                })
              : null,
            interrupted
              ? t("{{count}} interrupted", { count: interrupted })
              : null,
          ]
            .filter(Boolean)
            .join(" · ") || undefined
        }
        running={running}
      >
        <ol className="space-y-2 py-1">
          {steps.map((step) => (
            <StepRow key={step.id} step={step} active={active} />
          ))}
        </ol>
      </ToolLine>
      <PendingApprovals
        toolCallIds={group.steps.map((step) => step.toolCall.id)}
      />
    </>
  );
}
