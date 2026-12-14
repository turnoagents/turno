import type { ActivityMessage, Message } from "@ag-ui/core";
import {
  useCopilotKit,
  useRenderActivityMessage,
  useRenderToolCall,
} from "@copilotkit/react-core/v2";
import {
  readConnectPrompt,
  SHOW_APP_ACCESS_TOOL,
} from "@openbot/shared/connect-prompt";
import type { DeliveredFilePart } from "@openbot/shared/delivered-file";
import { answeredBy } from "@openbot/shared/handoff-markers";
import type { PageDocument } from "@openbot/shared/pages";
import { READ_ATTACHMENT_TOOL } from "@openbot/shared/read-attachment";
import { SUBAGENT_TOOL } from "@openbot/shared/subagent";
import {
  answersTheModel,
  ownToolAttempt,
  ownToolSubject,
  readToolName,
} from "@openbot/shared/tool-name";
import { SEARCH_TOOLS, toolsFound } from "@openbot/shared/tool-search";
import {
  IconAlertTriangle,
  IconBox,
  IconChevronDown,
  IconClock,
  IconMailOff,
  IconX,
} from "@tabler/icons-react";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { motion, useReducedMotion } from "motion/react";
import {
  type ComponentProps,
  type CSSProperties,
  createContext,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Streamdown } from "streamdown";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { CanvasContext } from "@/components/channels/canvas";
import { LearningEvents } from "@/components/channels/learning-events";
import {
  MessageActions,
  MessageReactions,
} from "@/components/channels/message-actions";
import { MessageSwipe } from "@/components/channels/message-swipe";
import {
  type TouchMenuAnchor,
  TouchMessageMenu,
} from "@/components/channels/touch-message-menu";
import {
  ArgumentsArrivingContext,
  TurnInFlightContext,
} from "@/components/gallery/streaming";
import { KnowledgeCitationProvider } from "@/components/knowledge/citation";
import { SavePageDialog } from "@/components/pages/save-page-dialog";
import { SelectionToolbar } from "@/components/pages/selection-toolbar";
import { Aviso } from "@/components/ui/aviso";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { MessageContent, Message as MessageRow } from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScrollerScrollable,
} from "@/components/ui/message-scroller";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { useIsMobile } from "@/hooks/use-mobile";
import i18n from "@/i18n";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { personOutcome as outcomeForPerson } from "@/lib/brand";
import { attachmentUrl } from "@/lib/channels/attachments";
import {
  exportReplyAsMarkdown,
  exportReplyAsPdf,
} from "@/lib/channels/export-reply";
import {
  dayKey,
  formatDayLabel,
  formatMessageTime,
} from "@/lib/channels/message-time";
import { channelQueryOptions } from "@/lib/channels/queries";
import { splitQuote } from "@/lib/channels/quote";
import { readResponsibilityTurn } from "@/lib/channels/responsibility-turn";
import { readFiring } from "@/lib/channels/routine-firing";
import type { WorkingStep } from "@/lib/channels/working-step";
import { InteractiveSurfaceFooter } from "@/lib/copilot/a2ui-actions";
import { runOfToolCall } from "@/lib/copilot/call-runs";
import type { CardPlace } from "@/lib/copilot/carry-on";
import { foreignCodingCall } from "@/lib/copilot/coding-calls";
import { dropCarriedDuplicates } from "@/lib/copilot/follow-preview";
import { onReadBack, readBackCount } from "@/lib/copilot/live-window";
import { MODEL_MISSING } from "@/lib/copilot/stopped-turn";
import { useStoppedTurnDismissal } from "@/lib/copilot/stopped-turn-dismissal";
import { ToolPlaceContext } from "@/lib/copilot/tool-place";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  deliveredFileUrl,
  fileKindIcon,
  fileKindLabel,
  fileKindOfAttachment,
  fileKindTone,
} from "@/lib/files/delivered";
import type { HostFileTarget } from "@/lib/files/host-file";
import {
  type FolderNames,
  FolderNamesContext,
  folderNamesIn,
  folderStepBody,
  folderStepSubject,
} from "@/lib/folders/folder-steps";
import {
  KNOWLEDGE_TOOL_NAME,
  readKnowledgeCitations,
} from "@/lib/knowledge/citations";
import type { KnowledgeCitation } from "@/lib/knowledge/types";
import type { LearningEvent } from "@/lib/learning/events";
import { interleaveLearningEvents } from "@/lib/learning/interleave";
import {
  BotMarkdown,
  type LinkedFile,
  markdownComponents,
  markdownPlugins,
  REPLY_CODE_CONTROLS,
  replyRemarkPluginsFor,
  SentFilesContext,
} from "@/lib/markdown";
import { EASE_OUT, ENTRANCE_SECONDS } from "@/lib/motion";
import { createPage, pageKeys } from "@/lib/pages";
import {
  extractPageTitleFromMarkdown,
  markdownToPageDocument,
} from "@/lib/pages/from-markdown";
import {
  RESEARCH_RESULTS_LABELS,
  readResearchSources,
  researchRoleOfCall,
} from "@/lib/plugins/research-results";
import {
  asText,
  CUT_OFF_SENTENCE,
  cutOffStep,
  forDisplay,
  refusalOf,
  toolResultFailed,
  UNOFFERED_TOOL_SENTENCE,
  unofferedTool,
} from "@/lib/plugins/tool-result";
import { useResultVisibility } from "@/lib/product-telemetry";
import type { ReactionGroup } from "@/lib/reactions";
import {
  NO_SLACK_NAMES,
  type SlackNames,
  slackNamesIn,
} from "@/lib/slack/mentions";
import { readTeamBotConsent } from "@/lib/team-bots";
import { cn } from "@/lib/utils";
import { VOICE_CHAT_ACTIVITY, type VoiceChatEntry } from "@/lib/voice/archive";
import { AgentHandoffMarker } from "./agent-handoff-marker";
import { AppAccessCard } from "./app-access-card";
import { isBrowserStep } from "./browser-activity";
import { CanvasCard, isCanvasActivity } from "./canvas";
import {
  dropCarriedItems,
  type SentAttachment,
  toVisibleChatItems,
  type VisibleChatItem,
} from "./chat-messages";
import { splitChatOrigin } from "./chat-origin";
import type { QueuedMessage } from "./composer";
import { DelegatedRoutineRow } from "./delegated-routine-row";
import { DeliveredFilesRow } from "./delivered-files-row";
import { FollowScroll, RESUME_PX, useFollowIntent } from "./follow-intent";
import { LateRenderersContext, LateRenderersWatch } from "./late-renderers";
import { usePacedReveal } from "./paced-reveal";
import { ReasoningRow, SourcesRow } from "./reasoning-row";
import { ResearchResults } from "./research-results";
import { SkillRevisionRow } from "./skill-revision-row";
import { TeamBotConsentCard } from "./team-bot-consent";
import {
  attachmentReadName,
  dropRepeatedAppCards,
  groupToolSteps,
  StepIcon,
  ToolActivity,
  type ToolGroup,
  ToolUndoLine,
  type TranscriptItem,
  useDrawnTool,
} from "./tool-activity";
import { ToolRenderBoundary, toolCallFinal } from "./tool-boundary";
import { DrawnWhenOpened, ToolLine } from "./tool-line";
import {
  EARLIER_SKELETON_DELAY_MS,
  type PageEdge,
  shouldDrawEarlier,
  shouldPrefetchEarlierServerPage,
  useEarlierLoadingSkeleton,
  usePreserveScrollOnPrepend,
  useTranscriptPages,
} from "./transcript-pages";
import { TranscriptRail } from "./transcript-rail";
import {
  AT_END_PX,
  currentTurn,
  isPersonSentMessage,
  plainWords,
  type Turn,
  turnsOf,
} from "./transcript-turns";
import {
  TAIL_PINNED_COUNT,
  useTranscriptVirtualizer,
  VIRTUALIZE_THRESHOLD,
} from "./use-transcript-virtualizer";
import { VoiceChatCard } from "./voice-chat-card";
import { WorkBlock } from "./work-block";
import { type WorkAgent, type WorkHop, WorkLines } from "./work-line";

type ChatTranscriptProps = {
  /** Server-owned thread identity, used only to correlate rendered result messages. */
  threadId?: string;
  /** What the conversation's runs taught the Bot, from its own feed. */
  learningEvents?: readonly LearningEvent[];
  /** A message from a search result, to scroll to and mark once it is drawn. */
  focusMessageId?: string;
  /** When this person last read this conversation, to open at the first unread message (#813). */
  lastReadAt?: string | null;
  /** Older history remains on the server (#610). Reaching the top asks for the next page. */
  hasEarlier?: boolean;
  /** The next older page is on its way; the top says so instead of asking again. */
  loadingEarlier?: boolean;
  /** The next older page failed; the top offers a retry. */
  earlierError?: boolean;
  onLoadEarlier?: () => void;
  /**
   * The channel these messages belong to: the pair the delivered-file routes are scoped by.
   *
   * OPTIONAL, AND A CALLER WITHOUT ONE CANNOT HAVE A DELIVERED FILE: the `file` part names an
   * attachment the server scoped to a channel, so a screen with no channel yet (`/channel/new`, the
   * transcript harnesses) has nothing that could arrive this way. When it is absent, a `file` part
   * is dropped rather than drawn as a card whose buttons would point nowhere.
   */
  channelId?: string;
  /** The project this conversation belongs to, for "Save as Page" (#798). */
  projectId?: string;
  /** Opens the file panel for a delivered file. Absent leaves the cards as downloads only. */
  onOpenFile?: (file: DeliveredFilePart) => void;
  /** Opens the person's preview of a host file from the work block (#664). */
  onOpenHostFile?: (file: HostFileTarget) => void;
  busy?: boolean;
  /**
   * The `/` commands, as JSON from each command to its name: tells a skill chip from a leading
   * slash, and names the skill on its badge. See `skillLabels`.
   */
  commandLabels?: string;
  /**
   * Drawn above the first message, as the first thing in the scroll content, so it scrolls away
   * with the conversation. Only once the earliest page is drawn: see where it is rendered.
   */
  intro?: React.ReactNode;
  messages: ReadonlyArray<Readonly<Message>>;
  /** When the server first saw each message, by id (#490); absent on an older server. */
  messageTimes?: Readonly<Record<string, string>>;
  /**
   * Typed while the Bot had the turn, and waiting for it to finish. Empty on a screen that does not
   * offer queueing at all. The tray above the composer draws them (#454 part B); the transcript only
   * needs the count, so that a card is not treated as the latest thing while words are parked.
   */
  queued?: readonly QueuedMessage[];
  /**
   * The conversation's one agent, when it has exactly one (#649): the face on a finished work
   * block. A group has no single speaker, so it draws the block without one.
   */
  agent?: WorkAgent | null;
  /**
   * The work at the end of the conversation (#454 part B): this tab's turn, and the hops the server
   * says are running. Absent draws nothing. The live reasoning row hides while this line carries it.
   */
  work?: {
    agent: WorkAgent | null;
    step: WorkingStep | null;
    startedAt: number | null;
    hops: readonly WorkHop[];
    showNames?: boolean;
  };
  /** History has been asked for and has not arrived. Drawn only when there is nothing else to draw. */
  restoring?: boolean;
  /**
   * These lines came from the browser's cache (#610 r3). They are already what the person saw, so
   * the opening stagger would hide the newest of them for another quarter second — a warm open must
   * not look like a cold one. Decided per mount: once shown from the cache, the conversation never
   * replays the stagger.
   */
  fromCache?: boolean;
  /**
   * What's new couldn't be read, after every try at it: said over the bottom of the view, with Try
   * again. Absent, nothing is said.
   */
  newer?: NewerMessages;
  /**
   * Why the last turn ended without an answer, if it did.
   *
   * A sentence rather than a flag, because the reasons are not interchangeable: a Bot that refused,
   * a Bot whose endpoint is down and a Bot that simply stopped talking are three different things to
   * be told, and only the thing that ended the turn knows which one happened.
   */
  stopped?: string;
  /**
   * Carry on with a turn that was cut off part way, drawn as a button beside `stopped`. Absent for
   * a turn that ended for a reason carrying on would not fix (a refusal, an agent no longer shared).
   */
  onCarryOn?: () => void;
  /**
   * Send the turn's last request again, drawn beside a model refusal (#720). Absent for every other
   * notice: a cut-off turn has Carry on, and a stopped one has its own row.
   */
  onRetry?: () => void;
  /** The stable code behind `stopped`, so a spending refusal draws the Aviso. */
  stoppedCode?: string;
  stoppedAccounts?: boolean;
  stoppedApproval?: { channelId: string; name: string };
  /**
   * Work this conversation is waiting on that is not this tab's run: a Bot it asked, a routine.
   * Drawn in the same slot as `Thinking`, under the last thing said, because that is where the
   * answer will appear.
   */
  working?: React.ReactNode;
  /**
   * The quoted reply this conversation's composer is holding (#474), and the way to change it.
   *
   * The quote is a property of the draft, not of the transcript, so the state lives with the screen
   * and the transcript only hands it up when a message's Reply is pressed. Absent, no Reply is drawn
   * and the row is exactly what it was before.
   */
  onReplyTo?: (quoted: { messageId: string; text: string }) => void;
  /**
   * The emoji on this conversation's messages (#474), as the store knows them.
   *
   * A map from message id to chips, read once for the whole conversation by the screen that owns the
   * request. Absent — or empty — no chips are drawn, and no request is made from here: the transcript
   * draws what it is given, and the screen is what knows how to ask.
   */
  reactions?: ReadonlyMap<string, readonly ReactionGroup[]>;
  /**
   * Put or take back one emoji. Absent, the picker is not drawn at all: a screen that cannot save a
   * reaction should not offer one.
   */
  onReact?: (messageId: string, emoji: string) => void;
  /** Mark the conversation unread from a message. Absent, that item is not drawn. */
  onMarkUnread?: (messageId: string) => void;
  /** The message whose "mark unread" was just accepted, so its menu can say so (#474 review). */
  markedMessageId?: string | null;
  /** An action is in flight: the menu draws disabled rather than looking inert (#474 review). */
  actionsPending?: boolean;
};

/** One shared empty list, so a message with no reactions does not hand down a new one per render. */
const EMPTY_REACTIONS: readonly ReactionGroup[] = [];

/** One shared empty array, so a screen without a queue does not hand down a new one per render. */
const EMPTY_QUEUE: readonly QueuedMessage[] = [];
const NO_MESSAGE_TIMES: Readonly<Record<string, string>> = {};

/**
 * The `/` commands handed to the transcript, from each command to the skill's name.
 *
 * A string of JSON rather than an object, because message rows are memoised on primitives; see
 * where `ChatTranscript` is drawn. Built by {@link skillLabels}, read back by {@link splitSkillChip}.
 */
export function skillLabels(
  commands: readonly { id: string; name: string }[],
): string {
  return JSON.stringify(
    Object.fromEntries(commands.map((command) => [command.id, command.name])),
  );
}

function readLabels(labels: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(labels || "{}");
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Split a person's message into the skill they invoked and the rest of what they typed.
 *
 * ONLY A KNOWN COMMAND COUNTS. "/etc/hosts is broken" is a sentence, not a skill, and drawing a chip
 * around it would invent a thing that never happened. The commands come from the same list the `/`
 * menu was built from, so this stays true as skills are granted and revoked.
 *
 * The message carries the command (`/standup`), which never changes; the badge shows the skill's
 * name, as the menu and the composer's chip did.
 *
 * The trigger only opens at the start of a line, so the chip is the first token or there is none.
 */
function splitSkillChip(
  text: string,
  commandLabels: string,
): { chip: string; rest: string } | null {
  const match = /^\/([a-z0-9][a-z0-9-]*)(\s|$)/.exec(text);
  if (!match?.[1]) {
    return null;
  }
  const name = readLabels(commandLabels)[match[1]];
  if (!name) {
    return null;
  }
  return { chip: name, rest: text.slice(match[0].length) };
}

/**
 * The shape of a conversation, while it is still being fetched. Shaped like what is coming rather
 * than like a loading widget, on the same line pitch so the column does not jump when words land.
 */
const RESTORING_ANSWER_LINES = [
  { id: "line-1", width: "w-full" },
  { id: "line-2", width: "w-11/12" },
  { id: "line-3", width: "w-full" },
  { id: "line-4", width: "w-10/12" },
  { id: "line-5", width: "w-11/12" },
  { id: "line-6", width: "w-full" },
  { id: "line-7", width: "w-11/12" },
  { id: "line-8", width: "w-2/3" },
] as const;

function RestoringTranscript() {
  return (
    // One announcement, with every bar hidden from it: nine empty shapes read aloud is worse.
    <div aria-label={i18n.t("Loading this conversation")} role="status">
      <div aria-hidden="true" className="flex justify-end pb-7">
        <Skeleton className="h-10 w-64 rounded-xl bg-muted/40 motion-reduce:animate-none" />
      </div>
      <div aria-hidden="true" className="flex flex-col gap-3">
        {RESTORING_ANSWER_LINES.map((line) => (
          <Skeleton
            className={`h-4 bg-muted/40 motion-reduce:animate-none ${line.width}`}
            key={line.id}
          />
        ))}
      </div>
    </div>
  );
}

/** Where Escape means something else: a field being typed in, or a menu or dialog it closes. */
const ESCAPE_BELONGS_TO =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * The turn ended and no answer came.
 *
 * In the same slot as `Thinking`, and for the same reason it is there: the person is looking at the
 * bottom of the transcript, immediately under their own message, because that is where the answer
 * was going to appear. Saying so above the composer put the explanation in a different part of the
 * screen from the gap it explains, and left the last thing in the conversation looking unfinished.
 *
 * NOT A MESSAGE, deliberately. It has no id, is never anchored, and is gone the moment the next turn
 * starts. Making it a transcript row would put a sentence into the conversation that nobody said,
 * and the conversation is sent back to the model on the next turn, so the Bot would then read its
 * own obituary as something it had written.
 */
function Stopped({
  reason,
  onCarryOn,
  onRetry,
  onDismiss,
  code,
  accounts,
  approval,
}: {
  reason: string;
  onCarryOn?: () => void;
  /** Try the last request again with the model chosen now (#720). */
  onRetry?: () => void;
  /** Put the notice away for this turn. See `useStoppedTurnDismissal`. */
  onDismiss?: () => void;
  code?: string;
  accounts?: boolean;
  approval?: { channelId: string; name: string };
}) {
  /*
   * THE NOTICE CAN BE PUT AWAY, AND ESCAPE DOES IT TOO (#2716). Ported from CopilotKit/OpenBot
   * #2716 (MIT): in a user study a turn was interrupted, the person tried to dismiss the notice
   * under it, and it would not go: there was nothing to dismiss it with, and Escape did nothing.
   *
   * Not from a field being typed in, nor from a menu or a dialog open over the conversation, where
   * Escape closes that. And not on the notices that are not a turn that ended badly: a Bot waiting
   * on an approval elsewhere, a paused Bot, a spending refusal.
   */
  const dismissible =
    Boolean(onDismiss) &&
    !approval &&
    code !== "agent_paused" &&
    !code?.startsWith("spending_limit_");
  useEffect(() => {
    if (!dismissible || !onDismiss) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const at = event.target instanceof Element ? event.target : null;
      if (at?.closest(ESCAPE_BELONGS_TO)) return;
      onDismiss();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dismissible, onDismiss]);
  // The agent waits on a person's approval in another conversation: the line names it, and opens it.
  if (approval)
    return (
      <p
        className="text-destructive text-sm"
        data-testid="transcript-stopped"
        role="alert"
      >
        {i18n.t("He's waiting for your approval in")}{" "}
        <a
          className="underline"
          href={`/channel/${encodeURIComponent(approval.channelId)}`}
        >
          {approval.name}
        </a>
      </p>
    );
  const sentence = (
    <>
      {reason}
      {accounts ? (
        <>
          {" "}
          <a className="underline" href="/settings/ai">
            {reason === i18n.t(MODEL_MISSING)
              ? i18n.t("Choose a model")
              : i18n.t("AI accounts")}
          </a>
        </>
      ) : null}
    </>
  );
  /*
   * A PAUSED BOT (#377, D19c). The run never started — the server answered 409 `agent_paused` — so
   * this is not a failure and not a transcript row: it is a note on the message that did not go.
   *
   * ONE PLACE SAYS IT. The strip above the conversation already carries "Agent paused. Resume?" and
   * the Resume button, because that is where the state belongs and where the action lifts it for the
   * whole conversation. Repeating the same sentence under the bubble put it on screen twice in one
   * glance (the CEO saw it in 390 pt, #377 D19); here the message only gets the quiet mark that says
   * why it is not part of the answer.
   */
  if (code === "agent_paused")
    return (
      <p
        className="flex items-center gap-1.5 text-muted-foreground text-xs"
        data-testid="transcript-stopped"
        role="status"
      >
        <IconMailOff aria-hidden="true" className="size-3.5 shrink-0" />
        {i18n.t("Not sent: agent paused")}
      </p>
    );
  /*
   * A spending refusal is an Aviso, not a loose red line: the design system's notice carries the
   * danger tone and the icon, and the conversation column gives it the width. The code decides,
   * never the words: a provider's own “spending limit” is out of credit and keeps its normal error.
   */
  if (code?.startsWith("spending_limit_"))
    return <Aviso data-testid="transcript-stopped">{sentence}</Aviso>;
  return (
    <div
      className="flex flex-col items-start gap-2"
      data-testid="transcript-stopped"
    >
      <p className="text-destructive text-sm" role="alert">
        {sentence}
      </p>
      {onCarryOn || onRetry || dismissible ? (
        <div className="flex flex-wrap items-center gap-1">
          {onCarryOn ? (
            <Button onClick={onCarryOn} size="sm" variant="outline">
              {i18n.t("Carry on")}
            </Button>
          ) : null}
          {onRetry ? (
            <Button onClick={onRetry} size="sm" variant="outline">
              {i18n.t("Retry")}
            </Button>
          ) : null}
          {/*
           * PUTTING IT AWAY TAKES NOTHING ELSE WITH IT: the work the turn did, its words and the
           * composer all stay, and typing to the Bot still carries on.
           */}
          {dismissible ? (
            <Button
              aria-label={i18n.t("Dismiss this notice")}
              onClick={onDismiss}
              size="sm"
              variant="ghost"
            >
              {i18n.t("Dismiss")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * How many of the newest rows render in when a conversation opens, and how far apart.
 *
 * The view has already landed at the bottom before the first paint, so these are the rows on
 * screen; the stagger runs top of the screen first, newest last. Short on purpose: eight rows 30ms
 * apart is a little over 200ms before the last one starts, which reads as the conversation
 * appearing rather than as it loading. Older rows, above the fold, are simply there.
 */
const OPENING_STAGGER_COUNT = 8;
const OPENING_STAGGER_MS = 30;

/**
 * The opening stagger, decided once from the rows present when the conversation opens.
 *
 * Applied as a CSS animation on the scroller's row wrapper, not on the memoised row inside it: the
 * row's props stay the same and a streaming answer can never replay it, and a transform composites
 * without moving the layout box the scroller just landed on. Exported for its tests.
 */
export function openingStagger(ids: readonly string[]): Map<string, string> {
  const start = Math.max(0, ids.length - OPENING_STAGGER_COUNT);
  return new Map(
    ids
      .slice(start)
      .map((id, index) => [id, `${index * OPENING_STAGGER_MS}ms`] as const),
  );
}

/**
 * Whether the opening stagger runs, from what this mount is drawing (#610 r3).
 *
 * Null for history still on its way and for lines the cache already painted: both are on screen at
 * rest, and a delay only there to make a cold open feel alive would hide the newest line of a warm
 * one. Exported for its test.
 */
export function openingStaggerFor(
  ids: readonly string[],
  { restoring, fromCache }: { restoring: boolean; fromCache: boolean },
): Map<string, string> | null {
  if (restoring || fromCache) return null;
  return openingStagger(ids);
}

/** Where a turn jumped to from the rail sits below the top of the view. */
const TURN_INSET_PX = 24;

/**
 * Since when a row mounting now is arriving live, rather than having been there when the
 * conversation opened: null while it is not.
 *
 * A ref, not state: it is read once, at a row's first render, and setting it must not re-render
 * anything. `ArrivalsLive` provides a fresh one with the scroller, so it is null for the commit that
 * mounts the whole history and set to the time in the effect after it; every row mounted from then
 * on is something that arrived while the person was here. The time is for a row that can say when
 * what it shows happened (see `useArrivedLive`).
 */
const ArrivalsLiveContext = createContext<React.RefObject<
  number | null
> | null>(null);
/**
 * What a person can do with the messages of a ONE-BOT conversation (#474).
 *
 * WHY A CONTEXT AND NOT PROPS. The transcript's rows are memoised on primitives — handing each one a
 * fresh object of handlers on every render would re-render the whole conversation to change nothing
 * (the same reason `commandLabels` travels as a string). The actions are one stable value for the
 * screen, so they are provided once and read where a row needs them.
 *
 * ABSENT, NOTHING IS DRAWN. A transcript with no thread (a preview, a harness, a channel) has no
 * conversation to react in, and the rows render exactly as they did before this existed.
 */
type MessageActionSnapshot = {
  reactions: ReadonlyMap<string, readonly ReactionGroup[]> | undefined;
  copiedId: string | null;
  markedMessageId: string | null | undefined;
  pending: boolean;
};

type MessageActionable = {
  react: (messageId: string, emoji: string) => void;
  copy: (messageId: string, text: string) => void;
  markUnread: (messageId: string) => void;
  reply: (messageId: string, text: string) => void;
  saveAsPage: (text: string) => void;
  exportMarkdown: (text: string) => void;
  exportPdf: (text: string) => void;
  /** Subscribe to volatile per-message action state (reactions, copied, marked, pending). */
  subscribe: (listener: () => void) => () => void;
  /** The emoji on one message, as the store last answered. */
  reactionsFor: (messageId: string) => readonly ReactionGroup[];
  /** What this screen has already acknowledged, so the word can say so. */
  copied: (messageId: string) => boolean;
  marked: (messageId: string) => boolean;
  isPending: () => boolean;
  /** The touch menu, anchored to the message the person held or its "…". */
  openMenu: (anchor: TouchMenuAnchor) => (() => void) | undefined;
  /** Whether this screen offers a reply at all, for the touch menu. */
  canReply: boolean;
  /** Whether this screen offers the unread pointer, for the touch menu. */
  canMarkUnread: boolean;
};

const EMPTY_LEARNING_EVENTS: readonly LearningEvent[] = [];
const NOOP_SUBSCRIBE = () => () => {};

const MessageActionsContext = createContext<MessageActionable | null>(null);

/*
 * For rows drawn later but older than everything on screen: an earlier page added above as the
 * reader scrolls up (`useTranscriptPages`). They are history, so they draw at rest.
 */
const AT_REST: React.RefObject<number | null> = { current: null };

function ArrivalsLive({ children }: { children: React.ReactNode }) {
  const live = useRef<number | null>(null);
  useEffect(() => {
    live.current = Date.now();
  }, []);
  return (
    <ArrivalsLiveContext.Provider value={live}>
      {children}
    </ArrivalsLiveContext.Provider>
  );
}

/**
 * Whether this row arrived while the conversation was open, decided once at its first render (see
 * `ArrivalsLiveContext`), so a reply streaming into it can never change the answer.
 *
 * `happenedAt` is for a row that is late rather than new: a voice chat from before the conversation
 * opened, when the voice service answered after the conversation was already showing. It mounts
 * among rows on screen but is history, and draws at rest.
 *
 * Ported from CopilotKit/OpenBot, #2782 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
 */
function useArrivedLive(happenedAt?: string): boolean {
  const liveRef = useContext(ArrivalsLiveContext);
  // Drawn when the fold it is in was opened: history, at rest (`DrawnWhenOpened`).
  const drawnWhenOpened = useContext(DrawnWhenOpened);
  const [live] = useState(() => {
    if (drawnWhenOpened) return false;
    if (liveRef === null) return true;
    const since = liveRef.current;
    if (since === null) return false;
    return happenedAt === undefined || !(Date.parse(happenedAt) < since);
  });
  return live;
}

/**
 * How Streamdown draws a Bot's message, decided once when the message mounts. History is finished
 * text and takes the static renderer, which does no repair of half-written markdown; anything that
 * arrived live, or was still streaming when the conversation opened, takes the streaming one and
 * keeps it after it finishes, so the renderer never changes under the reader. Exported for its test.
 */
export function messageMode(
  live: boolean,
  streaming: boolean,
): "static" | "streaming" {
  return live || streaming ? "streaming" : "static";
}

/**
 * A turn arriving in the transcript.
 *
 * WHY IT ANIMATES AT ALL: a message currently pops into existence at full opacity, and the eye has
 * nothing to follow from the composer to the transcript. This bridges that, and nothing more — it
 * is not decoration on something the reader is trying to read.
 *
 * IT RUNS ONCE, ON MOUNT. `initial`/`animate` fire when the element mounts, and the memoised parents
 * mean a streaming answer re-renders without remounting — so the fade plays when the message first
 * appears and never again while its text is still arriving. Animating per chunk would strobe.
 *
 * TRANSFORM AND OPACITY ONLY, so the scroller can still measure. `MessageScroller` sizes items and
 * places its anchor and spacer from layout; a transform is composited and changes no layout box, so
 * a message can fade in without moving the thing the scroller just measured.
 *
 * The full transform string rather than motion's `y` shorthand: the shorthand is not hardware
 * accelerated and drops frames exactly when the main thread is busy, which here is while a reply is
 * streaming.
 *
 * ONLY FOR WHAT ARRIVES WHILE THE CONVERSATION IS OPEN. A row mounted with the history draws at
 * rest here and takes the opening stagger instead (`openingStagger`); `ArrivalsLiveContext` says
 * which is which, decided once at the row's first render so a streaming answer can never replay it.
 */
function Arriving({
  children,
  happenedAt,
}: {
  children: React.ReactNode;
  /** When what the row shows happened, if it can say; see `useArrivedLive`. */
  happenedAt?: string;
}) {
  const shouldReduceMotion = useReducedMotion();
  const live = useArrivedLive(happenedAt);

  return (
    <motion.div
      animate={{ opacity: 1, transform: "translateY(0px)" }}
      /*
       * `data-slot` IS LOAD-BEARING, NOT DECORATION. `MessageContent` right-aligns a person's own
       * message with `group-data-[align=end]/message:*:data-slot:self-end` — a selector that reaches
       * DIRECT CHILDREN CARRYING A data-slot. Wrapping the bubble in a plain div made this the direct
       * child, the selector matched nothing, and every message a person sent quietly moved to the
       * left column and read as though the Bot had said it.
       */
      data-slot="message-arriving"
      /*
       * FULL WIDTH, AND A FLEX COLUMN, because that is what it displaced. `Bubble` is
       * `w-fit max-w-[80%]` and aligns itself with `group-data-[align=end]/message:self-end`. Both
       * need the parent this wrapper replaced: against a shrink-to-fit box the 80% resolves against
       * the bubble's own width and short messages wrap for no reason, and `self-end` does nothing at
       * all outside a flex container.
       */
      className="flex w-full flex-col"
      initial={
        live
          ? {
              opacity: 0,
              // Reduced motion keeps the fade and drops the movement: gentler, not absent.
              transform: shouldReduceMotion ? "none" : "translateY(8px)",
            }
          : false
      }
      transition={{
        duration: ENTRANCE_SECONDS,
        ease: EASE_OUT,
      }}
    >
      {children}
    </motion.div>
  );
}

/**
 * A turn a schedule asked for, drawn as the event it is.
 *
 * The frame around a firing is addressed to the model — see `shared/routine-firing.ts` — and it
 * reached the transcript wearing `role: "user"`, which drew it as a muted bubble on the right, in
 * the exact style of something the person typed. Somebody reading back through a channel found
 * three sentences of instructions to a model in their own voice, telling their Bot what it may not
 * do. For a product whose whole claim is that a Bot is a coworker you can hold to account, a record
 * that misattributes who said what is the one thing it cannot afford.
 *
 * So: start-aligned and muted, because this is not the person speaking; the clock, because that is
 * what a routine already is everywhere else in the app; and the instruction ALONE, because that is
 * the part a person wrote and the only part addressed to them.
 */
function RoutineFiring({ instruction }: { instruction: string }) {
  const responsibility = readResponsibilityTurn(instruction);
  if (responsibility) {
    return <ResponsibilityFiring raw={instruction} turn={responsibility} />;
  }
  return (
    <div className="flex min-w-0 items-baseline gap-2 text-muted-foreground text-sm">
      <IconClock aria-hidden className="size-4 shrink-0 translate-y-0.5" />
      <span className="min-w-0">
        <span className="font-medium">Routine ran.</span>{" "}
        <span className="whitespace-pre-wrap">{instruction}</span>
      </span>
    </div>
  );
}

/** `manual/requested` reads as "manual"; anything else keeps its event type beside the source. */
function describeTrigger(trigger: string): string {
  const [source, type] = trigger.split("/", 2);
  if (!type || type === "requested") return source ?? trigger;
  return `${source} · ${type}`;
}

/**
 * A responsibility's turn, drawn as the event it is.
 *
 * The message a responsibility sends its Bot carries the success criteria, the progress so far, the
 * trigger, the event payload in its untrusted envelope and a reminder naming the report tool — all
 * of it addressed to the model. Drawn inline, a person scrolling their conversation read a page of
 * scaffolding every time the responsibility ran. So the line says what happened and what the person
 * asked for, and the whole message sits behind "Details" for anyone checking what the Bot was told.
 */
function ResponsibilityFiring({
  raw,
  turn,
}: {
  raw: string;
  turn: { instruction: string; trigger: string };
}) {
  return (
    <div className="flex min-w-0 items-baseline gap-2 text-muted-foreground text-sm">
      <IconClock aria-hidden className="size-4 shrink-0 translate-y-0.5" />
      <div className="min-w-0">
        <p>
          <span className="font-medium">Worked on a goal.</span> Trigger:{" "}
          {describeTrigger(turn.trigger)}
        </p>
        <p className="whitespace-pre-wrap">{turn.instruction}</p>
        <details className="group mt-1">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-sm text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            Details
            <IconChevronDown
              aria-hidden
              className="size-3 transition-transform group-open:rotate-180 motion-reduce:transition-none"
            />
          </summary>
          <p className="mt-1 whitespace-pre-wrap break-words text-xs">{raw}</p>
        </details>
      </div>
    </div>
  );
}

/**
 * One drawn message, and it is memoised on PRIMITIVES ON PURPOSE.
 *
 * A streamed answer changes `messages` on every chunk, and `toVisibleChatItems` builds fresh objects
 * from it each time — so a memo comparing item objects would miss on every single one and buy
 * nothing. Passing role and text means an untouched message compares equal and is skipped.
 *
 * MEASURED, BEFORE AND AFTER. One reply into a 25-message thread cost 76 transcript renders and
 * 1,890 message renders, because every message in the history re-parsed its markdown on every
 * chunk. That is the jank: the scroll was following a list that rebuilt itself 76 times.
 *
 * It is also what keeps the entrance honest — no remount means no replay of the fade.
 */
/**
 * The citations of one reply: the knowledge tool results in the same turn, earlier or later than
 * the text. The map is cached by the turn's tool results so an earlier message does not re-render
 * on every token of a later answer. A later search with the same number wins, which is the result
 * the model saw last.
 */
function citationsForText(
  items: readonly TranscriptItem[],
  index: number,
  cache: Map<string, ReadonlyMap<number, KnowledgeCitation>>,
): ReadonlyMap<number, KnowledgeCitation> | undefined {
  const item = items[index];
  if (item?.kind !== "text") return undefined;
  if (item.role !== "assistant") return undefined;
  let start = index;
  while (start > 0) {
    const previous = items[start - 1];
    if (previous?.kind === "text" && previous.role === "user") break;
    start -= 1;
  }
  let end = index;
  while (end + 1 < items.length) {
    const next = items[end + 1];
    if (next?.kind === "text" && next.role === "user") break;
    end += 1;
  }
  const parts: string[] = [];
  for (let at = start; at <= end; at += 1) {
    const entry = items[at];
    const steps =
      entry?.kind === "tool"
        ? [entry]
        : entry?.kind === "tools"
          ? entry.steps
          : entry?.kind === "work"
            ? entry.entries.filter(
                (part): part is Extract<typeof part, { kind: "tool" }> =>
                  part.kind === "tool",
              )
            : [];
    for (const step of steps) {
      if (
        step.toolCall.function.name !== KNOWLEDGE_TOOL_NAME ||
        step.result === undefined
      ) {
        continue;
      }
      parts.push(`${step.id}:${step.result}`);
    }
  }
  if (parts.length === 0) return undefined;
  const key = parts.join("|");
  const cached = cache.get(key);
  if (cached) return cached;
  if (cache.size > 40) cache.clear();
  const citations = new Map<number, KnowledgeCitation>();
  for (const part of parts) {
    for (const citation of readKnowledgeCitations(
      part.slice(part.indexOf(":") + 1),
    )) {
      citations.set(citation.n, citation);
    }
  }
  cache.set(key, citations);
  return citations;
}

function WithCitations({
  citations,
  children,
}: {
  citations?: ReadonlyMap<number, KnowledgeCitation>;
  children: ReactNode;
}) {
  if (!citations || citations.size === 0) return <>{children}</>;
  return (
    <KnowledgeCitationProvider citations={citations}>
      {children}
    </KnowledgeCitationProvider>
  );
}

const TranscriptMessage = memo(function TranscriptMessage({
  at,
  citations,
  commandLabels = "",
  interim = false,
  role,
  slackNames = NO_SLACK_NAMES,
  streaming = false,
  settled = true,
  text,
  threadId,
  messageId,
}: {
  at?: string;
  commandLabels?: string;
  citations?: ReadonlyMap<number, KnowledgeCitation>;
  interim?: boolean;
  role: "user" | "assistant";
  /** The people and channels this conversation's Slack steps named, for mentions in the reply. */
  slackNames?: SlackNames;
  threadId?: string;
  messageId: string;
  /* This is the Bot's reply still being written: the last row of a turn in flight. */
  streaming?: boolean;
  settled?: boolean;
  text: string;
}) {
  const isUser = role === "user";
  const time = formatMessageTime(at);
  const live = useArrivedLive();
  const [mode] = useState(() => messageMode(live, streaming));
  // A person's message arrives whole; only a Bot's reply is paced.
  const revealed = usePacedReveal(text, {
    live: live && !isUser,
    streaming,
  });
  /*
   * Checked before anything else a person's message gets. A firing is not a person's message: the
   * chip split, the end alignment and the bubble are all wrong for it, and each one of them would
   * have to learn about firings separately if this branched any later.
   */
  const resultRef = useResultVisibility(
    threadId ? { threadId, messageId } : undefined,
    !isUser && settled && revealed.trim().length > 0,
  );
  const firing = isUser ? readFiring(text) : null;
  if (firing !== null) {
    return (
      <MessageRow align="start">
        <MessageContent>
          <Arriving>
            <RoutineFiring instruction={firing} />
          </Arriving>
        </MessageContent>
      </MessageRow>
    );
  }
  const align = isUser ? "end" : "start";
  // Slack/Teams turns carry a model-facing participant line; show a marker instead of the line.
  const origin = isUser ? splitChatOrigin(text) : null;
  /*
   * A QUOTED REPLY IS NOT SHOWN (#474). Its text travels in the message so the Bot reads it; the
   * person's bubble shows what they typed, which is what they expect to see beside their own words.
   */
  const whole = splitQuote(origin ? origin.text : text);
  const said = whole.text;
  /** The quoted words, when this message answers one, drawn above it. */
  const quotedSaid = isUser ? whole.quoted : undefined;
  const invoked = isUser ? splitSkillChip(said, commandLabels) : null;
  /*
   * Another Bot's answer, asked for by this one: drawn under that Bot's face and name, as a group
   * conversation draws each Bot, so it reads as the Bot that was asked speaking rather than as this
   * Bot saying something new. The id is what says whose it is; see `answerMessageId`.
   */
  const answerer = isUser ? null : answeredBy(messageId);

  /*
   * A BOT'S SHORT MESSAGE FITS ITS WORDS, so the action bar sits beside the text rather than at the
   * far edge of the column (#630). A long code block or table still grows to the 85% cap and
   * scrolls inside it; a person's bubble keeps fitting what they said too.
   */
  const renderBubble = (withBar: boolean) => (
    <Bubble
      align={align}
      variant={isUser ? "muted" : "ghost"}
      /*
       * OPPOSITE SIDES (CEO, 16/11): a person's bubble stops at 65% of the column from `sm` up,
       * so a long message never reaches across to where the Bot speaks; a phone keeps 80%. The
       * Bot's message stops at 85% at every width, leaving the right-hand lane for the action bar
       * — including on a phone, where the "…" must sit beside the words (#630). The ghost variant's
       * own `max-w-full` is an attribute selector, hence the same variant here.
       */
      className={isUser ? "sm:max-w-[65%]" : "data-[variant=ghost]:max-w-[85%]"}
    >
      <BubbleContent
        className={
          isUser ? "rounded-[1.375rem] px-4 py-2.5 text-[0.9375rem]" : "w-full"
        }
      >
        {quotedSaid ? (
          /*
           * THE QUOTE, DRAWN (#474). It sits above the person's words, on the message's own side, as
           * a narrow bar with the quoted sentence cut to one line: what they answered, then what
           * they said. The words written for the model never reach this bubble — `splitQuote` takes
           * them out before either is drawn.
           */
          <div className="mb-1 flex max-w-full min-w-0 flex-col gap-0.5 rounded-md border-border border-l-2 bg-muted/60 py-1 pr-2 pl-2">
            {/*
             * THE LABEL IS UI, THE QUOTED WORDS ARE DATA. The label is translated; the sentence under
             * it is what the other message actually said, in whatever language it was written — a
             * fixture that answers in English reads in English on a Portuguese screen, and that is the
             * content showing through, not a missing translation.
             *
             * A WHOLE SENTENCE, NOT HALF OF ONE (review v5, point 4). "Replying to", in capitals at 10
             * px and faded, was the start of a phrase with no name after it: the quote carries what was
             * said and not who said it, and nothing is made up to fill the gap. So the label says what
             * it knows, at the size and colour the sentence under it has.
             */}
            <span className="text-muted-foreground text-xs">
              {i18n.t("Replying to a message")}
            </span>
            <span className="truncate text-muted-foreground text-xs">
              {quotedSaid}
            </span>
          </div>
        ) : null}
        {isUser ? (
          // A person's own message is shown exactly as they typed it. Rendering it as markdown
          // would silently reformat what they said, and an asterisk in a sentence is not
          // emphasis. The chip is the one exception, and it is not reformatting: it is drawing
          // the thing that was already a chip in the composer as a chip here too, so the
          // transcript shows a skill was used rather than a slash that was typed.
          <span className="whitespace-pre-wrap">
            {origin && (
              <span className="mr-1.5 inline-flex items-center rounded bg-foreground/10 px-1.5 py-0.5 align-middle text-foreground/70 text-xs">
                via {origin.via}
              </span>
            )}
            {invoked ? (
              <>
                {/*
                 * The same icon the sidebar uses for Skills, so the badge says WHAT KIND of
                 * thing was invoked before it says which one. `inline-flex` with
                 * `align-middle` rather than a block: this sits mid-sentence, and a badge that
                 * breaks the line it is in reads as a separate message.
                 */}
                <span className="mr-1 inline-flex items-center gap-1 rounded bg-foreground/10 px-1.5 py-0.5 align-middle text-foreground/80 text-xs">
                  <IconBox className="size-3 shrink-0" />
                  {invoked.chip}
                </span>
                {invoked.rest}
              </>
            ) : (
              said
            )}
          </span>
        ) : (
          /*
           * A Bot's prose is markdown, and it arrives in pieces.
           *
           * Rendered with a streaming-aware renderer rather than an ordinary one: half a fenced
           * code block or an unclosed bold marker is the NORMAL state for most of a run, and a
           * plain markdown parser draws that as literal asterisks and backticks until the
           * closing token arrives, so the answer visibly rewrites itself as it lands. This
           * closes them for the duration.
           */
          <div
            className={interim ? "text-sm text-muted-foreground" : undefined}
            data-interim={interim ? "true" : undefined}
            ref={resultRef}
            // Copy's word, read by the code block's own stylesheet (`code-block-copy-button`), so
            // the button says "Copy" / "Copiar" beside its icon as the reference draws it (#375).
            style={
              {
                "--code-copy-label": JSON.stringify(i18n.t("Copy")),
              } as CSSProperties
            }
          >
            <WithCitations citations={citations}>
              <BotMarkdown
                components={markdownComponents}
                controls={REPLY_CODE_CONTROLS}
                lineNumbers={false}
                mode={mode}
                plugins={markdownPlugins}
                remarkPlugins={replyRemarkPluginsFor(slackNames)}
              >
                {revealed}
              </BotMarkdown>
            </WithCitations>
          </div>
        )}
      </BubbleContent>
      {withBar ? (
        <MessageActionBar
          align={align}
          interim={interim}
          messageId={messageId}
          mine={isUser}
          said={said}
          time={time}
        />
      ) : null}
    </Bubble>
  );

  if (answerer) {
    return (
      <AnswerHandoff botId={answerer} messageId={messageId} threadId={threadId}>
        <MessageRow align="start" data-speaker={answerer}>
          <MessageContent>
            <SwipeableMessage
              align="start"
              interim={interim}
              messageId={messageId}
              said={said}
            >
              <Arriving>{renderBubble(true)}</Arriving>
            </SwipeableMessage>
            <MessageReactionChips align="start" messageId={messageId} />
          </MessageContent>
        </MessageRow>
      </AnswerHandoff>
    );
  }

  return (
    <MessageRow align={align}>
      <MessageContent>
        <SwipeableMessage
          align={align}
          interim={interim}
          messageId={messageId}
          preview={renderBubble(false)}
          said={said}
        >
          <Arriving>{renderBubble(true)}</Arriving>
        </SwipeableMessage>
        {/*
         * THE CHIPS AND THE CONTROLS (#474). The chips are the message's own state and stay in the
         * flow, under the words; the controls are absolute, over the message's edge, so they cost no
         * height and a conversation of short lines keeps its rhythm. The clock rides with them
         * (#490 review): at rest the conversation has no timestamps, and hovering the line brings
         * the time beside the emoji and reply.
         */}
        <MessageReactionChips align={align} messageId={messageId} />
      </MessageContent>
    </MessageRow>
  );
});

/**
 * The message's reactions, in the flow under its bubble (#474, #630).
 *
 * The chips are the message's own state: they have to be visible at rest, so they stay under the
 * words. The controls moved beside the bubble; see `MessageActionBar`.
 */
const MessageReactionChips = memo(function MessageReactionChips({
  align,
  messageId,
}: {
  align: "start" | "end";
  messageId: string;
}) {
  const actions = useContext(MessageActionsContext);
  const groups = useSyncExternalStore(
    actions ? actions.subscribe : NOOP_SUBSCRIBE,
    () => (actions ? actions.reactionsFor(messageId) : EMPTY_REACTIONS),
    () => EMPTY_REACTIONS,
  );
  if (!actions || groups.length === 0) return null;
  return (
    <div
      className={cn(
        "relative flex flex-col",
        align === "end" ? "items-end" : "items-start",
      )}
    >
      <MessageReactions
        groups={groups}
        onToggle={(emoji) => actions.react(messageId, emoji)}
      />
    </div>
  );
});

/**
 * The controls beside a message's bubble (#630): react, reply, "…" and the clock.
 *
 * The bar is a child of the Bubble, so `right-full`/`left-full` land against the bubble's own edge
 * — left of a person's, right of the Bot's, bottom-aligned to the last line. A mouse below 900 px
 * keeps it under the message. A coarse pointer has nothing visible at rest (#630 r2): a short tap
 * on the message reveals the "…" beside it for a few seconds, or until a tap outside; a long press
 * still opens the sheet. The sr-only button stays in the bar for VoiceOver and the keyboard.
 *
 * The wrapper that carries the summon listener is always mounted (a `contents` div, no box): the
 * bar itself mounts on the first hover or focus, which is the cost the #474 review asked us to keep
 * down. A hidden Popover still mounts its floating layer, so CSS visibility was not the answer.
 */
function MessageActionBar({
  align,
  interim = false,
  mine,
  said,
  messageId,
  time,
}: {
  align: "start" | "end";
  interim?: boolean;
  mine: boolean;
  said: string;
  messageId: string;
  /** The server's clock for this message (#490); absent when the server never timed it. */
  time?: string | null;
}) {
  const actions = useContext(MessageActionsContext);
  const [wanted, setWanted] = useState(false);
  const rowRef = useRef<Element | null>(null);
  const coarse =
    typeof window !== "undefined" &&
    window.matchMedia?.("(pointer: coarse)").matches === true;
  const coarseRef = useRef(coarse);
  coarseRef.current = coarse;
  const summon = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const row = node.closest("[data-message-id]");
    if (!row) return;
    rowRef.current = row;
    const show = () => setWanted(true);
    row.addEventListener("mouseenter", show, { passive: true });
    row.addEventListener("focusin", show);
    /*
     * A SHORT TAP ON THE MESSAGE REVEALS THE BAR ON A COARSE POINTER (#630 r2). The long press is
     * the sheet's: the swipe handler marks the row `data-decision="menu"`, and this click is then
     * ignored. A control inside the message keeps its own tap.
     */
    const onTap = (event: Event) => {
      if (!coarseRef.current) return;
      if (row.querySelector('[data-decision="menu"]')) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          "a, button, input, textarea, select, [contenteditable='true'], [role='button']",
        )
      )
        return;
      setWanted(true);
    };
    row.addEventListener("click", onTap);
    // No cleanup: the listeners live as long as the row, and the row as long as the message.
  }, []);
  /*
   * The revealed bar goes away after a few seconds, or when the person taps outside the message
   * (#630 r2). The sr-only "…" stays mounted underneath for VoiceOver and the keyboard.
   */
  useEffect(() => {
    if (!coarse || !wanted) return;
    const timer = window.setTimeout(() => setWanted(false), 4_000);
    const hideOutside = (event: PointerEvent) => {
      const row = rowRef.current;
      if (row && event.target instanceof Node && !row.contains(event.target))
        setWanted(false);
    };
    document.addEventListener("pointerdown", hideOutside, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", hideOutside, true);
    };
  }, [coarse, wanted]);
  if (!actions) return null;
  return (
    <div className="contents" ref={summon}>
      {wanted || coarse ? (
        <MountedMessageActions
          actions={actions}
          align={align}
          interim={interim}
          messageId={messageId}
          mine={mine}
          revealed={wanted}
          said={said}
          time={time}
        />
      ) : null}
    </div>
  );
}

function MountedMessageActions({
  actions,
  align,
  interim = false,
  messageId,
  mine,
  revealed,
  said,
  time,
}: {
  actions: MessageActionable;
  align: "start" | "end";
  interim?: boolean;
  messageId: string;
  mine: boolean;
  revealed: boolean;
  said: string;
  time?: string | null;
}) {
  const chips = useSyncExternalStore(
    actions.subscribe,
    () => actions.reactionsFor(messageId),
    () => EMPTY_REACTIONS,
  );
  const copied = useSyncExternalStore(
    actions.subscribe,
    () => actions.copied(messageId),
    () => false,
  );
  const marked = useSyncExternalStore(
    actions.subscribe,
    () => actions.marked(messageId),
    () => false,
  );
  const pending = useSyncExternalStore(
    actions.subscribe,
    actions.isPending,
    () => false,
  );
  const canExportReply = !mine && !interim && said.trim().length > 0;
  return (
    <MessageActions
      align={align}
      chips={chips}
      copied={copied}
      marked={marked}
      mine={mine}
      onCopy={() => actions.copy(messageId, said)}
      onExportMarkdown={
        canExportReply ? () => actions.exportMarkdown(said) : undefined
      }
      onExportPdf={canExportReply ? () => actions.exportPdf(said) : undefined}
      onMarkUnread={() => actions.markUnread(messageId)}
      onOpenMenu={(rect) =>
        actions.openMenu({ messageId, said, align, mine, interim, rect })
      }
      onReact={(emoji) => actions.react(messageId, emoji)}
      onReply={() => actions.reply(messageId, said)}
      onSaveAsPage={canExportReply ? () => actions.saveAsPage(said) : undefined}
      pending={pending}
      revealed={revealed}
      time={time}
    />
  );
}

/**
 * The one-Bot transcript's binding of the shared gesture to the message actions (#487).
 */
function SwipeableMessage({
  messageId,
  said,
  align,
  interim = false,
  preview,
  children,
}: {
  messageId: string;
  said: string;
  align: "start" | "end";
  interim?: boolean;
  preview?: ReactNode;
  children: ReactNode;
}) {
  const actions = useContext(MessageActionsContext);
  return (
    <MessageSwipe
      enabled={Boolean(actions?.canReply && actions.openMenu)}
      messageId={messageId}
      onOpenMenu={(rect) =>
        actions?.openMenu({
          messageId,
          said,
          align,
          mine: align === "end",
          interim,
          preview,
          rect,
        })
      }
      onReply={() => actions?.reply(messageId, said)}
    >
      {children}
    </MessageSwipe>
  );
}

/**
 * Another Bot's answer, under the centred marker that says whose it is and when it came.
 *
 * The answer itself is the marker's body: open, because its words are the message. Closing it leaves
 * the line, which is what makes a long answer skimmable without losing who said it.
 */
function AnswerHandoff({
  botId,
  messageId,
  threadId,
  children,
}: {
  botId: string;
  messageId: string;
  threadId?: string;
  children: ReactNode;
}) {
  const { data: bots } = useQuery(agentListQueryOptions());
  // The answer still speaks while the roster loads; only its marker waits for the name.
  if (!bots) return <>{children}</>;
  const name =
    bots.find((bot) => bot.id === botId)?.name ??
    i18n.t("An agent no longer here");
  return (
    <AgentHandoffMarker
      botId={botId}
      defaultOpen
      name={name}
      timeId={messageId}
      timelineId={threadId}
      verb="answered"
    >
      {children}
    </AgentHandoffMarker>
  );
}

/**
 * The one shape an attachment url is allowed to have, taken from the helper that builds it rather
 * than written out again, so the check cannot drift from the route that serves the file.
 */
const ATTACHMENT_URL_PREFIX = attachmentUrl("");

/**
 * THE FILES A PERSON ATTACHED TO ONE TURN, drawn as a row where their own message would be.
 *
 * ALWAYS THE PERSON'S OWN, so it aligns end like their bubble does — `toVisibleChatItems` only ever
 * produces this kind from a user turn's content, and there is no assistant equivalent to confuse it
 * with. `justify-end` is what actually puts a short row against the right edge; `align="end"` gets
 * the row there, not the tiles inside it.
 *
 * SQUARE, AND ALL THE SAME SIZE. Three photos of different shapes drawn at their own aspect ratios
 * make a ragged row whose only signal is which camera took what, and a single tall screenshot drawn
 * at its own aspect pushed the rest of the turn off the screen. A grid of equal tiles says "three
 * files" at a glance, which is the thing worth saying here; the picture itself is one click away.
 */
type AttachmentRowProps = {
  attachments: readonly SentAttachment[];
  /** The real message id, when the caller knows it; the gesture is skipped without one. */
  messageId?: string;
};

/**
 * Whether two renders of this row are the same row, compared BY VALUE because identity says no
 * every time.
 *
 * `toVisibleChatItems` runs on every render of the transcript — deliberately, and the comment on
 * that call says why: the agent hands back the same array and mutates it, so a `useMemo` over it
 * never invalidates and a reply never appears. The price is that `attachments` is a fresh array of
 * fresh objects on every chunk of a streaming answer, and `memo`'s default `Object.is` on two
 * different arrays is false however identical they are. So this memo missed EVERY time, and every
 * tile in a channel's history — each one carrying an image `Dialog` — re-rendered on every token
 * of an answer being typed further down. The memoised message rows above it were paying for this
 * one's misses.
 *
 * Field by field, because the fields are what the tiles draw: a row whose files have the same ids,
 * urls, names and kinds in the same order draws exactly the same pixels.
 *
 * Exported so it can be checked without mounting anything, the same reason `isPersonSentMessage`
 * is.
 */
export function sameAttachmentRow(
  previous: AttachmentRowProps,
  next: AttachmentRowProps,
): boolean {
  if (previous.attachments.length !== next.attachments.length) {
    return false;
  }

  return previous.attachments.every((attachment, index) => {
    const other = next.attachments[index];
    return (
      other !== undefined &&
      previous.messageId === next.messageId &&
      attachment.id === other.id &&
      attachment.attachmentId === other.attachmentId &&
      attachment.url === other.url &&
      attachment.filename === other.filename &&
      attachment.mimeType === other.mimeType &&
      attachment.modality === other.modality
    );
  });
}

export const TranscriptAttachments = memo(function TranscriptAttachments({
  attachments,
  messageId,
}: AttachmentRowProps) {
  const actions = useContext(MessageActionsContext);
  const tiles = <AttachmentTiles attachments={attachments} />;
  return (
    <MessageRow align="end">
      <MessageContent>
        <Arriving>
          {/*
           * THE FILES ARE THE PERSON'S MESSAGE TOO (#487 addition). The row is the whole line, so a
           * hold on a tile opens the same menu as a hold on the caption; the tiles are the preview.
           * A fixture with no message id draws the tiles alone, as it always did.
           */}
          {messageId && actions?.openMenu && actions.canReply ? (
            <MessageSwipe
              enabled
              messageId={messageId}
              onOpenMenu={(rect) =>
                actions.openMenu({
                  messageId,
                  said: "",
                  align: "end",
                  preview: tiles,
                  rect,
                })
              }
              onReply={() => actions.reply(messageId, "")}
            >
              {tiles}
            </MessageSwipe>
          ) : (
            tiles
          )}
        </Arriving>
      </MessageContent>
    </MessageRow>
  );
}, sameAttachmentRow);

/**
 * The tiles themselves, as one row.
 *
 * Its own component because the QUEUE draws this row too, faded, for a message parked mid-turn —
 * and two copies of a list of tiles is two places for the alignment below to be got right.
 *
 * `self-end` because `align="end"` does not reach this far on its own: both callers put this
 * inside a `flex w-full flex-col` — `Arriving` for a sent turn, `MessageContent` for a parked one —
 * so a block child stretches to the transcript's full width and its contents draw hard against the
 * LEFT edge, under the person's own right-aligned bubble, reading as though the Bot had sent them.
 * `Bubble` escapes this because it carries its own `group-data-[align=end]/message:self-end`.
 */
function AttachmentTiles({
  attachments,
  className,
}: {
  attachments: readonly SentAttachment[];
  className?: string;
}) {
  return (
    <ul
      className={cn(
        "flex w-fit flex-wrap items-start justify-end gap-2 self-end",
        className,
      )}
      data-swipe-allow
    >
      {attachments.map((attachment) => (
        <li key={attachment.id}>
          <SentAttachmentTile attachment={attachment} />
        </li>
      ))}
    </ul>
  );
}

/**
 * One tile in that row, and all three shapes are the same size on purpose.
 *
 * A document used to draw as a `ToolLine`, which was the right call while an attachment was a row
 * of its own: that component is one line for one thing a Bot did, and a filename beside a label is
 * exactly that shape. It is the wrong thing inside a ROW. `ToolLine` has no width of its own, so
 * two documents and a photo came out as a pair of bare sentences stretched across the empty half of
 * the line with the picture stranded at the end — the same tiles, laid out as if they were prose.
 *
 * So a document gets a card the height of a thumbnail instead. What the row is saying is "these
 * files came with this message", and it can only say it if every tile in it reads as a file.
 *
 * A BROKEN-IMAGE GLYPH SAYS NOTHING TO THE READER — the browser's placeholder tells them a box
 * failed to load, not that a file is gone. `onError` catches that and swaps it for a sentence in the
 * file's own name, in the same destructive vocabulary `Stopped` already uses for "the thing that was
 * supposed to be here isn't." It borrows the LOOK and not the urgency: see the missing tile below
 * for why the same absence is a note here and an alert there.
 */
/**
 * The probes currently outstanding, so that two tiles asking the same question ask it once.
 *
 * ONE TURN CAN CARRY THE SAME FILE TWICE — `toVisibleChatItems` keys tiles on the PART index
 * precisely so that it can — and a message parked mid-turn draws its files a second time beside the
 * sent row while the queue holds it. Each of those tiles mounts its own effect, and each one used
 * to send its own request for an answer that is the same by construction.
 *
 * WHAT THAT SHARING IS WORTH, CORRECTED. This comment used to say a duplicate probe was "a
 * duplicate megabyte read, not a duplicate status line", because at the time a HEAD reached a
 * handler whose single statement selected `attachments.bytes`. It does not any more: the route
 * grew a branch that answers a HEAD from `name, mimeType, sizeBytes` and never touches the bytes.
 * A duplicate probe is now exactly the duplicate status line this once said it was not.
 *
 * IT STILL EARNS ITS KEEP, FOR A REASON THAT DOES NOT DEPEND ON THE OLD COST. Nothing else in the
 * stack will coalesce these: the route serves `private, no-cache`, so the browser's HTTP cache is
 * required to revalidate every probe rather than answer one from the other, and two tiles for one
 * file are two components with two effects and no knowledge of each other. Without this map the
 * same question goes over the wire once per tile, every time the transcript mounts. It is a dozen
 * lines to ask it once, and cheap-per-answer is not the same as free-per-answer.
 *
 * IN FLIGHT ONLY, AND DELIBERATELY NOT A CACHE OF THE ANSWERS — and THIS is the half the old cost
 * model was never holding up. Holding onto "this file is still there" across remounts is exactly
 * the lie this hook exists to stop: a file deleted while the reader has the app open would go on
 * drawing as an intact card for as long as the tab lived, which is the "worse of the two lies" the
 * comment below names. That was the argument then and it is the whole argument now. Holding onto
 * "this file is GONE" is sound, deletion being terminal, but it buys nothing worth the branch.
 */
const probesInFlight = new Map<string, Promise<boolean>>();

/**
 * Asks the route whether this file is missing, and answers the SAME question only once at a time.
 *
 * Resolves true for 404 and false for every other answer; a fetch that never arrives rejects, and
 * the caller declines to draw a conclusion from it.
 */
function probeDocument(url: string): Promise<boolean> {
  const existing = probesInFlight.get(url);
  if (existing) return existing;

  const probe = fetch(url, { method: "HEAD", credentials: "include" })
    .then((response) => response.status === 404)
    .finally(() => {
      // Cleared however it settled, so the next mount asks again rather than inheriting an answer
      // that has had time to stop being true.
      probesInFlight.delete(url);
    });

  probesInFlight.set(url, probe);
  return probe;
}

/**
 * Whether the row behind a document has been deleted, asked of the server that serves it.
 *
 * A DOCUMENT HAS NO OTHER WAY TO FIND OUT. The picture beside it learns its file is gone by
 * fetching it: the `<img>` requests the url, the route answers 404, and `onError` fires. A document
 * tile is a filename and a label — it requests nothing, so no event about the file can ever reach
 * it — and `failedToLoad` was the only thing feeding the absent branch. A deleted document
 * therefore kept drawing as an intact card naming a file the server was answering 404 for, which
 * is the worse of the two lies: a broken picture at least looks broken.
 *
 * `HEAD` because the question is whether the row exists and the status line is the whole answer, so
 * the reader is not made to download a PDF to learn it is still there. AND IT IS NOW CHEAP ON THE
 * SERVER TOO, WHICH IT ONCE WAS NOT AND WHICH THIS COMMENT WENT ON ASSERTING AFTER IT STOPPED BEING
 * TRUE. The old paragraph was right about the mechanism — Hono does answer a HEAD by dispatching
 * the GET handler in full and dropping the body at the last step — and it concluded that the server
 * therefore still read the whole file out of Postgres, and that a route which could answer "is it
 * there" without the bytes "is not this file's to write". Somebody wrote it. The attachment route
 * now branches on the method INSIDE the handler Hono actually dispatches, selects `sizeBytes`
 * instead of `bytes`, and sets `Content-Length` by hand; the access join, the statuses and the
 * revalidation are the GET's exactly, so a probe still learns nothing a fetch would not tell you.
 *
 * That is recorded here rather than quietly deleted because this file spent two review rounds being
 * read as evidence that the cheap probe did not exist. A comment describing a path as broken, about
 * a path that works, costs more than no comment at all.
 *
 * A REQUEST THAT NEVER ARRIVED IS NOT A DELETED FILE, so a rejected fetch — offline, a dropped
 * connection, a proxy in the way — leaves the card alone rather than accusing the server of having
 * lost somebody's file.
 *
 * AND NEITHER IS A REQUEST THE SERVER REFUSED, which is the same rule and was the bug. This asked
 * `!response.ok`, which is every status outside 200-299, when exactly one of them means what the
 * tile then says. The route collapses "no such row", "channel deleted" and "not a channel of
 * yours" into 404 precisely so that probing ids learns nothing — that is the one status that means
 * "there is no file here for you". Everything else is a fact about the request:
 *
 *   - 401 is a session that expired while the channel sat open, and it turned EVERY document tile
 *     in the transcript into a red card asserting, in each file's own name, that somebody's files
 *     had been deleted. Nothing had been; they need to sign in again.
 *   - 500 is a bad moment on the server, and it stuck: the deps below are stable, so nothing asks
 *     again and the accusation stands until the component remounts.
 *   - 304 is the strongest proof of PRESENCE this route can give — the row was found AND the
 *     membership join passed — and `Response.ok` is false for it.
 *
 * That is the same lie this hook exists to stop, pointing the other way, and it is the louder one:
 * drawn in the destructive vocabulary, naming the file. So absence is claimed on 404 alone, which
 * also puts a document back in step with the picture beside it — an `<img>` handed a 401 shows a
 * broken image, not a sentence swearing the file was deleted.
 */
function useDocumentIsGone(url: string, ask: boolean): boolean {
  const [gone, setGone] = useState(false);

  useEffect(() => {
    if (!ask) {
      return;
    }
    // A tile reused at the same position for a different file starts the question over rather than
    // inheriting the previous file's answer.
    setGone(false);

    let cancelled = false;
    void probeDocument(url)
      .then((missing) => {
        if (!cancelled && missing) {
          setGone(true);
        }
      })
      .catch(() => {
        // Deliberately nothing: see above. Not knowing is not the same as knowing it is gone.
      });

    return () => {
      cancelled = true;
    };
  }, [ask, url]);

  return gone;
}

function SentAttachmentTile({ attachment }: { attachment: SentAttachment }) {
  const [failedToLoad, setFailedToLoad] = useState(false);
  const files = useContext(SentFilesContext);
  const { filename, mimeType, modality, url } = attachment;
  const kind = fileKindOfAttachment(filename ?? "", mimeType);
  const open = files.findLast((file) => file.url === url)?.open;
  const openLabel = i18n.t("Open {{name}}", {
    name: filename ?? i18n.t("Untitled file"),
  });
  /*
   * An off-site url is treated as a missing file, whatever kind of file it says it is.
   *
   * `toVisibleChatItems` passes on whatever a `url` source carried, and nothing between here and
   * the wire narrows it. A sent message only ever carries the relative form — `shared/attachments.ts`
   * says the url "is never fetched by a provider", and `copilot.ts` swaps the source for the bytes
   * as the run is built — so an absolute url arriving here did not come from this app's composer,
   * and putting it in `src` would have the reader's browser fetch a third party the instant the
   * transcript drew, announcing to whoever owns it that this person opened this channel.
   */
  const servable = url.startsWith(ATTACHMENT_URL_PREFIX);
  /*
   * ONLY OURS IS EVER ASKED ABOUT, and that is the same rule as the line above rather than a second
   * one: a probe is a request like any other, so asking a third party whether a file is still there
   * announces the reader exactly as fetching it would. An off-site url is already unavailable
   * without anybody being asked.
   */
  const gone = useDocumentIsGone(url, servable && modality === "document");
  const unavailable = failedToLoad || gone || !servable;

  /*
   * ABSENCE IS DECIDED BEFORE MODALITY IS, and that ordering is the whole point of this block
   * sitting above the document card rather than below it. A document whose url is not ours to
   * serve, or whose row `useDocumentIsGone` found deleted, drew as an intact card naming a file
   * that is not there. A missing picture at least looked missing; a missing document looked
   * present. Whether the file can be shown at all is the first question either kind asks.
   */
  if (unavailable) {
    return (
      /*
       * `note`, NOT `alert`, AND THE DIFFERENCE IS WHO IS INTERRUPTED. An alert is an assertive
       * live region: it cuts across whatever a screen reader is saying the moment it appears. That
       * is right for `Stopped`, which reports something that just happened in answer to what
       * somebody did, and wrong for every one of these — a transcript with three deleted files
       * fired three interruptions on mount, before the reader had heard a word of the conversation,
       * to report absences that predate their opening the channel.
       *
       * `note` is not a live region at all, so nothing is announced over anything; it still marks
       * the tile as a thing to stop on, and the sentence inside it — unchanged, in the file's own
       * name — is what says the file is gone when the reader reaches it.
       */
      <div
        className="flex h-32 w-44 flex-col justify-center gap-2 rounded-xl border border-destructive border-dashed p-3 text-destructive"
        role="note"
      >
        <IconAlertTriangle className="size-6" />
        <p className="text-sm">{unavailableSentence(filename)}</p>
      </div>
    );
  }

  if (modality === "document") {
    const card = (
      <div className="flex h-16 w-48 items-center gap-2.5 rounded-xl border border-border bg-muted/40 p-2.5">
        <span
          className={cn(
            "grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-background",
            fileKindTone(kind, filename ?? ""),
          )}
        >
          <Icon icon={fileKindIcon(kind, filename ?? "")} size={18} />
        </span>
        <div className="min-w-0">
          {/* `title` because the tile is fixed-width and a long name is cut, not wrapped. */}
          <p className="truncate font-medium text-sm" title={filename}>
            {filename ?? i18n.t("Untitled file")}
          </p>
          <p className="truncate text-muted-foreground text-xs">
            {filename
              ? i18n.t(fileKindLabel(kind, filename))
              : i18n.t("Attachment")}
          </p>
        </div>
      </div>
    );
    if (!open) return card;
    return (
      <button
        aria-label={openLabel}
        className="rounded-xl text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={open}
        type="button"
      >
        {card}
      </button>
    );
  }

  const picture = (
    <img
      alt={
        filename
          ? i18n.t("Attachment: {{name}}", { name: filename })
          : i18n.t("Attachment")
      }
      className="size-32 rounded-xl object-cover"
      onError={() => setFailedToLoad(true)}
      src={url}
    />
  );
  if (!open)
    return (
      <AttachmentLightbox filename={filename} url={url}>
        {picture}
      </AttachmentLightbox>
    );
  return (
    <button
      aria-label={openLabel}
      className="block overflow-hidden rounded-xl outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50"
      onClick={open}
      type="button"
    >
      {picture}
    </button>
  );
}

/**
 * What an absent file is called, in one place, because two surfaces now say it.
 *
 * The tile said it and the lightbox behind the tile said nothing at all. Sharing the wording rather
 * than writing it twice is what keeps them from drifting into two different accounts of the same
 * absence — the tile naming the file and the dialog saying something vaguer, or worse, later.
 *
 * A file with no name still gets a sentence rather than a blank: the reader clicked on something,
 * and "this attachment" is the honest way to refer to a thing whose name we never had.
 */
function unavailableSentence(filename?: string): string {
  return filename
    ? `${filename} is unavailable.`
    : "This attachment is unavailable.";
}

/**
 * The full-size picture inside the lightbox, and what it draws when the file will not load.
 *
 * IT NEEDED A FAILURE STATE AND HAD NONE. The tile in front of it has had one from the start — an
 * `onError` swapping the broken-image box for a sentence, with a comment above it about why the
 * browser's own placeholder "says nothing to the reader" — and this `<img>`, the one drawn at full
 * size against a dark backdrop with the reader's whole attention on it, had no `onError` at all. A
 * file deleted between the tile painting and the reader clicking it opened a dialog containing
 * exactly the placeholder the tile path exists to avoid.
 *
 * THE TILE CANNOT COVER THIS ONE. Its own `<img>` has already loaded by the time there is anything
 * to click, and a loaded image does not fire `error` again because the file behind it went away; the
 * request that finds out is this one. Nor can the probe beside it: `useDocumentIsGone` deliberately
 * never asks about a picture, because a picture's own load is supposed to be the answer — and this
 * is the load it meant.
 *
 * IT STAYS OPEN AND SAYS SO, rather than closing itself. The reader opened this deliberately, and a
 * dialog that vanishes on its own leaves them looking at the transcript with no idea what happened
 * and their focus wherever the close put it. The sentence in place answers the question they
 * actually asked. Escape and the close button still work, and the state resets when the popup
 * unmounts, so reopening genuinely tries again rather than remembering a failure.
 *
 * ITS OWN COMPONENT, AND EXPORTED, SO THE FAILURE CAN BE TESTED AT ALL: Base UI portals this popup
 * and under happy-dom the portal never mounts — checked, and recorded in the test named "a thumbnail
 * is a crop" — so there is no way to reach this `<img>` through the trigger. Same reason
 * `sameAttachmentRow` is exported: the behaviour is worth pinning and the thing it lives inside
 * cannot be mounted here.
 */
export function LightboxPicture({
  filename,
  url,
}: {
  filename?: string;
  url: string;
}) {
  const [failedToLoad, setFailedToLoad] = useState(false);

  if (failedToLoad) {
    return (
      /*
       * `note` rather than `alert`, for the reason the tile's own missing card gives at length: an
       * assertive live region cuts across whatever a screen reader is saying, and this is an answer
       * to something the reader just did rather than an emergency. Light-on-dark because it is
       * drawn against the lightbox's own backdrop, where `text-destructive` is unreadable.
       */
      <div
        className="flex flex-col items-center gap-3 p-8 text-center text-white"
        role="note"
      >
        <IconAlertTriangle className="size-8" />
        <p className="text-sm">{unavailableSentence(filename)}</p>
      </div>
    );
  }

  return (
    <img
      alt={filename ?? i18n.t("Attachment")}
      className="max-h-[88svh] max-w-[92vw] rounded-lg object-contain"
      onError={() => setFailedToLoad(true)}
      src={url}
    />
  );
}

/**
 * The square, opened.
 *
 * The tile is a crop — that is the price of a tidy row — so there has to be a way to see the whole
 * picture, and it used to be `target="_blank"`. A new tab is a worse answer than it looks: it drops
 * the reader out of the conversation they were reading, the browser shows the raw file against its
 * own chrome with no way back but the back button, and on a phone it is a context switch away from
 * the channel entirely. A dialog closes on Escape and puts them back exactly where they were.
 *
 * Built on the app's `Dialog` so focus trapping, scroll locking and Escape behave the way they do
 * everywhere else, but with its card stripped off: `max-w-none border-0 bg-transparent p-0
 * shadow-none` leaves the picture as the only lit thing against a dark backdrop.
 *
 * THE CLOSE BUTTON IS FIXED TO THE VIEWPORT, not to the popup, which is why `showCloseButton` is
 * off and this draws its own. Pinned to the popup it would sit on the picture — invisible over a
 * pale one, and moving with every image's shape.
 */
function AttachmentLightbox({
  children,
  filename,
  url,
}: {
  children: React.ReactNode;
  filename?: string;
  url: string;
}) {
  const label = filename ?? i18n.t("Attachment");
  /*
   * Controlled only so that clicking the dark space around the picture closes it, the way every
   * lightbox a reader has used does. The popup covers the viewport (see below), so it — not the
   * backdrop underneath — is what receives that click, and Base UI's own dismiss never fires.
   */
  const [open, setOpen] = useState(false);

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        // A button, not a link: it opens something on this page, and a middle-click offering a new
        // tab to a raw image file is not the promise this makes. `block` so the tile is not sitting
        // on a text baseline with a stray gap under it.
        className="block cursor-zoom-in overflow-hidden rounded-xl"
        render={<button aria-label={`Open ${label}`} type="button" />}
      >
        {children}
      </DialogTrigger>
      <DialogContent
        /*
         * THE CARD IS STRIPPED OFF AND THE POPUP IS MADE FULL-SCREEN, and the second half is not
         * cosmetic. `DialogContent` centres itself with `-translate-x-1/2 -translate-y-1/2`, and a
         * transform on an ancestor is what `position: fixed` resolves against — so a close button
         * "fixed to the viewport" inside it landed 72px down and 30px in from the corner instead of
         * at it. Measured, not guessed. A popup that already IS the viewport has no transform, and
         * `absolute` in it means the corner it looks like it means.
         *
         * Centring by flex rather than by width also lets the picture keep its own shape: as a
         * stretched flex child it was drawn 1012px wide for a 644px image, letterboxed inside a box
         * far bigger than itself.
         */
        className="inset-0 top-0 left-0 h-full max-h-none w-full max-w-none translate-x-0 translate-y-0 items-center justify-center rounded-none border-0 bg-transparent p-0 shadow-none"
        onClick={(event) => {
          if (event.target === event.currentTarget) setOpen(false);
        }}
        overlayClassName="bg-black/80 supports-backdrop-filter:backdrop-blur-sm"
        showCloseButton={false}
      >
        {/* Named for a screen reader; the picture carries the same name in its alt text. */}
        <DialogTitle className="sr-only">{label}</DialogTitle>
        <LightboxPicture filename={filename} url={url} />
        <DialogClose
          render={
            <button
              aria-label={i18n.t("Close")}
              className="absolute top-4 right-4 grid size-9 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
              type="button"
            />
          }
        >
          <IconX className="size-5" />
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}

/**
 * What a failed activity is called on screen.
 *
 * An `activityType` is a protocol name and reads like one, so the boundary's sentence gets a phrase
 * a person can read instead. An unknown type falls back to its own name rather than to something
 * vague: whoever registered it will recognise it, and nobody else can act on either wording.
 */
function activityName(activityType: string): string {
  return activityType === "open-generative-ui"
    ? "This agent's generated interface"
    : activityType;
}

/**
 * One activity, drawn by whichever renderer claims its type.
 *
 * The renderer comes from the SDK's registry, so an activity nobody registered draws nothing and
 * this returns null rather than an empty row — unlike a tool call, which always has a line to fall
 * back to because a call that happened is worth reporting even undrawn. An activity is the drawing;
 * with no renderer there is nothing to say about it.
 *
 * The memo boundary earns its place differently here than on a tool call. It cannot spare this
 * component its own churn — a generated interface streams, and `content` is a new object on every
 * chunk, which is exactly when it must re-render — but it does stop the sentence being typed after it
 * from re-rendering a mounted iframe.
 */
const TranscriptActivity = memo(function TranscriptActivity({
  message,
  projectId,
}: {
  message: ActivityMessage;
  projectId?: string;
}) {
  const { renderActivityMessage } = useRenderActivityMessage();
  /*
   * Drawn before generative UI was switched on (a cold load: the capabilities answer or the runtime
   * connection still on its way), an activity found no renderer. Read so it redraws when the
   * renderers arrive, rather than staying blank until its own message next changes; see
   * `LateRenderersWatch`, which the transcript mounts once for all of them.
   */
  useContext(LateRenderersContext);
  const call =
    message.activityType === VOICE_CHAT_ACTIVITY
      ? (message.content.call as VoiceChatEntry)
      : null;
  const drawn = call ? (
    <VoiceChatCard call={call} />
  ) : isCanvasActivity(message) ? (
    <CanvasCard message={message} />
  ) : (
    renderActivityMessage(message)
  );
  if (!drawn) return null;

  /*
   * A generated interface can be kept as a Page (#798). The activity carries the surface's
   * operations, so the footer saves exactly what was drawn. A canvas surface already lives in the
   * canvas, so it gets no second "Save as Page".
   */
  const surface =
    message.activityType === "generative-ui-surface" &&
    !isCanvasActivity(message) &&
    Array.isArray(
      (message.content as { operations?: unknown } | undefined)?.operations,
    )
      ? (message.content as unknown)
      : null;

  return (
    <Arriving happenedAt={call?.startedAt}>
      <ToolRenderBoundary name={activityName(message.activityType)}>
        {drawn}
      </ToolRenderBoundary>
      {surface ? (
        <InteractiveSurfaceFooter
          {...(projectId ? { projectId } : {})}
          surface={surface}
        />
      ) : null}
    </Arriving>
  );
});

/**
 * One drawn tool call, memoised on the same terms.
 *
 * The `toolCall` object is rebuilt here from its parts rather than passed down, because the one on
 * the message is a new object on every chunk and would defeat the memo exactly as the text items
 * did. A finished chart re-rendering on every token of the sentence after it is not free.
 *
 * `useRenderToolCall` is called HERE rather than passed in as a prop: a function whose identity the
 * parent cannot guarantee is the classic way to make a memo boundary useless.
 */
const ToolCallBody = memo(function ToolCallBody({
  toolCallId,
  runId,
  name,
  args,
  result,
  latest,
  spokeAfter,
}: {
  toolCallId: string;
  /** The run the call was made in, when its id is reused in the conversation. See `call-runs`. */
  runId?: string;
  name: string;
  args: string;
  result?: string;
  /** Nothing said or queued since this call, and the Bot is not working. See `CardPlace`. */
  latest: boolean;
  /** The Bot said something after this call in its turn. See `ToolPlace`. */
  spokeAfter: boolean;
}) {
  const renderToolCall = useRenderToolCall();
  const toolCall = useMemo(
    () => ({
      id: toolCallId,
      type: "function" as const,
      function: { name, arguments: args },
    }),
    [toolCallId, name, args],
  );

  // Another harness's tool under one of Claude Code's names falls back to ServerToolLine.
  // `render_ui` keeps its own step line ("Drawing an interface"/"Drew an interface"): the row is not
  // empty, so it leaves no gap, and the person sees what the agent did (#3117).
  const drawn = foreignCodingCall(name, args)
    ? null
    : renderToolCall({
        toolCall,
        ...(result === undefined
          ? {}
          : {
              toolMessage: {
                id: `${toolCallId}-result`,
                role: "tool",
                toolCallId,
                content: result,
              },
            }),
      });

  const place = useMemo(
    () => ({ toolCallId, latest, spokeAfter }),
    [toolCallId, latest, spokeAfter],
  );

  return (
    <ToolRenderBoundary
      final={toolCallFinal(args, result)}
      name={name}
      resetKey={args}
    >
      <ToolPlaceContext.Provider value={place}>
        {/*
         * A TOOL WITH NO REGISTERED RENDERER STILL HAPPENED, and since tools moved to the server
         * that is now the ordinary case rather than the exception: MCP tools execute in the runtime
         * and register no renderer here at all. `renderToolCall` still draws the components the app
         * registers, and everything else lands below.
         *
         * What was called, shimmering until its result arrives, and then the server's own words
         * drawn the way a Bot's prose is drawn.
         *
         * WHILE OPENBOT ASKS ABOUT IT, ITS CARD IS DRAWN HERE INSTEAD. The server stops the turn and
         * opens a request for the person, and this line would otherwise shimmer with no way to
         * answer it but the Bots page. The same card a computer step draws (see `approval-tools`),
         * read from the same inbox, and the line comes back once it is decided.
         */}
        {/*
         * A REGISTERED RENDERER DOES NOT GET TO HIDE THE CARD. The hand-off marker is a renderer,
         * and a delegation can itself be the action this person must allow ("ask before making
         * changes" covers `delegate`); drawing the marker instead of the card left the turn
         * waiting with no visible answer. The card owns the line while the request is pending and
         * gives it back to the tool's renderer once decided.
         */}
        <InlineApproval
          runId={runId}
          toolCallId={toolCallId}
          fallback={
            drawn ?? (
              <ServerToolLine
                args={args}
                name={name}
                place={{ toolCallId, latest }}
                result={result}
              />
            )
          }
        />
      </ToolPlaceContext.Provider>
    </ToolRenderBoundary>
  );
});

/**
 * A row of tool calls, drawn by ONE component whatever it holds, so a row is never rebuilt as its
 * calls change. A lone call is the line or card it always was; a run, or a browser step, is the
 * folded group. Both a `tools` group and a single `tool` item come through here, because a lone call
 * can be either over its life (it stops folding once its answer asks the person) under one key; see
 * `groupToolSteps`.
 */
type ToolRowProps = {
  id: string;
  steps: ToolGroup["steps"];
  active: boolean;
  /** The row's turn is still running. See `TurnInFlightContext`. */
  inFlight: boolean;
  latest: boolean;
  /** The Bot said something after this row in its turn. See `ToolPlace`. */
  spokeAfter: boolean;
  /** The conversation, for the undo line the row may carry (#625 r2). */
  threadId?: string;
};

/**
 * Whether a tool row would draw the same thing. `groupToolSteps` builds new step objects and a new
 * array on every render (it has to: the agent mutates the messages in place), so the default memo
 * check saw a change on every token of a reply streaming below and redrew every finished tool group
 * in the history, markdown inside collapsed details included. What a row draws is its steps' calls
 * and results, and those are what is compared. Exported for its test.
 */
export function sameToolRow(a: ToolRowProps, b: ToolRowProps): boolean {
  return (
    a.id === b.id &&
    a.threadId === b.threadId &&
    a.active === b.active &&
    a.inFlight === b.inFlight &&
    a.latest === b.latest &&
    a.spokeAfter === b.spokeAfter &&
    a.steps.length === b.steps.length &&
    a.steps.every((step, index) => {
      const other = b.steps[index];
      return (
        other !== undefined &&
        step.id === other.id &&
        step.result === other.result &&
        step.toolCall.function.name === other.toolCall.function.name &&
        step.toolCall.function.arguments === other.toolCall.function.arguments
      );
    })
  );
}

const ToolRow = memo(function ToolRow({
  id,
  steps,
  active,
  inFlight,
  latest,
  spokeAfter,
  threadId,
}: ToolRowProps) {
  const [only] = steps;
  return (
    <TurnInFlightContext.Provider value={inFlight}>
      <Arriving>
        {steps.length === 1 &&
        only &&
        !isBrowserStep(only) &&
        // A subtask is drawn as work even alone, so a second call joining it does not change its shape.
        only.toolCall.function.name !== SUBAGENT_TOOL ? (
          <ArgumentsArrivingContext.Provider value={active}>
            <ToolCallBody
              args={only.toolCall.function.arguments}
              latest={latest}
              name={only.toolCall.function.name}
              result={only.result}
              runId={
                only.messageId === undefined
                  ? undefined
                  : runOfToolCall(only.messageId, only.toolCall.id)
              }
              spokeAfter={spokeAfter}
              toolCallId={only.toolCall.id}
            />
          </ArgumentsArrivingContext.Provider>
        ) : (
          <ToolActivity active={active} group={{ kind: "tools", id, steps }} />
        )}
      </Arriving>
      <ToolUndoLine steps={steps} threadId={threadId} />
    </TurnInFlightContext.Provider>
  );
}, sameToolRow);

/**
 * A tool the runtime executed, drawn for the person watching.
 *
 * Named from the reader's side: what was done, against which server, with the server's own words
 * behind a disclosure. The identifier the model was offered never reaches the screen.
 *
 * Exported for its tests, which draw it without the chat library's provider `ToolCallBody` needs.
 */
export function ServerToolLine({
  name,
  args,
  result,
  place,
}: {
  name: string;
  /** What the call was given, as the model wrote it. Read only for what a step acted on. */
  args?: string;
  result?: string;
  /** Where this call sits in the conversation, for an app card that may carry the task on. */
  place?: CardPlace;
}) {
  /*
   * NO RESULT IS NOT THE SAME AS WORKING. The call is working only while its turn is: the same
   * signal the folded rows use (`TurnInFlightContext`). A call whose run was stopped, or dropped,
   * reloads with no result for good, and drawing it as running pulsed it forever until the next
   * message repaired the history. A pending approval never reaches this line: its card takes the
   * line while the request is pending (see `InlineApproval`).
   */
  const turnRunning = useContext(TurnInFlightContext);
  const noResult = result === undefined;
  const running = noResult && turnRunning;
  const stopped = noResult && !turnRunning;
  /*
   * A step cut off with its outcome unknown is named as it was while under way, since nobody knows
   * it was done. Ported from CopilotKit/OpenBot, #1696 and #2235 (MIT).
   */
  const interrupted = cutOffStep(result);
  const named = readToolName(name, noResult || interrupted);
  const folders = useContext(FolderNamesContext);
  // The file a file step read or saved, as a computer's own file steps name it; a step on a folder
  // on the person's computer names the folder too ("todo.txt in share").
  const detail =
    named.detail ??
    folderStepSubject(name, args, folders) ??
    ownToolSubject(name, args) ??
    // The attached file a read was of, by the name its answer carries.
    (name === READ_ATTACHMENT_TOOL && result !== undefined
      ? attachmentReadName(asText(result))
      : undefined);
  /*
   * A refusal is not a result, and must not read like one.
   *
   * The server says which it is rather than the browser inferring it from the wording, because the
   * wording is a policy message an administrator can rewrite and the first rephrasing would break
   * any guess made here. See REFUSAL_MARKER in server/src/plugins/tools.ts.
   */
  const answer = result === undefined ? undefined : asText(result);
  // Behind the marker, or a step the person declined on the conversation's card. See `refusalOf`.
  const reason = refusalOf(answer);
  const refused = reason !== undefined;
  // Asked for a tool it was never offered: it didn't work, and what the runtime said was for the model.
  const unoffered = unofferedTool(result);
  const failed =
    !refused && !interrupted && (unoffered || toolResultFailed(result));
  const role = researchRoleOfCall(name);
  /*
   * A search with its results in reads as done. A research step is named for what it does ("Search
   * the web"), which on a line of its own, finished, read as a search still going on; folded with
   * other steps it has always read "Searched the web". Ported from CopilotKit/OpenBot, #2612 (MIT).
   */
  const label = i18n.t(
    role === "search" && !running && !interrupted && !refused && !failed
      ? "Searched the web"
      : named.label,
  );
  /*
   * The marker is for this component, not for the reader. Left in, a refusal reads "Blocked" in the
   * label and then "Refused." again in the first two words of the body, which is the same fact three
   * times over by the end of the sentence. Stripped here rather than on the server, because the
   * server's copy is what the model is told and "Refused." in front of a reason is right for it.
   */
  const body = refused ? reason : answer;
  // A Team Bot asking to use this person's own account draws its consent card, not the sentence.
  const consent = refused ? readTeamBotConsent(body) : null;
  if (consent) return <TeamBotConsentCard {...consent} />;
  /*
   * An app this call could not use draws a card with the step that fixes it, not the name of a
   * screen: a refusal carrying the marker, or the answer of the one tool whose whole job is to put
   * that card on screen. Only that tool's ordinary answer is read for a marker — any other result
   * is somebody else's text, and a card must not be conjured out of it.
   */
  const card = refused
    ? readConnectPrompt(body)
    : name === SHOW_APP_ACCESS_TOOL
      ? readConnectPrompt(answer)
      : null;
  if (card) return <AppAccessCard place={place} prompt={card} />;
  /*
   * THAT TOOL'S OTHER ANSWERS ARE FOR THE MODEL. An app nobody can name comes back as plain text
   * telling the Bot to say so plainly and not to browse to it — an instruction, which read by the
   * person looks like the Bot being told off in front of them. The line still says the check
   * happened; the Bot's own reply says what it found.
   */
  /*
   * A folder step that did not happen says which file and why on its line, as a step on the Bot's
   * own computer does ("Blocked: Save a file  notes.txt · You declined it."), and the reason is said
   * in the person's words, not the sentence written for the Bot.
   */
  const folderRefusal =
    refused && name.startsWith("host_")
      ? [detail, outcomeForPerson(reason ?? "")].filter(Boolean).join(" · ")
      : undefined;
  const shown =
    name === SHOW_APP_ACCESS_TOOL || folderRefusal !== undefined
      ? undefined
      : interrupted
        ? // What the Bot was told is for the Bot. The person is told what happened.
          CUT_OFF_SENTENCE
        : unoffered
          ? UNOFFERED_TOOL_SENTENCE
          : refused && body
            ? outcomeForPerson(body)
            : answersTheModel(name)
              ? // Written for the model. A tool search opens to the tools it found, in words.
                name === SEARCH_TOOLS
                ? foundToolsInWords(answer)
                : undefined
              : // A folder step's answer for the model (JSON, grant ids) is said in words or left out.
                folderStepBody(name, body);
  /*
   * A web search or a page read opens to the pages it found, not to the provider's JSON. The list
   * bounds itself (a few results, each cut to a few lines), so the line does not scroll around it.
   */
  const sources =
    role && shown && !refused && !failed && !interrupted
      ? readResearchSources(shown)
      : null;
  if (role && sources)
    return (
      <ToolLine
        {...(detail ? { detail } : {})}
        bare
        icon={
          <StepIcon
            kind={role === "search" ? "search" : "fetch"}
            size="size-3.5"
          />
        }
        label={label}
        running={running}
        stopped={stopped}
      >
        <ResearchResults
          label={RESEARCH_RESULTS_LABELS[role]}
          sources={sources}
        />
      </ToolLine>
    );
  return (
    <ToolLine
      {...((folderRefusal ?? detail)
        ? { detail: folderRefusal ?? detail }
        : {})}
      // A blocked step did not happen: "Blocked: Save a file", never "Blocked: Saved a file".
      {...(refused ? { attempted: ownToolAttempt(name) ?? undefined } : {})}
      // The no-folders answer is a whole sentence, not a file name (#599): it wraps, never "…".
      detailWrap={name === "host_list_folders" && refused}
      label={label}
      refused={refused}
      failed={failed}
      running={running}
      stopped={stopped}
      interrupted={interrupted}
    >
      {shown ? (
        <Streamdown components={markdownComponents} plugins={markdownPlugins}>
          {forDisplay(shown)}
        </Streamdown>
      ) : null}
    </ToolLine>
  );
}

/**
 * The tools a search found, one to a line by the name a step gives each ("Send email on Gmail"). The
 * search answers the model, naming each tool by the id it is offered under
 * (`mcp__composio-gmail__GMAIL_SEND_EMAIL`), and the step opened to that answer as it was.
 */
function foundToolsInWords(answer: string | undefined): string | undefined {
  const names = answer ? toolsFound(answer) : [];
  if (names.length === 0) return undefined;
  return names
    .map((name) => {
      const { label, detail } = readToolName(name);
      return `- ${detail ? `${label} on ${detail}` : label}`;
    })
    .join("\n");
}

/* Moved beside the turns it also decides; re-exported for the callers that read it from here. */
export { isPersonSentMessage };

/**
 * WHERE THE CONVERSATION HAS GOT TO, for an app card that may carry its task on once the app is
 * ready (see `lib/copilot/carry-on.ts`): the index from which a row is still the latest thing, or
 * past the end when none is.
 *
 * A card is the latest thing while nothing has been said to the Bot since it, nothing is queued, and
 * the Bot is not working: past that, the conversation has moved on, and an older task is not picked
 * up again underneath it. ANY USER TURN COUNTS, a routine firing included — unlike the scroll
 * machinery's `isPersonSentMessage`. A firing is not the person speaking, but it is a new task the
 * Bot has answered, and "please carry on" sent after it would land on the routine's work rather than
 * on the task the card interrupted. Exported so it can be checked without mounting anything.
 */
export function latestFrom(
  items: readonly TranscriptItem[],
  { busy, queued }: { busy: boolean; queued: number },
): number {
  if (busy || queued > 0) return items.length;
  return (
    items.findLastIndex(
      (item) =>
        (item.kind === "text" && item.role === "user") ||
        item.kind === "attachments",
    ) + 1
  );
}

/**
 * The turn a row belongs to.
 *
 * The attachments row is identified as `${messageId}:attachments` by `toVisibleChatItems`, so that
 * it and the caption beneath it can be told apart while still belonging to one turn. The id of the
 * message they were sent in is the part before the last colon.
 */
function turnOf(item: TranscriptItem): string {
  if (item.kind !== "attachments") {
    return item.id;
  }
  const separator = item.id.lastIndexOf(":");
  return separator === -1 ? item.id : item.id.slice(0, separator);
}

/**
 * Which rows the scroller may lift to the top of the viewport: THE FIRST ROW OF EACH TURN THE
 * PERSON SENT, and only that one.
 *
 * The scroller reads `data-scroll-anchor` off the rows appended in one go, takes the first it finds
 * and scrolls it to the top with a peek of the answer above it — but finding MORE THAN ONE among
 * that same batch it gives up on the ambiguity and jumps to the end instead. One turn is very often
 * several rows: a caption and its screenshot, or three files pasted together, all arrive at once.
 * So "every row a person sent" is not the rule; "the first row of every turn a person sent" is, and
 * the difference between them is the whole anchoring behaviour of an ordinary captioned message.
 *
 * A Bot's prose is never an anchor — the anchor exists to hold the QUESTION at the top while the
 * answer streams in underneath it — and neither is a routine firing, which arrived wearing
 * `role: "user"` without anybody having typed anything.
 *
 * Order is `toVisibleChatItems`' order, which puts a turn's attachments before its caption, so a
 * turn carrying a file is anchored on the first file and a plain one on its text. That is the right
 * end to hold: the picture is the top of what the person sent, and anchoring on the caption
 * underneath it would scroll the picture off the top of the pane.
 */
/**
 * The rows drawn above the opening, `from` up to `split`, each page led by its edge (see
 * `PageEdge`). An edge whose row has gone keeps a place inside the drawn range, so it is never
 * dropped: dropping the element that was the first child is what turns a prepend into a jump.
 */
function earlierRows(
  pages: { from: number; split: number; edges: readonly PageEdge[] },
  row: (index: number) => ReactNode,
): ReactNode[] {
  const out: ReactNode[] = [];
  for (let index = pages.from; index <= pages.split; index += 1) {
    for (const edge of pages.edges) {
      if (edge.index === index)
        out.push(<div data-page-edge="" hidden key={edge.key} />);
    }
    if (index < pages.split) out.push(row(index));
  }
  return out;
}

function anchorRowIds(
  items: readonly TranscriptItem[],
  history: ReadonlySet<string>,
): Set<string> {
  const anchors = new Set<string>();
  const claimed = new Set<string>();

  for (const item of items) {
    const sent =
      item.kind === "attachments" ||
      (item.kind === "text" && isPersonSentMessage(item.role, item.text));
    if (!sent) continue;

    const turn = turnOf(item);
    if (claimed.has(turn)) continue;
    claimed.add(turn);
    // A turn already there when the conversation opened is read, not sent: see the caller.
    if (history.has(item.id)) continue;
    anchors.add(item.id);
  }

  return anchors;
}

/**
 * When the work block at `index` ended, for its "Trabalhou por" (#649): the next row the server
 * timed, up to the answer or the next turn. A block followed by sources or a delivered file keeps
 * looking; a boundary row (a question, an approval) stops the block, and the next block is its own.
 */
function blockEndedAt(
  items: readonly TranscriptItem[],
  index: number,
): string | undefined {
  for (let next = index + 1; next < items.length; next += 1) {
    const item = items[next];
    if (item === undefined) break;
    if (item.kind === "text" && item.role === "user") break;
    if (item.kind === "attachments" || item.kind === "work") break;
    if (
      (item.kind === "text" && item.role === "assistant") ||
      item.kind === "reasoning" ||
      item.kind === "tool"
    ) {
      const at = item.kind === "tool" ? (item.resultAt ?? item.at) : item.at;
      if (at !== undefined) return at;
    }
  }
  return undefined;
}

/**
 * The only way to actually enforce exhaustiveness over `VisibleChatItem`: the
 * `item` parameter is typed `never`, so a branch that reaches here with a
 * member of the union still unhandled fails to compile, rather than a
 * trailing `: null` that accepts anything and renders nothing for it.
 */
function assertNever(_item: never): null {
  return null;
}

const SEND_SCROLL_MS = 700;

/**
 * Whether the viewport should glide for a beat because the person just sent something.
 *
 * ONLY FOR A SEND MADE WHILE THE CONVERSATION IS OPEN. The newest person-sent id also changes while
 * history is restored, batch by batch, and gliding then animated the scroller's jump to the bottom
 * of a channel being opened: the conversation visibly loaded and then slid. The first id seen once
 * history is in is the baseline, never a send.
 *
 * Exported so it can be checked without mounting anything.
 */
export function shouldGlideOnSend({
  previous,
  next,
  restoring,
  reducedMotion,
}: {
  previous: string | null;
  next: string | null;
  restoring: boolean;
  reducedMotion: boolean;
}): boolean {
  return (
    !restoring &&
    !reducedMotion &&
    previous !== null &&
    next !== null &&
    previous !== next
  );
}

function useSmoothSendScroll(
  viewport: React.RefObject<HTMLDivElement | null>,
  newestUserMessageId: string | null,
  restoring: boolean,
  onSend: () => void,
) {
  const reducedMotion = useReducedMotion();
  const seenRef = useRef<string | null>(null);
  /*
   * Whether the conversation has been seen open since it was restored. Separate from `seenRef`:
   * the glide needs a previous message to compare with, but a send does not. In a routine's channel
   * that holds only firings, the person's first message has nothing before it and is still a send.
   */
  const openRef = useRef(false);

  useLayoutEffect(() => {
    const element = viewport.current;
    const previous = seenRef.current;
    const wasOpen = openRef.current;
    // Nothing is recorded while restoring, so the first id after it is a baseline (see above).
    seenRef.current = restoring ? null : newestUserMessageId;
    openRef.current = !restoring;

    // A send picks following back up whatever the motion setting; only the glide depends on it.
    if (
      wasOpen &&
      !restoring &&
      newestUserMessageId !== null &&
      newestUserMessageId !== previous
    ) {
      onSend();
    }

    if (
      element === null ||
      !shouldGlideOnSend({
        previous,
        next: newestUserMessageId,
        restoring,
        reducedMotion: reducedMotion ?? false,
      })
    ) {
      return;
    }

    element.style.scrollBehavior = "smooth";
    const timer = window.setTimeout(() => {
      element.style.scrollBehavior = "";
    }, SEND_SCROLL_MS);

    return () => {
      window.clearTimeout(timer);
      element.style.scrollBehavior = "";
    };
  }, [newestUserMessageId, onSend, reducedMotion, restoring, viewport]);
}

/**
 * The thinking row wearing the conversation's agent: its face, when the conversation has exactly one.
 * A group has no single speaker for a thought, so it keeps the row's plain mark. The lookup lives
 * here, not in `ChatTranscript`, so a conversation with no thinking asks for nothing (#375).
 */
function ThinkingRow({
  channelId,
  ...props
}: { channelId: string | undefined } & Omit<
  ComponentProps<typeof ReasoningRow>,
  "agentId"
>) {
  const channel = useQuery({
    ...channelQueryOptions(channelId ?? ""),
    enabled: Boolean(channelId),
  });
  const agentIds = channel.data?.agentIds ?? [];
  const thinkerId = agentIds.length === 1 ? agentIds[0] : undefined;
  return (
    <ReasoningRow {...props} {...(thinkerId ? { agentId: thinkerId } : {})} />
  );
}

/** The transcript's one `LateRenderersWatch`, with what it needs from the provider and the server. */
function TranscriptRenderersWatch({
  onVersion,
}: {
  onVersion: (version: number) => void;
}) {
  const { copilotkit } = useCopilotKit();
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  return (
    <LateRenderersWatch
      core={copilotkit}
      onVersion={onVersion}
      settled={capabilities?.generativeUi}
    />
  );
}

/** Attach the server's clock to the rows that have one; never to a row it did not time (#490). */
function withMessageTimes(
  items: readonly VisibleChatItem[],
  times: Readonly<Record<string, string>>,
  toolTimes: ReadonlyMap<string, string>,
  toolResultTimes: ReadonlyMap<string, string>,
): VisibleChatItem[] {
  return items.map((item) => {
    if (item.kind === "text" || item.kind === "reasoning") {
      if (item.at !== undefined) return item;
      const at = times[item.id];
      return at === undefined ? item : { ...item, at };
    }
    if (item.kind === "tool") {
      if (item.at !== undefined && item.resultAt !== undefined) return item;
      const at = item.at ?? toolTimes.get(item.toolCall.id);
      const resultAt = item.resultAt ?? toolResultTimes.get(item.toolCall.id);
      if (at === undefined && resultAt === undefined) return item;
      return {
        ...item,
        ...(at === undefined ? {} : { at }),
        ...(resultAt === undefined ? {} : { resultAt }),
      };
    }
    return item;
  });
}

/** A centred day label before the first message of each local day (#490). */
function withDaySeparators(
  items: readonly VisibleChatItem[],
): VisibleChatItem[] {
  const out: VisibleChatItem[] = [];
  let previous: string | null = null;
  for (const item of items) {
    if (item.kind === "text" && item.at !== undefined) {
      const key = dayKey(item.at);
      if (key !== null && key !== previous) {
        out.push({ kind: "day", id: `day-${key}`, at: item.at });
        previous = key;
      }
    }
    out.push(item);
  }
  return out;
}

/**
 * First visible item in the opening history whose timestamp is strictly after `lastReadAt` (#813).
 * Returns `null` when there is no cutoff, the cutoff is invalid, or every item is already read.
 */
function findFirstUnreadId(
  items: readonly TranscriptItem[],
  lastReadAt: string | null | undefined,
  messageTimes: Readonly<Record<string, string>> = NO_MESSAGE_TIMES,
  historyIds?: ReadonlySet<string> | null,
): string | null {
  if (!lastReadAt) return null;
  const cutoff = Date.parse(lastReadAt);
  if (!Number.isFinite(cutoff)) return null;
  for (const item of items) {
    if (item.kind === "day") continue;
    if (historyIds && !historyIds.has(item.id)) continue;
    const at =
      item.kind === "text" || item.kind === "reasoning"
        ? (item.at ?? messageTimes[item.id])
        : item.kind === "attachments"
          ? messageTimes[item.id.replace(/:attachments$/, "")]
          : item.kind === "tool"
            ? (item.resultAt ?? item.at)
            : item.kind === "work"
              ? item.entries.find(
                  (entry) =>
                    entry.kind === "tool" || entry.kind === "reasoning",
                )?.at
              : undefined;
    if (!at) continue;
    const ms = Date.parse(at);
    if (Number.isFinite(ms) && ms > cutoff) return item.id;
  }
  return null;
}

/** Hoje / Ontem / the short date, in a quiet pill. */
function DaySeparator({ at }: { at: string }) {
  const label = formatDayLabel(at);
  if (label === null) return null;
  return (
    <span className="rounded-full bg-muted px-3 py-1 font-medium text-[11px] text-muted-foreground">
      {label}
    </span>
  );
}

/** A read of what's new in the conversation that failed every time it was tried. */
export type NewerMessages = {
  /** Read what's new again. */
  retry: () => void;
};

/**
 * What's new couldn't be read: a reply sent from another tab or by a routine, which only that read
 * brings in. Said in its own words (nothing earlier is missing), and only once the reads tried again
 * by themselves have failed too (`pull` in channel-chat.tsx), with Try again as the last resort.
 *
 * OVER THE BOTTOM OF THE VIEW, AS THE OLDER-PAGE LINE IS OVER ITS TOP, AND FOR THE SAME REASON: it
 * takes no room, so no row moves.
 *
 * Ported from CopilotKit/OpenBot #3872 (MIT).
 */
function NewerMessagesRow({ newer }: { newer: NewerMessages }) {
  return (
    <div
      className="pointer-events-none absolute inset-x-0 bottom-14 z-10 flex justify-center"
      data-newer-messages="failed"
      role="status"
    >
      <div className="pointer-events-auto flex h-8 items-center gap-1 rounded-full border border-border bg-background px-3 text-muted-foreground text-sm shadow-xs">
        <span>{i18n.t("Couldn't load new messages.")}</span>
        <Button onClick={newer.retry} size="xs" variant="ghost">
          {i18n.t("Try again")}
        </Button>
      </div>
    </div>
  );
}

/*
 * AT THE END, AND FOLLOWING IT, THE BROWSER'S OWN SCROLL ANCHORING IS OFF. Anchoring keeps the row at
 * the top of the view where it is when what is above it moves, which is right for a reader holding a
 * place and wrong for one at the newest message. Following the end is the scroller's job, so the
 * browser stays out of it there; anywhere else anchoring stays on and helps hold the reader's place.
 */
const AT_THE_END: CSSProperties = { overflowAnchor: "none" };

function TranscriptViewport({
  style,
  ...props
}: ComponentProps<typeof MessageScrollerViewport> & {
  "data-following"?: boolean;
}) {
  const more = useMessageScrollerScrollable().end;
  const atTheEnd = props["data-following"] === true && !more;
  return (
    <MessageScrollerViewport
      {...props}
      style={atTheEnd ? { ...style, ...AT_THE_END } : style}
    />
  );
}

export const ChatTranscript = memo(function ChatTranscript({
  threadId,
  learningEvents = EMPTY_LEARNING_EVENTS,
  focusMessageId,
  lastReadAt,
  hasEarlier = false,
  loadingEarlier = false,
  earlierError = false,
  onLoadEarlier,
  channelId,
  projectId,
  onOpenFile,
  onOpenHostFile,
  busy = false,
  commandLabels = "",
  intro,
  messages,
  messageTimes = NO_MESSAGE_TIMES,
  queued = EMPTY_QUEUE,
  agent,
  work,
  restoring = false,
  fromCache = false,
  newer,
  stopped,
  onCarryOn,
  onRetry,
  stoppedCode,
  stoppedAccounts,
  stoppedApproval,
  working,
  onReplyTo,
  reactions,
  onReact,
  onMarkUnread,
  markedMessageId,
  actionsPending = false,
}: ChatTranscriptProps) {
  const readBackVersion = useSyncExternalStore(onReadBack, readBackCount);
  const isDrawn = useDrawnTool();
  /*
   * THE MESSAGE'S OWN ACTIONS (#474), in one stable value for the screen. Rows are memoised on
   * primitives and must not be handed a fresh object of handlers on each render, so the value is
   * built here and each row reads it from the context.
   *
   * Copy is the only one that keeps state — the word turns into "Copied" for a moment — and it keeps
   * it per message, so copying one line does not say "Copied" on the next one.
   */
  const isMobile = useIsMobile();
  /*
   * A NOTICE PUT AWAY STAYS AWAY (#2716). Keyed to the turn it is about, so the same turn coming
   * back after a reload does not say it again, and the next turn does.
   */
  const stoppedNotice = useStoppedTurnDismissal(
    channelId ?? threadId ?? "",
    messages,
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  /*
   * THE TOUCH MENU'S ANCHOR (#487). The hold and the hidden "…" both write here; the dialog lives
   * once for the screen instead of inside every row, and it is portalled so the scroller's overflow
   * cannot clip it.
   */
  const [touchMenu, setTouchMenu] = useState<TouchMenuAnchor | null>(null);
  const openMenu = useCallback((anchor: TouchMenuAnchor) => {
    setTouchMenu(anchor);
    /*
     * THE HOLD CAN BE UNDONE BY A MOVE THAT PREDATES IT (#487). A slow finger's touchmove can reach
     * the page after the 420ms timer under load; the hook asks for this close and turns the same
     * touch into the pull it was. A real slide (its event after the open) never calls it.
     */
    return () =>
      setTouchMenu((current) =>
        current?.messageId === anchor.messageId ? null : current,
      );
  }, []);
  const selectMessageText = useCallback((messageId: string) => {
    /*
     * AFTER THE MENU IS GONE (#487). The v2 menu closes with a 140ms exit; selecting in the next
     * animation frame let Radix's focus restore collapse the range, and "Selecionar texto" left an
     * empty selection. The delay is the exit, not a guess: the same 140ms plus two frames.
     */
    window.setTimeout(() => {
      const element = viewportRef.current?.querySelector(
        `[data-message-id="${CSS.escape(messageId)}"] [data-slot="bubble-content"]`,
      );
      if (!(element instanceof HTMLElement)) return;
      /*
       * THE ROW THAT HOLDS IT BECOMES SELECTABLE UNTIL A TAP ELSEWHERE (#487). The phone's default
       * is `user-select: none` so a hold belongs to the menu; choosing Select text unlocks this one
       * message, and the next touch outside it puts the rule back.
       */
      const row = element.closest("[data-swipe-message]");
      if (row instanceof HTMLElement) {
        row.dataset.selectable = "true";
        const clear = (event: Event) => {
          if (row.contains(event.target as Node)) return;
          delete row.dataset.selectable;
          document.removeEventListener("pointerdown", clear, true);
          document.removeEventListener("touchstart", clear, true);
        };
        document.addEventListener("pointerdown", clear, true);
        document.addEventListener("touchstart", clear, true);
      }
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      if (!selection) return;
      selection.removeAllRanges();
      selection.addRange(range);
    }, 180);
  }, []);
  const copyMessage = useCallback((messageId: string, text: string) => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopiedId(messageId);
        window.setTimeout(
          () =>
            setCopiedId((current) => (current === messageId ? null : current)),
          1_600,
        );
      })
      .catch(() => undefined);
  }, []);
  /*
   * THE VALUE THE ROWS READ (#474). One object per change of what it says, built from the props the
   * screen passes: a screen with no `onReact` gets `null`, and its rows draw exactly what they drew
   * before any of this existed.
   */
  const actionStateRef = useRef<MessageActionSnapshot>({
    reactions,
    copiedId,
    markedMessageId,
    pending: actionsPending,
  });
  const actionListenersRef = useRef(new Set<() => void>());
  const subscribeActionState = useCallback((listener: () => void) => {
    actionListenersRef.current.add(listener);
    return () => {
      actionListenersRef.current.delete(listener);
    };
  }, []);
  const prevActionState = actionStateRef.current;
  const actionStateChanged =
    prevActionState.reactions !== reactions ||
    prevActionState.copiedId !== copiedId ||
    prevActionState.markedMessageId !== markedMessageId ||
    prevActionState.pending !== actionsPending;
  const actionVersionRef = useRef(0);
  if (actionStateChanged) {
    actionStateRef.current = {
      reactions,
      copiedId,
      markedMessageId,
      pending: actionsPending,
    };
    actionVersionRef.current += 1;
  }
  const actionVersion = actionVersionRef.current;
  useLayoutEffect(() => {
    if (actionVersion === 0) return;
    for (const listener of actionListenersRef.current) listener();
  }, [actionVersion]);
  const canvas = useContext(CanvasContext);
  const queryClient = useContext(QueryClientContext);
  const [savePageDraft, setSavePageDraft] = useState<{
    title: string;
    document: PageDocument;
  } | null>(null);
  const handleSaveAsPage = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const title = extractPageTitleFromMarkdown(
        trimmed,
        i18n.t("Agent reply"),
      );
      const document = markdownToPageDocument(trimmed, { channelId });
      const cachedCaps = queryClient?.getQueryData(
        deploymentCapabilitiesQueryOptions().queryKey,
      );
      const resolveCaps =
        cachedCaps !== undefined
          ? Promise.resolve(cachedCaps)
          : queryClient
            ? queryClient
                .fetchQuery(deploymentCapabilitiesQueryOptions())
                .catch(() => undefined)
            : Promise.resolve(undefined);
      void resolveCaps.then((caps) => {
        if (caps?.projects) {
          setSavePageDraft({ title, document });
          return;
        }
        void createPage({
          ownerScope: "business",
          title,
          document,
          ownerAgentId: agent?.id ?? null,
        })
          .then((res) => {
            void queryClient?.invalidateQueries({ queryKey: pageKeys.all });
            toast.add({ title: i18n.t("Saved as Page") });
            canvas?.openSavedPage?.(res.page.id);
          })
          .catch(() => {
            toast.add({
              title: i18n.t("Could not save as Page."),
              type: "error",
            });
          });
      });
    },
    [agent?.id, canvas, channelId, queryClient],
  );
  const handleExportMarkdown = useCallback((text: string) => {
    if (!text.trim()) return;
    exportReplyAsMarkdown(text, { fallbackTitle: i18n.t("Agent reply") });
    toast.add({ title: i18n.t("Exported as Markdown.") });
  }, []);
  const handleExportPdf = useCallback(
    (text: string) => {
      if (!text.trim()) return;
      const ok = exportReplyAsPdf(text, {
        agentName: agent?.name,
        dateLabel: new Date().toLocaleDateString(i18n.language || "pt-BR"),
      });
      if (ok) {
        toast.add({ title: i18n.t("Preparing PDF…") });
      } else {
        toast.add({ title: i18n.t("Could not export PDF."), type: "error" });
      }
    },
    [agent?.name],
  );
  const messageActions = useMemo<MessageActionable | null>(() => {
    if (!threadId || !onReact) return null;
    return {
      react: (messageId, emoji) => onReact(messageId, emoji),
      copy: (messageId, text) => copyMessage(messageId, text),
      markUnread: (messageId) => onMarkUnread?.(messageId),
      reply: (messageId, text) => onReplyTo?.({ messageId, text }),
      saveAsPage: handleSaveAsPage,
      exportMarkdown: handleExportMarkdown,
      exportPdf: handleExportPdf,
      subscribe: subscribeActionState,
      reactionsFor: (messageId) =>
        actionStateRef.current.reactions?.get(messageId) ?? EMPTY_REACTIONS,
      copied: (messageId) => actionStateRef.current.copiedId === messageId,
      // Which message the request was made for, not the whole menu (#474 review): "Marked unread"
      // is about the line it was said on.
      marked: (messageId) =>
        actionStateRef.current.markedMessageId === messageId,
      isPending: () => actionStateRef.current.pending,
      openMenu,
      canReply: Boolean(onReplyTo),
      canMarkUnread: Boolean(onMarkUnread),
    };
  }, [
    threadId,
    onReact,
    onMarkUnread,
    onReplyTo,
    copyMessage,
    handleSaveAsPage,
    handleExportMarkdown,
    handleExportPdf,
    subscribeActionState,
    openMenu,
  ]);
  /**
   * The transcript's column, shared by the restoring state and the scroller. 1120px (#365), wider than the
   * 768 it used to be; the width and the reason are in `reading-column.ts`. The side room is the
   * composer's, `--conversation-gutter` (see `styles.css`), so the bubbles and the bar line up.
   */
  const column =
    "mx-auto w-full max-w-[1120px] px-[var(--conversation-gutter)]";
  /*
   * NOT MEMOISED, AND THAT IS DELIBERATE. `useMemo` keyed on `messages` looks obviously right and
   * silently broke the transcript: the agent hands back the SAME array and mutates it, so the
   * dependency never changed, the cached items were kept forever and a reply never appeared. A Bot
   * that answered looked like a Bot that had not.
   *
   * It was never the expensive part either. Rebuilding this list is a flatMap over messages; the
   * cost was markdown parsing and chart SVGs, and those are skipped by the memoised children below,
   * which is where the 25x came from. This runs per render and is not worth guarding.
   */
  /* Which row each tool step was drawn in, so a row keeps its key; see `groupToolSteps`. */
  const rowIdsRef = useRef(new Map<string, string>());
  const citationCacheRef = useRef(
    new Map<string, ReadonlyMap<number, KnowledgeCitation>>(),
  );
  const sentFilesRef = useRef<{
    key: string;
    onOpenFile: typeof onOpenFile;
    files: readonly LinkedFile[];
  }>({
    key: "",
    onOpenFile: undefined,
    files: [],
  });
  /*
   * The folders this conversation's "Check your folders" steps named, for its other folder steps.
   * The same map while the names are the same: a new one on every render is a new context value,
   * and every finished tool row under it drew again while a reply streamed.
   */
  const foldersRef = useRef<{ key: string; names: FolderNames }>({
    key: "",
    names: new Map(),
  });
  /*
   * The people and channels this conversation's Slack steps named, so a reply that quotes Slack's
   * `<@U…>` shows "@Alex Clarke". Kept the same map while the names are the same, as the folders are,
   * so a finished message is not drawn again.
   */
  const slackRef = useRef<{ key: string; names: SlackNames }>({
    key: "",
    names: NO_SLACK_NAMES,
  });
  /*
   * STREAMING-TAIL FAST PATH: while an assistant text reply streams chunk by chunk, only the last
   * message's string content changes. Verifying prefix element refs, prefix content refs, and any
   * unresolved tool-call arguments stays mutation-safe even when `useAgent` mutates `messages` in
   * place, while skipping the full 7-stage projection over hundreds of historical messages.
   */
  const projectionCacheRef = useRef<{
    length: number;
    messageRefs: ReadonlyArray<Readonly<Message>>;
    prefixContents: unknown[];
    openToolCalls: Array<{
      call: { function: { arguments: string } };
      args: string;
    }>;
    lastMessageId: string | undefined;
    lastMessageContent: unknown;
    learningEvents: readonly LearningEvent[];
    messageTimes: Readonly<Record<string, string>>;
    isDrawn: (name: string) => boolean;
    blocks: boolean;
    readBackVersion: number;
    channelId: string | undefined;
    onOpenFile: typeof onOpenFile;
    items: TranscriptItem[];
    itemIds: string[];
    hasActivities: boolean;
    turns: Turn[];
    turnIds: string;
    lastItemIsFirstReplyOfLastTurn: boolean;
    newestUserMessageId: string | null;
    turnStart: number;
    lastBotWords: number;
  } | null>(null);

  const blocksEnabled = agent !== null;
  const [thinkingOpenByKey, setThinkingOpenByKey] = useState<
    Record<string, boolean>
  >({});
  const setThinkingOpen = useCallback((key: string, next: boolean) => {
    setThinkingOpenByKey((prev) =>
      prev[key] === next ? prev : { ...prev, [key]: next },
    );
  }, []);

  const cachedProjection = projectionCacheRef.current;
  const messageCount = messages.length;
  const lastMessage = messageCount > 0 ? messages[messageCount - 1] : undefined;
  let usedStreamingTailFastPath = false;
  const isStreamableTailRole =
    lastMessage !== undefined &&
    ((lastMessage.role === "assistant" &&
      (!Array.isArray(lastMessage.toolCalls) ||
        lastMessage.toolCalls.length === 0)) ||
      lastMessage.role === "reasoning");
  if (
    cachedProjection !== null &&
    cachedProjection.length === messageCount &&
    messageCount > 0 &&
    lastMessage !== undefined &&
    isStreamableTailRole &&
    typeof lastMessage.content === "string" &&
    lastMessage.content.trim().length > 0 &&
    lastMessage.id === cachedProjection.lastMessageId &&
    cachedProjection.learningEvents === learningEvents &&
    cachedProjection.messageTimes === messageTimes &&
    cachedProjection.isDrawn === isDrawn &&
    cachedProjection.blocks === blocksEnabled &&
    cachedProjection.readBackVersion === readBackVersion &&
    cachedProjection.channelId === channelId &&
    cachedProjection.onOpenFile === onOpenFile
  ) {
    const tailItem = cachedProjection.items.at(-1);
    const matchesAssistantTail =
      lastMessage.role === "assistant" &&
      tailItem?.kind === "text" &&
      tailItem.role === "assistant" &&
      tailItem.id === lastMessage.id;
    const matchesReasoningTail =
      lastMessage.role === "reasoning" &&
      ((tailItem?.kind === "reasoning" && tailItem.id === lastMessage.id) ||
        (tailItem?.kind === "work" &&
          tailItem.entries.at(-1)?.kind === "reasoning" &&
          tailItem.entries.at(-1)?.id === lastMessage.id));
    if (matchesAssistantTail || matchesReasoningTail) {
      let prefixUnchanged = true;
      for (let i = 0; i < messageCount - 1; i += 1) {
        const msg = messages[i];
        if (
          msg !== cachedProjection.messageRefs[i] ||
          msg?.content !== cachedProjection.prefixContents[i]
        ) {
          prefixUnchanged = false;
          break;
        }
      }
      if (prefixUnchanged) {
        for (const entry of cachedProjection.openToolCalls) {
          if (entry.call.function.arguments !== entry.args) {
            prefixUnchanged = false;
            break;
          }
        }
      }
      if (prefixUnchanged && tailItem) {
        usedStreamingTailFastPath = true;
        if (lastMessage.content !== cachedProjection.lastMessageContent) {
          const nextItems = cachedProjection.items.slice();
          let nextTurns = cachedProjection.turns;
          if (matchesAssistantTail && tailItem.kind === "text") {
            nextItems[nextItems.length - 1] = {
              ...tailItem,
              text: lastMessage.content,
            };
            if (
              cachedProjection.lastItemIsFirstReplyOfLastTurn &&
              cachedProjection.turns.length > 0
            ) {
              const lastTurn = cachedProjection.turns.at(-1);
              const nextReply = plainWords(lastMessage.content);
              if (lastTurn && nextReply !== lastTurn.reply) {
                nextTurns = cachedProjection.turns.slice();
                nextTurns[nextTurns.length - 1] = {
                  ...lastTurn,
                  reply: nextReply,
                };
              }
            }
          } else if (tailItem.kind === "reasoning") {
            nextItems[nextItems.length - 1] = {
              ...tailItem,
              text: lastMessage.content,
            };
          } else if (tailItem.kind === "work") {
            const lastEntry = tailItem.entries.at(-1);
            if (lastEntry?.kind === "reasoning") {
              const nextEntries = tailItem.entries.slice();
              nextEntries[nextEntries.length - 1] = {
                ...lastEntry,
                text: lastMessage.content,
              };
              nextItems[nextItems.length - 1] = {
                ...tailItem,
                entries: nextEntries,
              };
            }
          }
          cachedProjection.items = nextItems;
          cachedProjection.turns = nextTurns;
          cachedProjection.lastMessageContent = lastMessage.content;
        }
      }
    }
  }

  let items: TranscriptItem[];
  let itemIds: string[];
  let hasActivities: boolean;
  let turns: Turn[];
  let turnIds: string;
  let newestUserMessageId: string | null;
  let turnStart: number;
  let lastBotWords: number;

  if (usedStreamingTailFastPath && cachedProjection !== null) {
    items = cachedProjection.items;
    itemIds = cachedProjection.itemIds;
    hasActivities = cachedProjection.hasActivities;
    turns = cachedProjection.turns;
    turnIds = cachedProjection.turnIds;
    newestUserMessageId = cachedProjection.newestUserMessageId;
    turnStart = cachedProjection.turnStart;
    lastBotWords = cachedProjection.lastBotWords;
  } else {
    /*
     * THE CARRIED LINE GOES AT BOTH LAYERS (#489 P2). On the messages, so the visibility filter never
     * sees two rows of the same words; and again on the drawn list, where a real row the filter hid
     * would otherwise leave the carried one as the only copy — the person's line missing. Each layer
     * drops a carried row only when its real copy is in the same list.
     */
    /*
     * A tool call's clock is its assistant message's clock (#649). The call itself carries no time,
     * and the work block's step timeline needs one to time a running command and the thought beside
     * it; the server already sends the message's time with the history (#490).
     */
    const toolTimes = new Map<string, string>();
    const toolResultTimes = new Map<string, string>();
    const resolvedToolCallIds = new Set<string>();
    for (const message of messages) {
      if (message.role === "assistant" && Array.isArray(message.toolCalls)) {
        const at = messageTimes[message.id];
        if (at === undefined) continue;
        for (const call of message.toolCalls) {
          if (call && typeof call.id === "string") toolTimes.set(call.id, at);
        }
        continue;
      }
      if (message.role === "tool" && typeof message.toolCallId === "string") {
        resolvedToolCallIds.add(message.toolCallId);
        const at = messageTimes[message.id];
        if (at !== undefined) toolResultTimes.set(message.toolCallId, at);
      }
    }
    const visible = withDaySeparators(
      withMessageTimes(
        dropCarriedItems(
          interleaveLearningEvents(
            dropRepeatedAppCards(
              toVisibleChatItems(dropCarriedDuplicates(messages)),
            ),
            learningEvents,
          ),
        ),
        messageTimes,
        toolTimes,
        toolResultTimes,
      ),
    );
    // A group chat has no single speaker, and items carry no author: keep its plain tool lines.
    items = groupToolSteps(visible, isDrawn, rowIdsRef.current, {
      blocks: blocksEnabled,
    });
    /*
     * THE FILES OF THIS CONVERSATION, for the chips in the Bot's words and the attachment cards.
     * Ported from CopilotKit/OpenBot, #2873 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
     * A person's upload and a Bot's delivered file are two attachment rows, so both open through the
     * same `onOpenFile` panel: the `fileId` is the stored attachment id in each case.
     */
    const nextSentFiles: LinkedFile[] = [];
    for (const item of items) {
      if (item.kind === "delivered" && channelId) {
        for (const file of item.files) {
          nextSentFiles.push({
            name: file.name,
            url: deliveredFileUrl(channelId, file.fileId),
            kind: file.kind,
            ...(onOpenFile ? { open: () => onOpenFile(file) } : {}),
          });
        }
        continue;
      }
      if (item.kind === "attachments") {
        for (const attachment of item.attachments) {
          if (!attachment.url.startsWith(ATTACHMENT_URL_PREFIX)) continue;
          const name = attachment.filename ?? i18n.t("Untitled file");
          const kind = fileKindOfAttachment(name, attachment.mimeType);
          nextSentFiles.push({
            name,
            url: attachment.url,
            kind,
            ...(onOpenFile
              ? {
                  open: () =>
                    onOpenFile({
                      type: "file",
                      fileId: attachment.attachmentId,
                      name,
                      size: 0,
                      mimeType: attachment.mimeType ?? "",
                      kind,
                    }),
                }
              : {}),
          });
        }
      }
    }
    const sentFilesKey = JSON.stringify(
      nextSentFiles.map((file) => [file.name, file.url, file.kind ?? ""]),
    );
    if (
      sentFilesKey !== sentFilesRef.current.key ||
      onOpenFile !== sentFilesRef.current.onOpenFile
    ) {
      sentFilesRef.current = {
        key: sentFilesKey,
        onOpenFile,
        files: nextSentFiles,
      };
    }
    const toolItems: Extract<VisibleChatItem, { kind: "tool" }>[] = [];
    for (const item of visible) {
      if (item.kind === "tool") toolItems.push(item);
    }
    const named = folderNamesIn(toolItems);
    const namedKey = JSON.stringify([...named]);
    if (namedKey !== foldersRef.current.key)
      foldersRef.current = { key: namedKey, names: named };
    const slackNamed = slackNamesIn(toolItems);
    const slackKey = JSON.stringify([...slackNamed]);
    if (slackKey !== slackRef.current.key)
      slackRef.current = { key: slackKey, names: slackNamed };

    newestUserMessageId =
      items.findLast(
        (item) =>
          (item.kind === "text" && isPersonSentMessage(item.role, item.text)) ||
          /*
           * An attachment is always the person's own, so a turn that is only a file still counts as
           * them sending something. This id decides nothing but whether the viewport scrolls smoothly
           * for a beat; where it lands is `anchoredTurns` below.
           */
          item.kind === "attachments",
      )?.id ?? null;
    turnStart =
      items.findLastIndex(
        (item) =>
          (item.kind === "text" && item.role === "user") ||
          item.kind === "attachments",
      ) + 1;
    lastBotWords = items.findLastIndex(
      (item) => item.kind === "text" && item.role === "assistant",
    );
    itemIds = items.map((item) => item.id);
    hasActivities = items.some(
      (item) =>
        item.kind === "activity" &&
        item.message.activityType !== VOICE_CHAT_ACTIVITY,
    );
    turns = turnsOf(items);
    turnIds = turns.map((turn) => turn.id).join("\n");

    let lastItemIsFirstReplyOfLastTurn = false;
    const lastTurn = turns.at(-1);
    const tailItem = items.at(-1);
    if (
      lastTurn &&
      tailItem?.kind === "text" &&
      tailItem.role === "assistant"
    ) {
      lastItemIsFirstReplyOfLastTurn = true;
      for (let i = lastTurn.index + 1; i < items.length - 1; i += 1) {
        const entry = items[i];
        if (entry?.kind === "text" && entry.role === "assistant") {
          lastItemIsFirstReplyOfLastTurn = false;
          break;
        }
      }
    }
    const prefixLen = Math.max(0, messageCount - 1);
    const prefixContents = new Array<unknown>(prefixLen);
    const openToolCalls: Array<{
      call: { function: { arguments: string } };
      args: string;
    }> = [];
    for (let i = 0; i < prefixLen; i += 1) {
      const msg = messages[i];
      prefixContents[i] = msg?.content;
      if (msg?.role === "assistant" && Array.isArray(msg.toolCalls)) {
        for (const call of msg.toolCalls) {
          if (
            call &&
            typeof call.id === "string" &&
            !resolvedToolCallIds.has(call.id) &&
            typeof call.function?.arguments === "string"
          ) {
            openToolCalls.push({ call, args: call.function.arguments });
          }
        }
      }
    }
    projectionCacheRef.current = {
      length: messageCount,
      messageRefs: messages.slice(),
      prefixContents,
      openToolCalls,
      lastMessageId: lastMessage?.id,
      lastMessageContent: lastMessage?.content,
      learningEvents,
      messageTimes,
      isDrawn,
      blocks: blocksEnabled,
      readBackVersion,
      channelId,
      onOpenFile,
      items,
      itemIds,
      hasActivities,
      turns,
      turnIds,
      lastItemIsFirstReplyOfLastTurn,
      newestUserMessageId,
      turnStart,
      lastBotWords,
    };
  }

  const sentFiles = sentFilesRef.current.files;
  const lastItem = items.at(-1);
  /** The live work block draws the turn's own header; the bottom line keeps only the hops (#649). */
  const liveWorkBlock = busy && lastItem?.kind === "work";
  const folders = foldersRef.current.names;
  const slackNames = slackRef.current.names;

  const viewportRef = useRef<HTMLDivElement | null>(null);
  /* Whether the view follows a streaming reply; see `follow-intent`. */
  const follow = useFollowIntent(viewportRef, restoring);
  const { dispatch: dispatchFollow } = follow;
  const followOnSend = useCallback(
    () => dispatchFollow({ type: "send" }),
    [dispatchFollow],
  );
  useSmoothSendScroll(
    viewportRef,
    newestUserMessageId,
    restoring,
    followOnSend,
  );

  /* Which tool calls are still the latest thing, for an app card: see `latestFrom`. */
  const latestIndex = latestFrom(items, { busy, queued: queued.length });

  /*
   * ONLY A TURN SENT WHILE THE CONVERSATION IS OPEN IS AN ANCHOR (CEO, 05/12: "o chat do nada sobe
   * na conversa"). The scroller lifts a new turn by the anchor on it, and it also lifts, on any
   * change that leaves the number of rows the same, the first anchor it has not lifted yet. Every
   * question in the history was one: a day separator moving down a page, or a row redrawn under a
   * new id, sent the reader from wherever they were reading to the oldest question drawn, with
   * nothing touched — measured in the Mac's engine, 2,600 px. The rows on screen when the
   * conversation opened, and every row drawn above them later, are history and anchor nothing.
   */
  const historyRowsRef = useRef<ReadonlySet<string> | null>(null);
  if (restoring) historyRowsRef.current = null;
  else
    historyRowsRef.current ??= new Set(
      items.filter((item) => item.kind !== "day").map((item) => item.id),
    );
  /*
   * Capture the conversation's read watermark once on open (#813), before opening the channel
   * marks it read. Only items present in the opening history qualify as unread on open so live
   * replies arriving while the conversation is open keep following the bottom.
   */
  const initialLastReadAtRef = useRef<string | null>(lastReadAt ?? null);
  const unreadChannelKey = channelId ?? threadId ?? "";
  const unreadOwnerRef = useRef(unreadChannelKey);
  if (unreadOwnerRef.current !== unreadChannelKey) {
    unreadOwnerRef.current = unreadChannelKey;
    initialLastReadAtRef.current = lastReadAt ?? null;
  }
  const firstUnreadId = restoring
    ? null
    : findFirstUnreadId(
        items,
        initialLastReadAtRef.current,
        messageTimes,
        historyRowsRef.current,
      );
  /* One rule for both kinds of row — see `anchorRowIds`, which is where it is written down. */
  const anchorCacheRef = useRef<{
    history: ReadonlySet<string> | null;
    anchors: Set<string>;
  } | null>(null);
  const anchorRows =
    usedStreamingTailFastPath &&
    anchorCacheRef.current !== null &&
    anchorCacheRef.current.history === historyRowsRef.current
      ? anchorCacheRef.current.anchors
      : (() => {
          const next = anchorRowIds(items, historyRowsRef.current ?? new Set());
          anchorCacheRef.current = {
            history: historyRowsRef.current,
            anchors: next,
          };
          return next;
        })();

  /*
   * Decided once, from the rows present when the scroller mounts, and forgotten while restoring so
   * a conversation opened again staggers again. Rows that arrive later are not in it: they have
   * their own entrance (`Arriving`).
   */
  const openingRef = useRef<Map<string, string> | null>(null);
  /** Once this mount has drawn from the cache, it keeps drawing at rest (#610 r3). */
  const noStagger = useRef(fromCache);
  if (fromCache) noStagger.current = true;
  if (openingRef.current === null || restoring || fromCache) {
    openingRef.current = openingStaggerFor(
      items.map((item) => item.id),
      { restoring, fromCache: fromCache || noStagger.current },
    );
  }
  const opening = openingRef.current;
  /*
   * A thought, the tool it ran and the sources it read belong to the answer they lead into, so they
   * sit close to it, as the CEO's reference draws them (#375). The column puts 12px between rows;
   * a row of this kind that is followed by another of its kind, or by the answer, pulls the next one
   * up to about 8px so the chain reads as one block above the answer (#630).
   */
  const leadsIntoAnswer = (index: number) => {
    const here = items[index];
    const next = items[index + 1];
    if (!here || !next) return false;
    const lead = (kind: string) =>
      kind === "reasoning" ||
      kind === "tools" ||
      kind === "tool" ||
      kind === "work" ||
      kind === "sources";
    return (
      lead(here.kind) &&
      (lead(next.kind) || (next.kind === "text" && next.role === "assistant"))
    );
  };
  const openingProps = (id: string, index?: number) => {
    const delay = opening?.get(id);
    /*
     * THE LEAD-IN TUCKS ON A DESKTOP, NEVER ON A PHONE (#567). On a 390 px window the 16 px pull
     * was larger than the 12 px phone gap, so the reasoning header sat over the answer's first
     * line. The phone keeps a normal 12 px gap; from `md` up the same 8 px tuck the reference draws
     * remains.
     */
    const tight =
      index !== undefined && leadsIntoAnswer(index)
        ? "max-md:mb-3 md:-mb-1"
        : undefined;
    return delay === undefined
      ? tight
        ? { className: tight }
        : {}
      : {
          className: tight ? `history-arrive ${tight}` : "history-arrive",
          style: { "--arrive-delay": delay } as CSSProperties,
        };
  };

  /*
   * Which rows are drawn; see `useTranscriptPages`. At the live bottom the pages read back through
   * are released after a pause (#778): a selection pauses following, a restore is passed, and a
   * page on its way or "Mostrar anteriores" pending keeps the rows until it lands.
   */
  const pages = useTranscriptPages(itemIds, restoring, {
    // A selection pauses following (`follow-intent`), so it keeps the view off the bottom too.
    atBottom: follow.following,
    busy: () => restoring || loadingEarlier,
  });
  const { drawEarlier, drawTo, from: pagesFrom } = pages;
  const drawnCount = Math.max(0, items.length - pagesFrom);
  const splitOffset = Math.max(0, pages.split - pagesFrom);
  const focusIndex = focusMessageId
    ? items.findIndex((item) => item.id === focusMessageId)
    : -1;
  const focusOffset = focusIndex >= pagesFrom ? focusIndex - pagesFrom : null;
  const getVirtualItemKey = useCallback(
    (offset: number) => items[pagesFrom + offset]?.id ?? `v-${offset}`,
    [items, pagesFrom],
  );
  const virtual = useTranscriptVirtualizer({
    count: restoring ? 0 : drawnCount,
    viewportRef,
    focusOffset,
    getItemKey: getVirtualItemKey,
    threshold: VIRTUALIZE_THRESHOLD,
    tailPinnedCount: TAIL_PINNED_COUNT,
  });
  const { scrollToOffset } = virtual;
  const showEarlierSkeleton = useEarlierLoadingSkeleton(
    loadingEarlier,
    EARLIER_SKELETON_DELAY_MS,
  );
  const { captureScrollMetrics } = usePreserveScrollOnPrepend(
    viewportRef,
    items[pagesFrom]?.id,
    itemIds,
    restoring,
  );
  const drawEarlierNearTop = useCallback(
    (from: number) => {
      const element = viewportRef.current;
      if (element === null) return;
      if (
        shouldDrawEarlier({
          from,
          scrollTop: element.scrollTop,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
        })
      ) {
        drawEarlier();
      }
      if (
        shouldPrefetchEarlierServerPage({
          hasEarlier,
          loadingEarlier,
          earlierError,
          from,
          scrollTop: element.scrollTop,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
        })
      ) {
        onLoadEarlier?.();
      }
    },
    [drawEarlier, earlierError, hasEarlier, loadingEarlier, onLoadEarlier],
  );
  /*
   * After every page: a page that does not reach LOAD_MARGIN_PX above the fold (short rows, a tall
   * screen) draws the one before it. ON THE NEXT FRAME, NOT IN THIS COMMIT. The scroller puts the
   * reader back after a prepend from a MutationObserver callback, which runs after layout effects;
   * checked here, a reader at the very top (where the browser has nothing to anchor against) still
   * read `scrollTop` 0, drew another page, read 0 again, and drew the whole history in one burst,
   * which past about fifty pages is more nested updates than React allows. A frame later the
   * position is the restored one, and a page is only drawn if the reader really is still near the
   * top. Each extra page lands above the fold and is held in place, so the wait is never seen.
   */
  useLayoutEffect(() => {
    if (restoring) return;
    const frame = window.requestAnimationFrame(() =>
      drawEarlierNearTop(pagesFrom),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [pagesFrom, restoring, drawEarlierNearTop]);
  /*
   * A search result opens the conversation at the message, not at the newest turn. The row may be
   * in a page this transcript has not drawn; draw one older page at a time until it is there, then
   * scroll it into the middle and mark it for a moment. The marker is a class rather than a
   * transcript item because the message itself is unchanged; a refresh or another search can mark
   * another row.
   */
  useEffect(() => {
    if (!focusMessageId || restoring) return;
    const known = focusIndex !== -1;
    if (known && focusIndex < pagesFrom) {
      drawTo(focusIndex);
      return;
    }
    if (!known && pagesFrom > 0) {
      drawEarlier();
      return;
    }
    /*
     * A search result older than the opening page is asked for by cursor (#610), one page at a
     * time, until it is among the items. Each landing page re-runs this effect.
     */
    if (!known && hasEarlier && !loadingEarlier && !earlierError) {
      onLoadEarlier?.();
      return;
    }
    if (focusOffset !== null) {
      scrollToOffset(focusOffset, { align: "center" });
    }
    const element = viewportRef.current?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(focusMessageId)}"]`,
    );
    if (!element) {
      if (pagesFrom > 0) drawEarlier();
      return;
    }
    element.scrollIntoView?.({ block: "center" });
    const target =
      element.querySelector<HTMLElement>('[data-slot="bubble-content"]') ??
      element;
    const classes = [
      "ring-2",
      "ring-amber-400/70",
      "ring-offset-2",
      "ring-offset-background",
    ];
    target.classList.add(...classes);
    const timer = window.setTimeout(() => {
      target.classList.remove(...classes);
    }, 2600);
    return () => {
      window.clearTimeout(timer);
      target.classList.remove(...classes);
    };
  }, [
    focusMessageId,
    focusIndex,
    focusOffset,
    scrollToOffset,
    pagesFrom,
    drawEarlier,
    drawTo,
    restoring,
    hasEarlier,
    loadingEarlier,
    earlierError,
    onLoadEarlier,
  ]);

  /*
   * Open at the start of the first unread item when unread messages exist (#813). Runs once per
   * open; a search-result focus takes precedence, and conversations without unread stay at bottom.
   */
  const didUnreadOpenRef = useRef(false);
  useEffect(() => {
    if (restoring) {
      didUnreadOpenRef.current = false;
      return;
    }
    if (didUnreadOpenRef.current || focusMessageId) return;
    if (!firstUnreadId) {
      didUnreadOpenRef.current = true;
      return;
    }
    const unreadIndex = items.findIndex((item) => item.id === firstUnreadId);
    if (unreadIndex === -1) return;
    if (unreadIndex < pagesFrom) {
      drawTo(unreadIndex);
      return;
    }
    const viewport = viewportRef.current;
    const element = viewport?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(firstUnreadId)}"]`,
    );
    if (!viewport || !element) return;
    didUnreadOpenRef.current = true;
    element.scrollIntoView?.({ block: "start" });
    const delta =
      element.getBoundingClientRect().top -
      viewport.getBoundingClientRect().top -
      TURN_INSET_PX;
    if (delta !== 0) {
      viewport.scrollTop += delta;
    }
    if (
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight >
      RESUME_PX
    ) {
      dispatchFollow({ type: "jump" });
    }
  }, [
    restoring,
    focusMessageId,
    firstUnreadId,
    items,
    pagesFrom,
    drawTo,
    dispatchFollow,
  ]);

  /* Activities that may be waiting on their renderers; see `LateRenderersWatch`. */
  const [renderersVersion, setRenderersVersion] = useState(0);

  /* The rail's marks, and which turn is being read; see `TranscriptRail`. */
  const [activeTurn, setActiveTurn] = useState<string | null>(null);
  /*
   * Read at most once a frame, with one query: while a reply streams the scroller scrolls on every
   * resize, and a lookup and a layout read per turn per scroll event was real work on a long
   * conversation.
   */
  const activeFrameRef = useRef<number | null>(null);
  const readActiveTurnNow = useCallback(() => {
    activeFrameRef.current = null;
    const element = viewportRef.current;
    if (element === null || turnIds === "") return;
    /*
     * AT THE END, NO ROW IS MEASURED AT ALL (#671). The turn being read is then the last one,
     * whatever its rows say — and the end is exactly where a reply streaming into the view keeps
     * the person. Reading every row's rect to be told that was a forced layout per row, per frame,
     * in the middle of the stream; `currentTurn` answers the same without measuring one.
     */
    if (
      element.scrollHeight - element.scrollTop - element.clientHeight <=
      AT_END_PX
    ) {
      setActiveTurn(turnIds.slice(turnIds.lastIndexOf("\n") + 1));
      return;
    }
    const wanted = new Set(turnIds.split("\n"));
    const view = element.getBoundingClientRect();
    const rows: { id: string; top: number }[] = [];
    for (const row of element.querySelectorAll<HTMLElement>(
      "[data-message-id]",
    )) {
      const id = row.dataset.messageId;
      /*
       * THE ID IS CHECKED BEFORE THE RECT (#671). A turn's mark is its first row, so every other
       * row in a long history was measured and thrown away — most of the reads this scan did. The
       * read is what makes a scrolled frame wait, so it happens only for the rows that are used.
       */
      if (id === undefined || !wanted.has(id)) continue;
      rows.push({ id, top: row.getBoundingClientRect().top - view.top });
    }
    setActiveTurn(currentTurn(rows, element.clientHeight / 3, false));
  }, [turnIds]);
  const readActiveTurn = useCallback(() => {
    if (activeFrameRef.current !== null) return;
    activeFrameRef.current = window.requestAnimationFrame(readActiveTurnNow);
  }, [readActiveTurnNow]);
  useEffect(
    () => () => {
      if (activeFrameRef.current !== null) {
        window.cancelAnimationFrame(activeFrameRef.current);
      }
    },
    [],
  );
  useLayoutEffect(() => {
    if (!restoring) readActiveTurnNow();
  }, [restoring, readActiveTurnNow]);

  /*
   * A jump from the rail. A turn already drawn is gone to now; one in a page not drawn yet draws
   * every page down to it first, and is gone to a frame after that commit, once the scroller has put
   * the reader back where they were (the same wait as the fill check above). Instant, never smooth:
   * a smooth scroll up passes the top margin and draws pages above while it is moving, and the
   * scroller's hold on the reader's place would fight it.
   */
  const jumpRef = useRef<string | null>(null);
  const goToTurn = useCallback((id: string) => {
    const element = viewportRef.current;
    const row = element?.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
    if (!element || !row) return;
    // Less the transcript's own top padding (`py-6`), so the turn sits where a first row would.
    element.scrollTop +=
      row.getBoundingClientRect().top -
      element.getBoundingClientRect().top -
      TURN_INSET_PX;
  }, []);
  /*
   * Following stops as the view moves, not before the pages are drawn: the scroller holds the
   * reader's place across a prepend by moving `scrollTop` down by what was added, and at the end of
   * the conversation that reads exactly like the person scrolling back to the end, which picks
   * following up again (`nextFollow`).
   */
  const goToTurnStill = useCallback(
    (id: string) => {
      goToTurn(id);
      /*
       * Not when the move left the view at the end: a short last turn is clamped there, nothing
       * scrolls, and nothing would ever pick following up again.
       */
      const element = viewportRef.current;
      if (
        element !== null &&
        element.scrollHeight - element.scrollTop - element.clientHeight >
          RESUME_PX
      ) {
        dispatchFollow({ type: "jump" });
      }
    },
    [dispatchFollow, goToTurn],
  );
  const jump = useCallback(
    (turn: Turn) => {
      setActiveTurn(turn.id);
      if (turn.index < pagesFrom) {
        jumpRef.current = turn.id;
        drawTo(turn.index);
      } else {
        goToTurnStill(turn.id);
      }
    },
    [drawTo, goToTurnStill, pagesFrom],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after the commit that drew the pages a jump asked for, which is a change of `pagesFrom`.
  useLayoutEffect(() => {
    const id = jumpRef.current;
    if (id === null) return;
    const frame = window.requestAnimationFrame(() => {
      jumpRef.current = null;
      goToTurnStill(id);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pagesFrom, goToTurnStill]);

  /*
   * NOTHING BUT THE PLACEHOLDER UNTIL HISTORY IS COMPLETE, AND THE SCROLLER MOUNTED FRESH AFTER IT.
   *
   * History arrives in pieces: the gateway snapshot, then the stored thread merged into it, then
   * the voice archive. Drawing each piece as it came showed a conversation that loaded and then
   * moved. And the scroller decides where to land ONCE, in a layout effect, the first time it sees
   * any child (`defaultScrollPosition`, applied by `ie()` in `@shadcn/react`'s message-scroller).
   * Mounted early, it spent that on the always-present `contents` block below, and the restored
   * rows then took the "rows appended" path, which pins a lone person's message to the top instead
   * of going to the end. Mounted here, with every row in the same commit, its one landing is the
   * bottom of the whole conversation, before the browser paints anything.
   */
  if (restoring) {
    return (
      <div className="flex size-full min-h-0 flex-col overflow-hidden">
        <div
          className={cn("flex flex-col gap-6 py-6", column)}
          data-transcript-column
        >
          <RestoringTranscript />
        </div>
      </div>
    );
  }

  /*
   * THE RHYTHM BETWEEN ROWS (#487). Two pixels inside a run of the same speaker, twelve when the
   * speaker changes; the scroller's own `gap-6` is set to zero above. The answer still tucks under
   * the reasoning that led to it through its own `-mb-4`, and a tool row keeps the group's twelve.
   */
  const rowSpacing = (item: TranscriptItem, index: number) => {
    if (item.kind === "day") return "max-md:mt-3";
    if (item.kind !== "text") return index === 0 ? undefined : "max-md:mt-3";
    /*
     * A PERSON'S MESSAGE OPENS A NEW BLOCK (#630). The rows are 12 px apart; another 12 px before
     * every message a person wrote keeps the turn boundary readable after the gap shrank, on every
     * width. The phone already had its 12 px here.
     */
    if (item.role === "user") return "mt-3";
    for (let previous = index - 1; previous >= 0; previous -= 1) {
      const earlier = items[previous];
      if (earlier?.kind !== "text") continue;
      return earlier.role === item.role ? "max-md:mt-0.5" : "max-md:mt-3";
    }
    return undefined;
  };
  /*
   * One row, wherever it is drawn. `index` is the row's place in `items`, not in the slice being
   * drawn, so "the last row" and "latest" mean the same with or without older pages above.
   */
  const renderRow = (
    item: TranscriptItem,
    index: number,
    virtualProps?: {
      ref: (node: HTMLElement | null) => void;
      "data-index": number;
    },
  ) =>
    item.kind === "day" ? (
      <div className="flex justify-center" key={item.id} {...virtualProps}>
        <DaySeparator at={item.at} />
      </div>
    ) : item.kind === "work" ? (
      <MessageScrollerItem
        className={rowSpacing(item, index)}
        key={item.id}
        messageId={item.id}
        {...openingProps(item.id, index)}
        {...virtualProps}
      >
        <WorkBlock
          active={busy && index === items.length - 1}
          agentId={work?.agent?.id ?? agent?.id}
          endedAt={blockEndedAt(items, index)}
          group={item}
          liveStartedAt={work?.startedAt ?? null}
          liveStep={work?.step ?? null}
          onOpenChange={(next) =>
            setThinkingOpen(item.entries[0]?.id ?? item.id, next)
          }
          onOpenHostFile={onOpenHostFile}
          open={thinkingOpenByKey[item.entries[0]?.id ?? item.id]}
          threadId={threadId}
        />
      </MessageScrollerItem>
    ) : item.kind === "tools" || item.kind === "tool" ? (
      <MessageScrollerItem
        className={rowSpacing(item, index)}
        key={item.id}
        messageId={item.id}
        {...openingProps(item.id, index)}
        {...virtualProps}
      >
        <ToolRow
          active={busy && index === items.length - 1}
          id={item.id}
          inFlight={busy && index >= turnStart}
          latest={index >= latestIndex}
          spokeAfter={lastBotWords > index}
          steps={item.kind === "tools" ? item.steps : [item]}
          threadId={threadId}
        />
      </MessageScrollerItem>
    ) : item.kind === "reasoning" ? (
      <MessageScrollerItem
        className={rowSpacing(item, index)}
        key={item.id}
        messageId={item.id}
        {...openingProps(item.id, index)}
        {...virtualProps}
      >
        <ThinkingRow
          channelId={channelId}
          endedAt={blockEndedAt(items, index)}
          hidden={
            work?.agent != null &&
            work.step?.kind !== "writing" &&
            busy &&
            index === items.length - 1
          }
          interrupted={index === items.length - 1 && !busy}
          live={busy && index === items.length - 1}
          onOpenChange={(next) => setThinkingOpen(item.id, next)}
          open={thinkingOpenByKey[item.id]}
          startedAt={item.at ?? messageTimes[item.id]}
          text={item.text}
        />
      </MessageScrollerItem>
    ) : item.kind === "sources" ? (
      <MessageScrollerItem
        className={rowSpacing(item, index)}
        key={item.id}
        messageId={item.id}
        {...openingProps(item.id, index)}
        {...virtualProps}
      >
        <SourcesRow sources={item.sources} />
      </MessageScrollerItem>
    ) : item.kind === "activity" ? (
      <MessageScrollerItem
        className={rowSpacing(item, index)}
        key={item.id}
        messageId={item.id}
        {...openingProps(item.id)}
        {...virtualProps}
      >
        <TranscriptActivity message={item.message} projectId={projectId} />
      </MessageScrollerItem>
    ) : item.kind === "text" ? (
      (() => {
        const opening = openingProps(item.id);
        const isStreamingRow =
          busy && item.role === "assistant" && index === items.length - 1;
        const isFocusedRow = focusMessageId === item.id;
        return (
          <MessageScrollerItem
            className={cn(
              rowSpacing(item, index),
              opening.className,
              !virtual.enabled &&
                !isStreamingRow &&
                !isFocusedRow &&
                "[content-visibility:auto] [contain-intrinsic-size:auto_96px]",
            )}
            key={item.id}
            messageId={item.id}
            scrollAnchor={anchorRows.has(item.id) && index >= pages.split}
            style={opening.style}
            {...virtualProps}
          >
            <TranscriptMessage
              at={item.at}
              citations={
                item.role === "assistant"
                  ? citationsForText(items, index, citationCacheRef.current)
                  : undefined
              }
              interim={item.interim}
              threadId={threadId}
              messageId={item.id}
              settled={!busy || index < turnStart}
              commandLabels={commandLabels}
              role={item.role}
              slackNames={slackNames}
              streaming={isStreamingRow}
              text={item.text}
            />
          </MessageScrollerItem>
        );
      })()
    ) : item.kind === "attachments" ? (
      <MessageScrollerItem
        className={rowSpacing(item, index)}
        key={item.id}
        messageId={item.id}
        scrollAnchor={anchorRows.has(item.id) && index >= pages.split}
        {...openingProps(item.id)}
        {...virtualProps}
      >
        <TranscriptAttachments
          attachments={item.attachments}
          messageId={item.id.replace(/:attachments$/, "")}
        />
      </MessageScrollerItem>
    ) : item.kind === "delegated_routine_created" ? (
      <MessageScrollerItem
        className={rowSpacing(item, index)}
        key={item.id}
        messageId={item.id}
        {...openingProps(item.id)}
        {...virtualProps}
      >
        {item.routines.map((routine) => (
          <DelegatedRoutineRow key={routine.routineId} routine={routine} />
        ))}
      </MessageScrollerItem>
    ) : item.kind === "skill_revised" ? (
      <MessageScrollerItem
        className={rowSpacing(item, index)}
        key={item.id}
        messageId={item.id}
        {...openingProps(item.id)}
        {...virtualProps}
      >
        <div className="flex flex-col items-start gap-1">
          {item.revisions.map((revision) => (
            <SkillRevisionRow
              key={`${revision.slug}:${revision.version}`}
              revision={revision}
            />
          ))}
        </div>
      </MessageScrollerItem>
    ) : item.kind === "learning" ? (
      <MessageScrollerItem
        className={rowSpacing(item, index)}
        key={item.id}
        messageId={item.id}
        {...openingProps(item.id)}
        {...virtualProps}
      >
        <LearningEvents events={item.events} />
      </MessageScrollerItem>
    ) : item.kind === "delivered" ? (
      /*
       * A DELIVERED FILE WITHOUT A CHANNEL IS NOT DRAWABLE: its download and preview URLs are scoped
       * by the channel, and a card whose buttons pointed nowhere would be worse than no card. The
       * screens that have no channel (the compose screen before it exists, the harnesses) can never
       * receive a `file` part; skipping it here is the same caution the projection takes elsewhere.
       */
      channelId === undefined ? null : (
        <MessageScrollerItem
          className={rowSpacing(item, index)}
          key={item.id}
          messageId={item.id}
          {...openingProps(item.id)}
          {...virtualProps}
        >
          <DeliveredFilesRow
            channelId={channelId}
            files={item.files}
            onOpen={onOpenFile}
          />
        </MessageScrollerItem>
      )
    ) : (
      // Every member of the union is handled above. `assertNever` types `item` as
      // `never` here, so a future addition to `VisibleChatItem` fails to typecheck at
      // this call instead of silently falling into this branch and rendering nothing.
      assertNever(item)
    );

  return (
    <ArrivalsLive>
      {hasActivities ? (
        <TranscriptRenderersWatch onVersion={setRenderersVersion} />
      ) : null}
      <MessageActionsContext.Provider value={messageActions}>
        <FolderNamesContext.Provider value={folders}>
          <LateRenderersContext.Provider value={renderersVersion}>
            <MessageScrollerProvider
              autoScroll={follow.following}
              scrollPreviousItemPeek={isMobile ? 12 : 48}
            >
              <MessageScroller className="@container relative">
                {earlierError ? (
                  <div className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center px-4">
                    <div className="pointer-events-auto rounded-full border border-border bg-background/95 px-3 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur">
                      <button
                        className="underline underline-offset-2 hover:text-foreground"
                        onClick={onLoadEarlier}
                        type="button"
                      >
                        {i18n.t("Couldn't load earlier messages. Try again.")}
                      </button>
                    </div>
                  </div>
                ) : showEarlierSkeleton ? (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center px-4"
                    data-slot="earlier-messages-skeleton"
                  >
                    <div className="h-3 w-28 animate-pulse rounded-full bg-muted/70" />
                  </div>
                ) : null}
                {/* What's new couldn't be read: over the bottom of the view, taking no room. */}
                {newer ? <NewerMessagesRow newer={newer} /> : null}
                <TranscriptViewport
                  {...follow.viewportHandlers}
                  data-first-unread-id={firstUnreadId ?? undefined}
                  data-following={follow.following}
                  onScroll={(event) => {
                    captureScrollMetrics();
                    follow.viewportHandlers.onScroll?.(event);
                    drawEarlierNearTop(pagesFrom);
                    readActiveTurn();
                  }}
                  ref={viewportRef}
                >
                  <MessageScrollerContent
                    aria-busy={busy}
                    className={cn("pt-6 pb-6", column)}
                    data-transcript-column
                    style={{ gap: "var(--transcript-row-gap, 0.75rem)" }}
                    spacerClassName="order-2"
                  >
                    {/*
                     * THE INTRO IS THE FIRST CHILD, AND ONLY ONCE THE EARLIEST PAGE IS DRAWN. The scroller
                     * reads "the first child moved" as rows prepended and holds the reader's place (see the
                     * block below). Drawn while older pages are still to come, the intro would stay the
                     * first child and every page drawn under it would be read as appended rows instead.
                     * Drawn in the same commit as the earliest page, it is the prepend.
                     */}
                    {pages.from === 0 ? intro : null}
                    {/*
                     * DRAWN LAST, WRITTEN FIRST, AND THE SCROLLER IS WHY. Three reviewers have now arrived
                     * at this block, worked the mechanism out from the library's bundle, and reached the
                     * same place; it had no comment for any of them to read. This is that comment.
                     *
                     * `MessageScrollerContent` is `flex flex-col`, so `order` is live: the spacer takes
                     * `order-2`, these children take `order-1`, and the transcript rows below keep the
                     * default `0`. Visual order is therefore items, then anything parked or in flight, then
                     * the spacer — while DOM order puts this block first.
                     *
                     * IT CANNOT SIMPLY BE MOVED DOWN. The scroller finds a newly appended row POSITIONALLY.
                     * On every content change it takes `Array.from(content.children)` minus the spacer,
                     * compares the length against the previous length, and when it grew scans FROM THE OLD
                     * LENGTH FORWARD for the next `data-scroll-anchor="true"` (`je(a, T)` in
                     * `@shadcn/react/dist/message-scroller`). A new row is only found when it lands at the
                     * very end of that list. Put this block after `items.map` and every appended row lands
                     * one slot short of the end, the scan finds this div instead, returns null, and the
                     * caller falls through to its follow-the-bottom branch — so a new turn stops aligning
                     * to the top of the viewport with a peek of the previous one, silently, with no test
                     * failing.
                     *
                     * OLDER PAGES GO BEFORE THIS BLOCK, AND THAT IS THE SAME MECHANISM USED ON PURPOSE.
                     * When the reader nears the top, the page before is drawn (`useTranscriptPages`). Drawn
                     * here, ahead of this block, it moves whatever was the first child, and a first child
                     * that moved is the scroller's own "rows were prepended" case: it puts the row the
                     * reader was looking at back where it was (`de()`), and never runs the scan above, which
                     * would read the shifted rows as new ones and jump to an old turn. Rows that arrive
                     * live still go after this block, at the end, where that scan looks for them.
                     *
                     * ONE CASE IT DOES NOT COVER. The scroller takes one path per batch of changes, so a page
                     * drawn above and a sent message landing in the SAME commit would be held in place and
                     * the new turn not aligned to the top. They come from different updates (a scroll near
                     * the top, a send at the bottom) and in practice never commit together; if they ever
                     * do, the turn is not aligned when it arrives, and a later change that keeps the row
                     * count can align to it then instead (the scroller's `Ge`), a beat late.
                     *
                     * `display: contents` IS LOAD-BEARING FOR THE SAME REASON, and not a layout trick. It
                     * promotes these children to flex items of the column so they can carry `order`, while
                     * the div itself stays a single, always-present entry in `content.children` — one
                     * stable slot the row count can be offset by. Wrapping `items.map` the same way would
                     * be the natural symmetry and is fatal: the rows would leave `content.children`
                     * entirely and the scroller would see a transcript of two elements, neither carrying a
                     * `data-message-id`, so nothing would register, be tracked as visible, or anchor.
                     *
                     * WHAT THIS COSTS, STATED RATHER THAN LEFT TO BE REDISCOVERED. `order` moves paint and
                     * not the DOM, so it moves neither focus order nor the reading order of the enclosing
                     * `role="log"`. A screen reader reading the log linearly hears `Stopped` and the working
                     * line ahead of the conversation they follow on screen (WCAG 1.3.2).
                     *
                     * THE QUEUE IS NOT HERE ANY MORE (#454 part B). Parked messages are drawn in the tray
                     * above the composer, outside the scroller, which is the end state this block's debt
                     * pointed at: a parked message is not a log entry. Only the work line and `Stopped` are
                     * left in this slot.
                     */}
                    {(() => {
                      if (!virtual.enabled) {
                        return (
                          <>
                            <SentFilesContext.Provider value={sentFiles}>
                              <ArrivalsLiveContext.Provider value={AT_REST}>
                                {earlierRows(pages, (index) => {
                                  const item = items[index];
                                  return item ? renderRow(item, index) : null;
                                })}
                              </ArrivalsLiveContext.Provider>
                            </SentFilesContext.Provider>
                            <div className="contents [&>*]:order-1 max-md:[&>*]:mt-3">
                              {stopped && !stoppedNotice.dismissed ? (
                                <Stopped
                                  onCarryOn={onCarryOn}
                                  onRetry={onRetry}
                                  onDismiss={stoppedNotice.dismiss}
                                  reason={stopped}
                                  code={stoppedCode}
                                  accounts={stoppedAccounts}
                                  approval={stoppedApproval}
                                />
                              ) : null}
                              {working}
                              {work ? (
                                <WorkLines
                                  agent={liveWorkBlock ? null : work.agent}
                                  hops={work.hops}
                                  onOpenChange={
                                    !liveWorkBlock &&
                                    lastItem?.kind === "reasoning"
                                      ? (next) =>
                                          setThinkingOpen(lastItem.id, next)
                                      : undefined
                                  }
                                  open={
                                    !liveWorkBlock &&
                                    lastItem?.kind === "reasoning"
                                      ? (thinkingOpenByKey[lastItem.id] ??
                                        false)
                                      : undefined
                                  }
                                  reasoning={
                                    !liveWorkBlock &&
                                    work.agent &&
                                    work.step?.kind !== "writing" &&
                                    lastItem?.kind === "reasoning"
                                      ? lastItem.text
                                      : null
                                  }
                                  showNames={work.showNames}
                                  startedAt={
                                    liveWorkBlock ? null : work.startedAt
                                  }
                                  step={liveWorkBlock ? null : work.step}
                                />
                              ) : null}
                            </div>
                            <SentFilesContext.Provider value={sentFiles}>
                              {items
                                .slice(pages.split)
                                .map((item, offset) =>
                                  renderRow(item, pages.split + offset),
                                )}
                            </SentFilesContext.Provider>
                          </>
                        );
                      }
                      const earlierVirtual = virtual.virtualItems.filter(
                        (v) => v.index < splitOffset,
                      );
                      const liveVirtual = virtual.virtualItems.filter(
                        (v) => v.index >= splitOffset,
                      );
                      const earlierEndPx =
                        splitOffset === 0
                          ? 0
                          : liveVirtual[0]
                            ? liveVirtual[0].start
                            : virtual.totalSize;
                      const earlierNodes: ReactNode[] = [];
                      for (const edge of pages.edges) {
                        earlierNodes.push(
                          <div data-page-edge="" hidden key={edge.key} />,
                        );
                      }
                      let earlierCursor = 0;
                      for (const v of earlierVirtual) {
                        const gap = Math.round(v.start - earlierCursor);
                        if (gap > 0) {
                          earlierNodes.push(
                            <div
                              aria-hidden="true"
                              className="pointer-events-none shrink-0"
                              data-slot="virtual-spacer"
                              key={`vs-e-${v.index}`}
                              style={{ height: `${gap}px` }}
                            />,
                          );
                        }
                        const itemIndex = pagesFrom + v.index;
                        const item = items[itemIndex];
                        if (item) {
                          earlierNodes.push(
                            renderRow(item, itemIndex, {
                              ref: virtual.measureElement,
                              "data-index": v.index,
                            }),
                          );
                        }
                        earlierCursor = v.end;
                      }
                      const earlierTailGap = Math.round(
                        earlierEndPx - earlierCursor,
                      );
                      if (earlierTailGap > 0) {
                        earlierNodes.push(
                          <div
                            aria-hidden="true"
                            className="pointer-events-none shrink-0"
                            data-slot="virtual-spacer"
                            key="vs-e-tail"
                            style={{ height: `${earlierTailGap}px` }}
                          />,
                        );
                      }
                      const liveNodes: ReactNode[] = [];
                      let liveCursor = earlierEndPx;
                      for (const v of liveVirtual) {
                        const gap = Math.round(v.start - liveCursor);
                        if (gap > 0) {
                          liveNodes.push(
                            <div
                              aria-hidden="true"
                              className="pointer-events-none shrink-0"
                              data-slot="virtual-spacer"
                              key={`vs-l-${v.index}`}
                              style={{ height: `${gap}px` }}
                            />,
                          );
                        }
                        const itemIndex = pagesFrom + v.index;
                        const item = items[itemIndex];
                        if (item) {
                          liveNodes.push(
                            renderRow(item, itemIndex, {
                              ref: virtual.measureElement,
                              "data-index": v.index,
                            }),
                          );
                        }
                        liveCursor = v.end;
                      }
                      const liveTailGap = Math.round(
                        virtual.totalSize - liveCursor,
                      );
                      if (liveTailGap > 0) {
                        liveNodes.push(
                          <div
                            aria-hidden="true"
                            className="pointer-events-none shrink-0"
                            data-slot="virtual-spacer"
                            key="vs-l-tail"
                            style={{ height: `${liveTailGap}px` }}
                          />,
                        );
                      }
                      return (
                        <>
                          <SentFilesContext.Provider value={sentFiles}>
                            <ArrivalsLiveContext.Provider value={AT_REST}>
                              {earlierNodes}
                            </ArrivalsLiveContext.Provider>
                          </SentFilesContext.Provider>
                          <div className="contents [&>*]:order-1 max-md:[&>*]:mt-3">
                            {stopped && !stoppedNotice.dismissed ? (
                              <Stopped
                                onCarryOn={onCarryOn}
                                onRetry={onRetry}
                                onDismiss={stoppedNotice.dismiss}
                                reason={stopped}
                                code={stoppedCode}
                                accounts={stoppedAccounts}
                                approval={stoppedApproval}
                              />
                            ) : null}
                            {working}
                            {work ? (
                              <WorkLines
                                agent={liveWorkBlock ? null : work.agent}
                                hops={work.hops}
                                onOpenChange={
                                  !liveWorkBlock &&
                                  lastItem?.kind === "reasoning"
                                    ? (next) =>
                                        setThinkingOpen(lastItem.id, next)
                                    : undefined
                                }
                                open={
                                  !liveWorkBlock &&
                                  lastItem?.kind === "reasoning"
                                    ? (thinkingOpenByKey[lastItem.id] ?? false)
                                    : undefined
                                }
                                reasoning={
                                  !liveWorkBlock &&
                                  work.agent &&
                                  work.step?.kind !== "writing" &&
                                  lastItem?.kind === "reasoning"
                                    ? lastItem.text
                                    : null
                                }
                                showNames={work.showNames}
                                startedAt={
                                  liveWorkBlock ? null : work.startedAt
                                }
                                step={liveWorkBlock ? null : work.step}
                              />
                            ) : null}
                          </div>
                          <SentFilesContext.Provider value={sentFiles}>
                            {liveNodes}
                          </SentFilesContext.Provider>
                        </>
                      );
                    })()}
                  </MessageScrollerContent>
                </TranscriptViewport>
                <MessageScrollerButton
                  onClick={(event) => {
                    // Ours, not the scroller's: it would scroll before it had been told to follow again.
                    event.preventDefault();
                    dispatchFollow({ type: "button" });
                  }}
                />
                <FollowScroll request={follow.request} />
                <TranscriptRail
                  active={activeTurn}
                  onJump={jump}
                  turns={turns}
                />
                {onReplyTo ? (
                  <SelectionToolbar
                    containerRef={viewportRef}
                    locale={i18n.language?.startsWith("en") ? "en" : "pt-BR"}
                    onEditRequest={({ request, prompt }) =>
                      onReplyTo({
                        messageId: request.target.id,
                        text: prompt,
                      })
                    }
                    onQuote={({ targetId, text }) =>
                      onReplyTo({ messageId: targetId, text })
                    }
                    targetKind="message"
                  />
                ) : null}
              </MessageScroller>
            </MessageScrollerProvider>
          </LateRenderersContext.Provider>
        </FolderNamesContext.Provider>
        {touchMenu && messageActions ? (
          <TouchMessageMenu
            anchor={touchMenu}
            canMarkUnread={messageActions.canMarkUnread}
            canReply={messageActions.canReply}
            chips={messageActions.reactionsFor(touchMenu.messageId)}
            copied={messageActions.copied(touchMenu.messageId)}
            marked={messageActions.marked(touchMenu.messageId)}
            onClose={() => setTouchMenu(null)}
            onCopy={() =>
              messageActions.copy(touchMenu.messageId, touchMenu.said)
            }
            onExportMarkdown={
              touchMenu.mine !== true &&
              touchMenu.align !== "end" &&
              touchMenu.interim !== true &&
              touchMenu.said.trim().length > 0
                ? () => messageActions.exportMarkdown(touchMenu.said)
                : undefined
            }
            onExportPdf={
              touchMenu.mine !== true &&
              touchMenu.align !== "end" &&
              touchMenu.interim !== true &&
              touchMenu.said.trim().length > 0
                ? () => messageActions.exportPdf(touchMenu.said)
                : undefined
            }
            onMarkUnread={() => {
              messageActions.markUnread(touchMenu.messageId);
            }}
            onReact={(emoji) => {
              messageActions.react(touchMenu.messageId, emoji);
            }}
            onReply={() => {
              messageActions.reply(touchMenu.messageId, touchMenu.said);
            }}
            onSaveAsPage={
              touchMenu.mine !== true &&
              touchMenu.align !== "end" &&
              touchMenu.interim !== true &&
              touchMenu.said.trim().length > 0
                ? () => messageActions.saveAsPage(touchMenu.said)
                : undefined
            }
            onSelectText={() => {
              selectMessageText(touchMenu.messageId);
            }}
            pending={messageActions.isPending()}
            time={formatMessageTime(messageTimes[touchMenu.messageId])}
          />
        ) : null}
        {savePageDraft ? (
          <SavePageDialog
            agentId={agent?.id}
            defaultProjectId={projectId ?? undefined}
            defaultTitle={savePageDraft.title}
            document={savePageDraft.document}
            onOpenChange={(open) => {
              if (!open) setSavePageDraft(null);
            }}
            onSaved={(pageId) => {
              canvas?.openSavedPage?.(pageId);
            }}
            open
          />
        ) : null}
      </MessageActionsContext.Provider>
    </ArrivalsLive>
  );
});
