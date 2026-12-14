import {
  type Attachment,
  type AttachmentsConfig,
  useAttachments,
} from "@copilotkit/react-core/v2";
import {
  IconArrowUp,
  IconPaperclip,
  IconPlayerStopFilled,
} from "@tabler/icons-react";
import { PromptArea, type PromptAreaHandle } from "prompt-area";
import {
  isSegmentsEmpty,
  mergeAdjacentTextSegments,
  type Segment,
  segmentsToPlainText,
  text,
} from "prompt-area/helpers";
import {
  type ChangeEvent,
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { attachmentModality } from "@/components/channels/chat-messages";
import { IconWaveform } from "@/components/icons/waveform";
import { RoutineComposerButton } from "@/components/routines/new-routine-button";
import {
  classifyAttachment,
  MAX_ATTACHMENTS_PER_MESSAGE,
  mayBeTruncatedForModel,
  mediaTypeOf,
  shouldClaimPaste,
} from "@/lib/channels/attachments";
import { connectorMarkId } from "@/lib/connectors/marks";
import { useReadsWholeAttachments } from "@/lib/deployment/queries";
import { markFor } from "@/lib/marks";
import { newId } from "@/lib/new-id";
import { cn } from "@/lib/utils";
import { Button } from "../../ui/button";
import { AttachmentStrip } from "./attachment-strip";
import {
  attachmentsConfigFor,
  discardStagedAttachment,
  FILE_PICKER_ACCEPT,
  stagedRowId,
} from "./attachments";
import {
  BAR_ICON_BUTTON,
  ConversationGoal,
  GoalChip,
  MoreMenu,
  PermissionsLink,
} from "./bar-extras";
import { ContextMeter, type ContextMeterProps } from "./context-meter";
import {
  ConversationProject,
  ConversationProjectChipMobile,
} from "./conversation-project";
import { DictationButton, DictationSurface } from "./dictation-controls";
import { appendDictation } from "./dictation-draft";
import {
  applyCommandChips,
  CONNECTION_TRIGGER,
  type CommandOption,
  type ComposerDraft,
  type ConnectionChip,
  canSendDraft,
  connectionChip,
  enforceSingleAgent,
  toDraft,
} from "./draft";
import { loadDraft, saveDraft } from "./draft-store";
import {
  attachesPaste,
  isPastedText,
  keepPastedText,
  pastedTextFile,
  pastesOn,
  readPastedText,
} from "./pasted-text";
import { screenPickedFiles } from "./picked-files";
import { StillWorkingError } from "./queue";
import {
  type RejectedFile,
  RejectedFiles,
  reportedRefusal,
} from "./rejected-files";
import { type AgentOption, buildTriggers } from "./triggers";
import { useDictation } from "./use-dictation";
import { useNarrowScreen } from "./use-narrow-screen";

/** One shared empty list, so a box with no commands does not rebuild its triggers per render. */
const NO_COMMANDS: readonly CommandOption[] = [];

/**
 * The SDK's upload failure, derived rather than imported for the reason `attachments.ts` records
 * against the same derivation: `@copilotkit/shared` declares `AttachmentUploadError` and is not a
 * dependency of `app/`, so the only public spelling of this shape is the config it is passed to.
 */
type UploadFailure = Parameters<
  NonNullable<AttachmentsConfig["onUploadFailed"]>
>[0];

/**
 * WHY A STAGED ATTACHMENT LEFT THE COMPOSER WITHOUT BEING SENT.
 *
 * Two different things push files down this channel and they want different words. The composer
 * used to build ONE sentence for both — "dropped when queued messages were merged into one: a
 * message can carry at most 8" — which was true of the first and false of the second: nothing is
 * merged when somebody removes a parked message, and no cap is hit. Telling them about a limit they
 * never reached is worse than saying nothing, because it sends them looking for a limit to work
 * around.
 *
 * `reduceQueue` reports the same `Attachment[]` either way, so the cause cannot be recovered from
 * the files. It is read off the queue ACTION instead, by `conversation-view.tsx`, which is the one
 * place that has both halves in hand.
 */

export type DroppedAttachmentCause =
  /** Several parked messages became one turn, and the joined message overran the per-message cap. */
  | "merged-over-cap"
  /** A parked message was taken back out of the queue, and it was carrying these. */
  | "queued-message-removed";

export type DroppedAttachments = {
  cause: DroppedAttachmentCause;
  attachments: readonly Attachment[];
};

/**
 * WHAT A STAGED ATTACHMENT ACTUALLY IS, rather than what the browser called it when it was picked
 * up. See the `images` memo for the whole account, and `attachmentModality` in `chat-messages.ts`
 * for the rule itself — the send path and the parked tiles ask this same question the same way, and
 * a second copy of the rule here would be a second thing to get wrong.
 *
 * A one-line function rather than an inline expression because BOTH halves of the strip call it and
 * they are complements: `images` keeps what this calls an image and `files` keeps everything else,
 * so the two must never be able to drift into disagreeing about one attachment.
 */
function stagedModality(attachment: Attachment) {
  const { source } = attachment;
  // Only a `url` source has been past the server, which sniffed the bytes. A `data` source's
  // `mimeType` is `file.type`: the same claim, not a second opinion on it.
  const corroborated =
    source.type === "url" && source.mimeType ? source.mimeType : undefined;
  return attachmentModality(attachment.type, corroborated);
}

const MAX_HEIGHT_PX = 220;
/**
 * Two `text-sm` lines: the compact composer's message box sits on its own row above the controls,
 * so it opens two lines tall and grows from there.
 */
const COMPACT_MIN_HEIGHT_PX = 20;
const COMPACT_MAX_HEIGHT_PX = 160;
/** Taller than this, the message box holds more than one line and the composer opens to two rows. */
const ONE_LINE_INPUT_PX = 30;

export type ComposerProps = {
  /** Local-only objective for a serverless preview. */
  previewGoal?: { value: string; onSave: (value: string) => void };
  /**
   * The page this box belongs to, where a file let go anywhere is taken as if let go on the box.
   */
  dropArea?: RefObject<HTMLElement | null>;
  className?: string;
  /**
   * Classes for the editor itself rather than the frame. `className` styles the box — border,
   * background, width; the type inside it is PromptArea's, so changing it (a hero composer's
   * `text-lg`) goes through here, where tailwind-merge lets it beat the built-in `text-sm`.
   */
  editorClassName?: string;
  compact?: boolean;
  voiceCall?: { active: boolean; supported: boolean; onStart(): void };
  /** Agents that `@` can address. Empty means the mention menu reports an empty channel. */
  agents?: readonly AgentOption[];
  /** What `/` offers: the skills of the Bot this box sends to. Empty offers nothing. */
  commands?: readonly CommandOption[];
  /** The first skills answer has not come back yet: the `/` menu says it is loading. */
  commandsLoading?: boolean;
  /**
   * The composer took the caret. A caller that defers the skills read starts it here, once per
   * agent, so the `/` menu is full by the time the person types it (#2513 r4).
   */
  onComposerFocus?: () => void;
  /**
   * The `/` menu was opened and its commands are about to be read. A caller that defers the skills
   * request until this moment keeps opening a conversation free of it.
   */
  onCommandsOpen?: () => void;
  /**
   * Receives the whole draft rather than a string, so a mention or a command reaches the caller as
   * structured data instead of something it would have to re-parse out of the text.
   */
  onSubmit?: (draft: ComposerDraft) => void | Promise<void>;
  /**
   * Park this message until the turn in flight is over, instead of refusing the keystroke.
   *
   * Its presence is what lets a person type at a Bot that is already working. Without it the
   * composer goes on refusing mid-turn sends, which is still the right answer for a screen that has
   * nowhere to put a parked message — the compose screen creates the channel on send and then
   * navigates away, so anything parked there would be dropped on unmount, and a message that
   * silently disappears is worse than a send button that visibly will not go.
   *
   * Called instead of `onSubmit`, not as well as it, and it does not return a promise: parking is
   * a state change, and awaiting one would hold the composer's send lock for the length of somebody
   * else's turn and block the next correction.
   */
  onQueue?: (draft: ComposerDraft) => void;
  /** Stop the Bot mid-answer; while pending, the send button becomes a stop button. */
  onStop?: () => void;
  /**
   * The conversation cannot take another message at all, which is a property of the conversation
   * rather than of the moment: a channel whose coworker was deleted. This is the only thing that
   * stops a person typing.
   */
  disabled?: boolean;
  /**
   * The message can be written but has nowhere to go yet: a new conversation with nobody in To:.
   * Enter and Send call this instead of sending and leave the words in the box, so the caller can
   * say what is missing. Unlike `disabled`, it does not stop anybody writing.
   */
  onSendHeld?: () => void;
  /**
   * A retry was pressed (#720). Clear the box only when it holds exactly `text` and nothing else:
   * the restored draft of the send the retry repeats. If the person edited it, or attached a file,
   * it is theirs and stays. One token, one attempt.
   */
  clearDraft?: { text: string; token: number };
  /**
   * A turn is in flight. It gates sending, not writing: a channel is `pending` while it is still
   * connecting and restoring its history, and the composer is on screen throughout.
   */
  pending?: boolean;
  /**
   * Put the caret in the editor the first moment it can take one, and then leave it alone. For the
   * screens where typing is the next thing a person does — choosing a coworker answers the "to"
   * field, and the message is what remains.
   *
   * Once, not on every change: it used to re-claim the caret whenever the editor became interactive
   * again, so a person who had clicked into something else — a search box, another channel's row —
   * had the cursor yanked back the moment a turn finished. A send of their own still returns the
   * caret, because that one they asked for.
   */
  autoFocus?: boolean;
  /**
   * The channel a picked file is uploaded to, and the one switch for the whole attachment feature.
   *
   * WITH NO `channelId` THIS COMPOSER BEHAVES EXACTLY AS IT DID BEFORE ATTACHMENTS EXISTED, which
   * is what keeps `/channel/new`, the home screen and the onboarding poster working untouched. No
   * config reaches `useAttachments`, so it installs no paste listener at all; the form takes no
   * drag handlers, no file input is rendered, and the `+` button goes on saying it has nothing to
   * offer. That is the right answer rather than a degraded one for a screen with nowhere to put an
   * upload: the compose screen creates its channel on send, so a file staged there would belong to
   * a channel that does not exist yet.
   */
  channelId?: string;
  /**
   * A file picked before this conversation exists, for the screen that creates the channel on send.
   * The callback receives the person's current words so the first message can carry both.
   */
  onAttachFiles?: (
    files: File[],
    text: string,
    agentId?: string,
  ) => Promise<void>;
  /**
   * There is a run on the wire for Stop to reach.
   *
   * Not the same question as `pending`, and telling them apart is the whole reason this exists. A
   * turn is in flight from the moment somebody presses send; the run it becomes does not exist
   * until the caller has waited for whatever it has to wait for, which on a channel that is still
   * joining is up to a second and a half. A Stop button drawn in that window aborts a controller
   * nobody has made yet: the press is swallowed, the message goes anyway, and the one control the
   * whole affordance leans on has quietly lied.
   *
   * Defaults to `pending`, which is the right answer for a caller with no gap between the two.
   */
  stoppable?: boolean;
  initialValue?: string;
  /**
   * The app a link says this message is about, put in the box as a chip beside the words. The app's
   * page hands one over when a person picks an example; typing never creates one, and deleting the
   * chip is how a person takes it back. On send it becomes the sentence the agent reads.
   */
  initialConnection?: ConnectionChip;
  /**
   * Files a caller's queue left behind, and WHY, reported so they read as a refusal rather than
   * vanishing.
   *
   * Two causes reach here and they are not interchangeable — see `DroppedAttachments` above.
   * Joining several parked messages into one drained turn can overflow
   * `MAX_ATTACHMENTS_PER_MESSAGE` in a way no per-draft check ever saw coming (see `reduceQueue`'s
   * `droppedAttachments` in `queue.ts`), and removing a parked message takes whatever it was
   * carrying with it. Either way those files are still staged server-side, so saying nothing is not
   * neutral: it is a person finding out from a 409 on their next upload, with nothing connecting
   * that refusal to the files that silently disappeared.
   *
   * A FRESH OBJECT EACH TIME SOMETHING IS DROPPED is what this relies on — see the effect below.
   * The caller builds one per event, which it has to do anyway to say which cause it was.
   */
  droppedAttachments?: DroppedAttachments;
  /**
   * HOW MANY ATTACHMENTS ARE SITTING IN THE CALLER'S QUEUE, BECAUSE THE SERVER IS STILL COUNTING
   * THEM AND THIS COMPOSER CANNOT SEE THEM.
   *
   * Parking a message takes its chips off the strip — the queue owns them now — but nothing about
   * the rows behind them changes: `attachedAt` is written only when the message is really sent, so
   * they stay `attached_at IS NULL` in this composer's `uploadGroup` for the whole life of the
   * in-flight turn, and the server's upload cap counts exactly that set. The strip is empty,
   * `screenPickedFiles` is told `alreadyStaged: 0`, the pick is accepted, the upload round-trips,
   * and the server answers 409 for a file the client had already said yes to. Park eight files
   * during a turn — or three messages carrying three each — and the next one is refused.
   *
   * A per-draft cap that ignores the queue cannot agree with a per-group cap that does not, so the
   * one number the client screens against has to include both halves.
   *
   * NOT THE CLOSED-TAB LOCKOUT, and worth saying so because the sentence is the same: parked files
   * are drawn in the transcript, come back if the message is taken out of the queue, and their rows
   * are stamped the moment the turn drains. The cost is a refusal that should have been instant and
   * in our words arriving after a round trip in the server's.
   *
   * The count rather than the attachments, because that is all the screen needs and the queue's
   * shape is the caller's business. `conversation-view.tsx` owns the queue and is the only thing
   * that can sum this; a caller with no queue leaves it out and nothing changes.
   */
  queuedAttachmentCount?: number;
  /**
   * The Bot this box sends to and the conversation it is in, for the clock beside `+` that sets up
   * a routine for them. Absent draws no clock: a box with no conversation yet has nowhere for a
   * routine to post. Drawn by the compact layout, the one a conversation uses.
   */
  routine?: { agentId: string; channelId: string };
  /** The conversation's context pill beside dictation (#802). Absent: no conversation yet. */
  context?: ContextMeterProps;
  /** The placeholder's whole sentence, when the caller knows better than the agent count. */
  recipient?: string;
  /** A shorter placeholder for the phone, when the caller's sentence is too long for it. */
  narrowRecipient?: string;
  /**
   * The message this draft answers, drawn inside the capsule above the typing line (#487 review):
   * the quote belongs to the box, not to a drawer behind it. The caller builds the strip.
   */
  quoted?: ReactNode;
  /**
   * No model can run on this installation. The words say so and where to go; the box still takes
   * text, because a draft written now is not lost when a model is connected.
   */
  noModel?: boolean;
  /** The conversation the shield opens approval options for. Without it the shield links to Settings. */
  approvals?: { threadId?: string; agentIds: readonly string[] };
};

/**
 * A draft holding more files than one message may carry.
 *
 * A function rather than a comparison written twice, because the two readers must never disagree:
 * the button that refuses the press, and `submitDraft`, which refuses the Enter key that never
 * looks at the button. See `tooManyStaged` for how a strip gets over the cap at all.
 */
function overCap(draft: ComposerDraft): boolean {
  return draft.attachments.length > MAX_ATTACHMENTS_PER_MESSAGE;
}

/** What the person is told when Send is held shut by the cap, and what to do about it. */
function tooManyStagedReason(count: number): string {
  return (
    `A message can take at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments. ` +
    `Remove ${count - MAX_ATTACHMENTS_PER_MESSAGE} to send.`
  );
}

/**
 * One sentence per cause, and they say different things because different things happened.
 *
 * A merge names the cap, because that is the limit the person can work around — send fewer at once.
 * A removal names the removal and nothing else: there is no limit to explain, and inventing one
 * would send somebody hunting for a rule they never hit.
 */
const DROPPED_REASON: Record<DroppedAttachmentCause, string> = {
  "merged-over-cap":
    "dropped when your queued messages were merged. A message can take " +
    `at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments.`,
  "queued-message-removed": "removed with its queued message.",
};

/**
 * WHAT A FILE DROPPED ON A COMPOSER THAT CANNOT TAKE IT IS TOLD, AND WHY IT IS TOLD ANYTHING.
 *
 * Catching the drop (see `refuseDragOver`/`refuseDrop` below) is what stops the browser from
 * navigating the app away, and that alone would be a fix. It would also be a file that vanished:
 * the person aimed a screenshot at the one box on the screen that takes screenshots, let go, and
 * got nothing back — no chip, no error, no cursor change that outlasts the gesture. That is the
 * exact failure `rejected` exists to end for every other door into this composer, and a drop is
 * not a lesser door than the `+` button.
 *
 * TWO SENTENCES, BECAUSE THE TWO REFUSALS ARE NOT THE SAME REFUSAL. One is a "not yet" with a next
 * step the person can take immediately; the other is a "not here, ever". Sharing one string
 * between them would either promise a send that will never work or hide the send that will.
 *
 * NEITHER NAMES A CAUSE THIS COMPONENT CANNOT SEE. `disabled` is a plain boolean prop —
 * `channel-chat.tsx` passes `!channel.active` and its own notice says the coworker was deleted,
 * but that is the CALLER'S knowledge, and a composer that repeated it would be guessing on behalf
 * of every future caller that disables it for some other reason. So this says only what is true of
 * all of them: nothing can be sent from here, so nothing can be attached to it either.
 *
 * The filename is not repeated inside the reason — `RejectedFiles` renders `<name>: <reason>` —
 * matching `DROPPED_REASON` above rather than `picked-files.ts`, whose strings quote the name a
 * second time.
 */
const UNACCEPTED_FILE_REASON = {
  "cannot-send": "not attached. This conversation can no longer take messages.",
  "no-conversation":
    "not attached. There is no conversation here yet. Send your message " +
    "first, then attach files in the conversation it starts.",
} as const;

/**
 * A drop that announced files and delivered none (see `handleDrop`). The `+` button reads the file
 * through the system's own picker, so it is the next step that works.
 */
const UNREADABLE_DROP_REASON =
  "couldn't be attached. Attach it with + instead.";

const PASTE_ATTACHED_NOTICE =
  "Your paste was attached as Pasted text. Press it to edit it in the message box.";

const PASTE_IN_BOX_NOTICE = "Your paste is back in the message box.";

const PASTE_UNREADABLE_REASON =
  "couldn't be put back in the message box. Try again.";

const DRAFT_SAVE_DEBOUNCE_MS = 250;

export const Composer = memo(function Composer({
  previewGoal,
  dropArea,
  className,
  editorClassName,
  compact = false,
  voiceCall,
  recipient,
  narrowRecipient,
  noModel = false,
  approvals,
  agents = [],
  commands = NO_COMMANDS,
  commandsLoading = false,
  onCommandsOpen,
  onComposerFocus,
  onSubmit,
  onQueue,
  onStop,
  disabled = false,
  onSendHeld,
  clearDraft,
  pending = false,
  autoFocus = false,
  channelId,
  onAttachFiles,
  stoppable,
  initialValue,
  initialConnection,
  droppedAttachments,
  // Nothing parked is the right answer for every caller without a queue, which is most of them.
  queuedAttachmentCount = 0,
  routine,
  context,
  quoted,
}: ComposerProps) {
  const { t } = useTranslation();
  const connectionMark = markFor(connectorMarkId(initialConnection?.key));
  const connectionStyle = connectionMark
    ? ({ "--connection-mark": `url("${connectionMark}")` } as CSSProperties)
    : undefined;
  const [value, setValue] = useState<Segment[]>(() =>
    initialConnection || initialValue
      ? [
          ...(initialConnection ? [connectionChip(initialConnection)] : []),
          ...(initialValue
            ? [{ type: "text" as const, text: initialValue }]
            : []),
        ]
      : // The half-written message this conversation had when somebody left it (usability audit, 05/12).
        (loadDraft(channelId) ?? []),
  );
  // Which conversation `value` belongs to: should this composer ever be reused for another channel
  // without remounting, the old words must not be saved as the new conversation's draft.
  /*
   * A conversation with one Bot can work in a project (#746). The component asks the conversation
   * itself whether it qualifies (a customer's channel or a task's does not); this only rules out
   * the composers with no conversation behind them and the ones with several Bots.
   */
  const projectChannel =
    channelId && approvals?.agentIds.length === 1 ? channelId : undefined;
  const projectAgentName =
    agents.find((agent) => agent.id === approvals?.agentIds[0])?.name ??
    t("The agent");
  const draftOwner = useRef(channelId);
  const pendingDraftRef = useRef<{
    channelId: string | undefined;
    value: Segment[];
  } | null>(null);
  const draftTimerRef = useRef<number | null>(null);
  const flushPendingDraft = useCallback(() => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    const pending = pendingDraftRef.current;
    if (pending) {
      pendingDraftRef.current = null;
      saveDraft(pending.channelId, pending.value);
    }
  }, []);
  useEffect(() => {
    if (draftOwner.current !== channelId) {
      flushPendingDraft();
      draftOwner.current = channelId;
      setValue(loadDraft(channelId) ?? []);
      return;
    }
    if (value.length === 0) {
      pendingDraftRef.current = null;
      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
      }
      saveDraft(channelId, value);
      return;
    }
    pendingDraftRef.current = { channelId, value };
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
    }
    draftTimerRef.current = window.setTimeout(() => {
      draftTimerRef.current = null;
      const pending = pendingDraftRef.current;
      if (pending) {
        pendingDraftRef.current = null;
        saveDraft(pending.channelId, pending.value);
      }
    }, DRAFT_SAVE_DEBOUNCE_MS);
  }, [channelId, value, flushPendingDraft]);
  useEffect(() => {
    window.addEventListener("pagehide", flushPendingDraft);
    return () => {
      window.removeEventListener("pagehide", flushPendingDraft);
      flushPendingDraft();
    };
  }, [flushPendingDraft]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitInFlight = useRef(false);
  const promptAreaRef = useRef<PromptAreaHandle>(null);
  /**
   * The composer's outer element, and the reason the hook's own `containerRef` is left on the
   * floor.
   *
   * `useAttachments` scopes its `document` paste listener with exactly this test — is the event's
   * target inside the element holding my ref — so an unheld ref is a listener that returns on
   * every paste. That is the point. This composer deliberately does its own paste handling (see
   * the listener below for why), and while ours claimed every paste carrying a file the SDK's
   * never got a look in. It does now, on the pastes we decline, and it does not decline them: a
   * spreadsheet cell was staged TWICE, once by us and once by it, and a Word paste that we
   * correctly let through as text had its picture attached anyway. Holding the ref ourselves is
   * what makes this composer the only thing in the app that decides what a paste means.
   */
  const containerRef = useRef<HTMLDivElement>(null);
  const hasConnectionChip = value.some(
    (segment) =>
      segment.type === "chip" && segment.trigger === CONNECTION_TRIGGER,
  );
  // prompt-area owns the editable nodes and can recreate them after any edit. Give its connection
  // chip an accessible name without the internal trigger, without changing the text it parses.
  useEffect(() => {
    if (!hasConnectionChip) return;
    const container = containerRef.current;
    if (!container) return;
    const labelChips = () => {
      for (const chip of container.querySelectorAll<HTMLElement>(
        `.prompt-area-chip[data-chip-trigger="${CONNECTION_TRIGGER}"]`,
      )) {
        const name = chip.dataset.chipDisplay;
        if (name && chip.getAttribute("aria-label") !== name) {
          chip.setAttribute("aria-label", name);
        }
      }
    };
    labelChips();
    const observer = new MutationObserver(labelChips);
    observer.observe(container, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [hasConnectionChip]);
  /** A send has completed and the caret is owed back, as soon as the editor will take it. */
  const wantsFocus = useRef(false);
  const sendDictatedDraft = useRef(false);
  const dictation = useDictation(
    (transcript, intent) => {
      setValue((current) => appendDictation(current, transcript));
      sendDictatedDraft.current = intent === "send";
      wantsFocus.current = true;
    },
    disabled || voiceCall?.active === true,
  );
  /** `autoFocus` has been honoured once, and is not owed again for the life of this composer. */
  const claimedAutoFocus = useRef(false);
  /** Whether the composer was already meant to take the caret, for the empty-to-answered change. */
  const wasAutoFocus = useRef(autoFocus);
  /**
   * EVERY REFUSAL THIS COMPOSER HAS EVER MADE, BECAUSE NOTHING ELSE REMEMBERS THEM.
   *
   * An `Attachment` has no error state and the hook has no retry: a failed upload removes the
   * placeholder from the strip and calls `onUploadFailed` exactly once, so a refusal that is not
   * kept here is a file that vanished from the composer with nothing said about it. Our own
   * pre-check adds to the same list, so the two sources of "no" read as one list of reasons.
   */
  const [rejected, setRejected] = useState<RejectedFile[]>([]);
  const [localFiles, setLocalFiles] = useState<
    { id: string; file: File; url: string }[]
  >([]);
  const localFilesRef = useRef(localFiles);
  localFilesRef.current = localFiles;
  const [localError, setLocalError] = useState<string | null>(null);
  useEffect(
    () => () => {
      for (const item of localFilesRef.current) URL.revokeObjectURL(item.url);
    },
    [],
  );

  const dismissRejections = useCallback(() => setRejected([]), []);

  /**
   * `newId()` rather than `crypto.randomUUID()`, for the reason `uploadGroup` below sets out at
   * length: the function is ABSENT outside a secure context, so on a deployment served over plain
   * `http://<address>` this throws rather than returning something worse.
   *
   * The throw would land in the worst possible place. This is the SDK's `onUploadFailed`, called
   * from inside `processFiles` — so the report of a failed upload would itself fail, the file
   * would leave the strip the way a failed upload always does, and the sentence explaining it
   * would never arrive. Every upload refusal in the app comes through here.
   */
  const recordRejection = useCallback((failure: UploadFailure) => {
    const isUnsupportedType =
      /isn't a file type (?:Turno|this app) can read/i.test(failure.message);
    setRejected((current) => [
      ...current,
      {
        id: newId(),
        name: failure.file.name,
        reason: reportedRefusal(failure.file.name, failure.message),
        ...(isUnsupportedType ? {} : { file: failure.file }),
      },
    ]);
  }, []);

  /**
   * THIS COMPOSER'S UPLOAD GROUP: one key, minted once, sent with every upload it makes.
   *
   * The per-message cap has two enforcers, and before this they counted different sets. The client
   * counts what is on its own screen; the server counted every unsent row this person had in this
   * channel. They agree only while nothing has been left behind — and a closed tab, a stopped run
   * or a removed queued message leaves exactly that. The client would then accept a pick the server
   * refused with a 409 naming files nobody could see, and eight orphans locked uploads in that
   * channel until the sweeper's 24-hour window expired. Grouping the rows by the composer that
   * staged them is what makes both sides count the same set.
   *
   * NOT A DRAFT ID. Nothing about the message is saved anywhere by this, and nothing survives a
   * reload: a remount mints a new key and the rows the old one staged become somebody else's
   * problem, which is to say the sweeper's.
   *
   * `newId()` rather than `crypto.randomUUID()`, which does not exist outside a secure context —
   * on a deployment reached at plain `http://<address>` the call is not merely wrong, it throws,
   * and the throw here would abort the whole screening pass rather than fail one upload. See
   * `lib/new-id.ts`.
   *
   * Lazy `useState` rather than `useRef(newId())`, whose argument would be evaluated on every
   * render to be thrown away — cheap, but it would also mean the id nobody keeps is minted
   * hundreds of times per composer.
   */
  const [uploadGroup] = useState(newId);

  /**
   * EVERY SERVER ROW THIS COMPOSER HAS CREATED AND NOT YET ACCOUNTED FOR.
   *
   * A row leaves this set exactly one of two ways: a message takes ownership of it
   * (`releaseStagedRows`, on send and on queue), or the reconciler below finds it has no chip left
   * and gives it back to the server. Anything still in here is a row whose fate is undecided.
   *
   * A ref rather than state: nothing on screen is drawn from it, and a set that re-rendered the
   * composer on every upload would invalidate all four attachment memos for no visible reason.
   */
  const uploadedRows = useRef<Set<string>>(new Set());

  const recordUpload = useCallback((attachmentId: string) => {
    uploadedRows.current.add(attachmentId);
  }, []);

  /**
   * These rows belong to a message now, not to this composer, so it must stop offering to delete
   * them. Called before the chips are taken off, on both paths where a draft carries its
   * attachments away — the send that became a message, and the parked message the queue now owns.
   *
   * Getting this wrong in the other direction is the expensive one: leave a row in the set and the
   * reconciler will notice the chip has gone and DELETE an attachment that has just been sent, or
   * that a queued message is still waiting to send.
   */
  const releaseStagedRows = useCallback((released: readonly Attachment[]) => {
    for (const attachment of released) {
      const rowId = stagedRowId(attachment);
      if (rowId !== undefined) {
        uploadedRows.current.delete(rowId);
      }
    }
  }, []);

  const attachmentsConfig = useMemo(
    () =>
      channelId
        ? attachmentsConfigFor(
            channelId,
            uploadGroup,
            recordRejection,
            recordUpload,
          )
        : undefined,
    [channelId, uploadGroup, recordRejection, recordUpload],
  );

  /**
   * The queue just left these behind, and they need the same rejection treatment a pick-time
   * refusal gets — see `droppedAttachments` above for why staying quiet is not an option.
   *
   * Keyed on the object itself rather than on something derived from it, because the caller is
   * expected to hand over a fresh one only when a new drop actually happened; an empty one on
   * mount, or between drops, runs this once for nothing and then not again until the next real
   * drop.
   */
  useEffect(() => {
    if (!droppedAttachments || droppedAttachments.attachments.length === 0) {
      return;
    }
    const reason = DROPPED_REASON[droppedAttachments.cause];
    setRejected((current) => [
      ...current,
      ...droppedAttachments.attachments.map((attachment) => ({
        // `newId()` again, and this is the least survivable of the three sites: an effect body
        // that throws propagates out of React's commit, so on a deployment served over plain
        // `http://` a queue drop would answer by tearing down the tree that was about to explain
        // it — a blank conversation instead of a list of the files it just lost.
        id: newId(),
        name: attachment.filename ?? "Attachment",
        reason,
      })),
    ]);
  }, [droppedAttachments]);

  /**
   * Called unconditionally, with a config only when there is a channel to upload to. The hook
   * reads no React context — it is state, refs and one `document` paste listener that it does not
   * install while disabled — so an undefined config is a hook that does nothing, not a hook that
   * throws.
   */
  const {
    attachments,
    enabled: attachmentsEnabled,
    fileInputRef,
    processFiles,
    handleDragOver,
    handleDragLeave,
    removeAttachment,
  } = useAttachments({ config: attachmentsConfig });

  /*
   * THE RETRY TOOK THE RESTORED WORDS (#720). When the box still holds exactly the request the
   * notice's Retry is sending, it is the restored draft of the send that failed, not something the
   * person wrote since: clear it so the same message cannot be sent twice. An edit, a chip or an
   * attachment makes it the person's and it is left alone.
   */
  const clearedDraftToken = useRef(0);
  useEffect(() => {
    if (!clearDraft || clearDraft.token === clearedDraftToken.current) return;
    clearedDraftToken.current = clearDraft.token;
    if (attachments.length > 0) return;
    if (value.some((segment) => segment.type !== "text")) return;
    if (segmentsToPlainText(value).trim() !== clearDraft.text.trim()) return;
    setValue([]);
    promptAreaRef.current?.clear();
    saveDraft(channelId, []);
  }, [attachments, channelId, clearDraft, value]);

  /**
   * THERE IS A CHANNEL TO UPLOAD TO **AND** THIS CONVERSATION CAN STILL TAKE A MESSAGE.
   *
   * `disabled` used to gate sending and nothing else, so every one of the three doors — the drop,
   * the paste, and the `+` button with its input — went on accepting files for a channel whose
   * coworker has been deleted. Each one becomes a row staged server-side that counts against that
   * channel's cap and waits for the sweeper, attached to a message the screen has already said can
   * never be sent, with nothing connecting the two.
   *
   * Every door reads this rather than `attachmentsEnabled`, and `stageFiles` re-asks it besides:
   * `onImagePaste` is PromptArea's call and not ours, so the choke point has to answer for itself.
   */
  const canAttach = (attachmentsEnabled || Boolean(onAttachFiles)) && !disabled;

  /**
   * THE ATTACHMENTS A SEND IN FLIGHT IS ALREADY CARRYING, HIDDEN FOR THE LENGTH OF THE RUN.
   *
   * `onSubmit` does not resolve until the whole run does, so between the press and the answer a
   * screenshot was on screen twice — once in the transcript and once still in the strip — and
   * `canSendDraft` unlocks on attachments alone, so the text box being empty did not disable
   * anything: one more press queued the identical attachment ids into a second message. That
   * duplicate is what this exists to close.
   *
   * THE OTHER WAY TO CLOSE IT, AND WHY NOT IT. Calling `consumeAttachments()` optimistically
   * alongside `setValue([])` is three lines and loses the strip whenever a send fails. This file
   * will not make that trade: a failed send already puts the words back, and files that vanished
   * from the composer at the same moment would be exactly the thing it never does quietly — the
   * whole `RejectedFiles` apparatus above exists because a file that disappears with nothing said
   * about it is the worst outcome here, and these ones are still staged server-side, so nothing on
   * screen would connect them to the 409 they later cause. So the send takes a snapshot of the ids
   * instead, they are hidden while it runs, and the catch hands them straight back with the words.
   *
   * State rather than a ref, because `images`, `files` and `draft` are memos keyed on the
   * attachments: a ref would not invalidate them, and the chips would sit there for the whole run,
   * which is the bug itself.
   */
  const [sending, setSending] = useState<readonly string[]>([]);

  /**
   * What is on the composer right now: everything staged, less whatever a send in flight already
   * took. Every reader goes through this — the per-message cap, both halves of the strip, and the
   * draft both buttons are enabled from — so there is no path left on which an attachment that has
   * already been sent can be counted, drawn, or sent again.
   */
  const staged = useMemo(
    () => attachments.filter((attachment) => !sending.includes(attachment.id)),
    [attachments, sending],
  );

  /**
   * Take a chip off the strip. That is all this does, and the row it stood for is deliberately
   * somebody else's problem — `reconcileStagedRows` below.
   *
   * IT USED TO DELETE THE ROW ITSELF, AND COULD ONLY EVER DO HALF THE JOB. It read the id off the
   * attachment, so it worked for a `ready` chip and did nothing at all for one whose upload was
   * still in flight — there is no id on that one yet. The comment said the in-flight case was the
   * sweeper's and treated it as harmless. It is not: `uploadGroup` is minted once per composer and
   * lives for the whole mount, so the row that lands a moment later is counted by the server
   * against THIS composer, while the chip it belonged to is gone from the strip. The screen counts
   * seven, the server counts eight, and the next pick comes back 409 naming a file nobody can see —
   * verbatim the failure `uploadGroup` was introduced to remove, reached through a Remove button
   * instead of through a closed tab.
   *
   * Splitting the answer across two functions is what left the gap, so there is one function now,
   * and it is the one that can see both halves.
   */
  const discardAttachment = useCallback(
    // Unconditional: the person asked for the chip to be gone, and nothing here is allowed to make
    // that wait on a round trip.
    (id: string) => removeAttachment(id),
    [removeAttachment],
  );

  /**
   * GIVE BACK EVERY ROW THAT NO LONGER HAS A CHIP — THE ONE PLACE THAT DECIDES THIS.
   *
   * A row this composer uploaded is either on the strip, or owned by a message, or nobody's. The
   * third is the leak, and it has two sources that used to be handled differently and one of them
   * not at all: a `ready` chip removed by hand, and a chip removed while its upload was still in
   * the air. Reconciling what was uploaded against what is drawn catches both without having to
   * know which happened.
   *
   * WHY IT CANNOT BE DONE AT THE MOMENT OF THE REMOVAL, WHICH IS THE OBVIOUS PLACE. `onUpload` is
   * handed a `File` and nothing else; the SDK mints the placeholder id itself and never says which
   * placeholder a given call belongs to. So at the moment somebody removes an uploading chip there
   * is no id to record, and when the upload lands there is no way to ask whether the chip it
   * belonged to is the one that went. Absence is the only signal that survives that, and it is a
   * complete one.
   *
   * WAITING FOR NOTHING TO BE UPLOADING IS THE WHOLE OF THE SAFETY. Between `onUpload` returning an
   * id and the SDK writing it onto its placeholder there is a window in which the row is known and
   * not yet drawn, and deleting there would destroy a live attachment. While that window is open
   * the placeholder is still `uploading` in committed state, so this gate closes exactly over it.
   * The gate is read off `attachments` rather than off the `staging` ref next to `stagedCount`
   * deliberately: a ref is not a render, so a ref-gated pass could skip the last commit and never
   * be woken again — a stale count self-corrects on the next commit, an un-deleted row does not.
   *
   * `attachments` and not `staged`: a send in flight only HIDES its attachments, and they are still
   * the composer's until the send becomes a message.
   */
  useEffect(() => {
    if (uploadedRows.current.size === 0) {
      return;
    }
    if (attachments.some((attachment) => attachment.status === "uploading")) {
      return;
    }
    const drawn = new Set<string>();
    for (const attachment of attachments) {
      const rowId = stagedRowId(attachment);
      if (rowId !== undefined) {
        drawn.add(rowId);
      }
    }
    for (const rowId of uploadedRows.current) {
      if (drawn.has(rowId)) {
        // Still on the strip. Left in the set on purpose: it may yet be removed, and this is the
        // only thing watching for that.
        continue;
      }
      uploadedRows.current.delete(rowId);
      discardStagedAttachment(rowId);
    }
  }, [attachments]);

  /**
   * How many attachments the next screen must count, including any this tick has already accepted.
   *
   * `staged.length` is a number captured at render, and `stageFiles` is async, so two gestures in
   * one tick — two drops in a row, or a drop landing on a paste — both read the same stale count
   * and both accept a full cap's worth. Five files and five more went out as ten uploads against a
   * cap of eight, and the server refused the surplus: a 409 the person had been given no chance to
   * avoid, which is the exact failure this whole change exists to remove.
   *
   * A ref, because the correction has to be visible to the second caller in the SAME tick, and no
   * state update is.
   */
  const stagedCount = useRef(0);

  /**
   * How many accepted files are between `stageFiles` and their placeholders.
   *
   * This exists only to say when `stagedCount` may be resynced, and it is not optional: the hook
   * adds placeholders ONE AT A TIME, so mid-flight `staged.length` is a number that is still
   * climbing. Resyncing from it there would hand the reservation straight back — the first version
   * of this did, and the second gesture screened against 1 instead of 5.
   */
  const staging = useRef(0);

  /*
   * Every commit, and cheap: whenever nothing is in flight, the hook's own count is the truth, and
   * that is how a removal, a send taking its attachments off, or a file the SDK refused after we
   * accepted it all get back into the number. No dependency array on purpose — the condition that
   * matters is a ref, which no dependency list can watch.
   */
  useEffect(() => {
    if (staging.current === 0) {
      stagedCount.current = staged.length;
    }
  });

  /**
   * The one way a file gets from a person's hands into the upload queue.
   *
   * SCREENING HAPPENS HERE, BEFORE `processFiles`, AND THAT ORDER IS THE WHOLE POINT. The SDK
   * enforces `accept` and `maxSize` itself and phrases its refusals for a machine — `File
   * "logo.svg" is not accepted. Supported types: image/png,…` — where `screenPickedFiles` writes a
   * sentence naming the file and the limit it hit. Anything this refuses never reaches the SDK, so
   * a refused file produces exactly one reason, in our words.
   */
  const stageFiles = useCallback(
    async (picked: readonly File[]) => {
      // The last gate, and the only one `onImagePaste` passes: PromptArea decides on its own when
      // to hand an image over, so a door we do not own still arrives here.
      if (disabled) {
        return;
      }
      if (!attachmentsEnabled && onAttachFiles) {
        const screened = screenPickedFiles(picked, {
          alreadyStaged: localFilesRef.current.length,
        });
        if (screened.rejected.length)
          setRejected((current) => [...current, ...screened.rejected]);
        const additions = screened.accepted.map((file) => ({
          id: newId(),
          file,
          url: URL.createObjectURL(file),
        }));
        localFilesRef.current = [...localFilesRef.current, ...additions];
        setLocalFiles(localFilesRef.current);
        setLocalError(null);
        return;
      }
      const screened = screenPickedFiles(picked, {
        // What is on the composer, not what the hook is holding: an attachment riding on a send
        // in flight belongs to that message's count, not to the one being built now.
        //
        // WHICH IS TRUE OF A SEND THAT LANDS AND NOT OF ONE THAT FAILS, and this number cannot
        // tell them apart at the moment it is read — the send is still out. A failure hands the
        // riding files back onto a strip that has filled up behind them, and the draft is then
        // over the cap however carefully this counted. `tooManyStaged` is what catches that,
        // because it asks about the strip as it actually is rather than predicting it.
        //
        // PLUS WHAT IS PARKED, which is on nobody's strip and is still counted by the server —
        // see `queuedAttachmentCount`. Without the second half the client accepts a pick the
        // server then refuses with a 409 the person was given no chance to avoid.
        alreadyStaged: stagedCount.current + queuedAttachmentCount,
      });
      if (screened.rejected.length > 0) {
        setRejected((current) => [...current, ...screened.rejected]);
      }
      if (screened.accepted.length === 0) {
        return;
      }
      // Both bumps happen BEFORE the await, so a second gesture in this same tick screens against
      // a number that already includes these.
      stagedCount.current += screened.accepted.length;
      staging.current += screened.accepted.length;
      try {
        await processFiles(screened.accepted.map(withMediaTypeOnly));
      } finally {
        staging.current -= screened.accepted.length;
      }
    },
    [
      attachmentsEnabled,
      disabled,
      onAttachFiles,
      processFiles,
      queuedAttachmentCount,
    ],
  );

  /**
   * The image half of a paste that our own listener let through.
   *
   * `PromptArea` has its own rule for a clipboard carrying BOTH text and an image: if the
   * `text/html` is Microsoft Office markup it inserts the TEXT and ignores the image, because a
   * copied Excel cell or Word block is text that happens to ship a picture of itself. Anything else
   * it treats as an image, calls this, and RETURNS — having already called `preventDefault` and
   * inserted nothing.
   *
   * WHICH SOURCES LAND WHERE, SAID PLAINLY, BECAUSE THE SECOND GROUP IS NOT COVERED. Word and Excel
   * write Office markup, so their text is typed. Google Sheets and Numbers do not, so they take the
   * second branch: this prop attaches their image and THEIR TEXT IS NOT TYPED. Having the prop is
   * still strictly better than not having it — without it that same paste calls nothing at all, so
   * there is no text AND no attachment, which is the failure our own listener was written to avoid
   * — but it does not make the spreadsheet case right, and this does not claim it does. See
   * `shouldClaimPaste` in `shared/attachments.ts` for the rule and for why it is being kept.
   *
   * Routing it into `stageFiles` means the file arrives by the same door as the picker and the
   * drop, so it is screened, capped and refused in the same words.
   *
   * EVERY BRANCH BELOW HAS TO PASS IT, WHICH IS THE WHOLE OF THIS PROP'S CORRECTNESS. It went on
   * the compact one alone for a while, and the full-size branch — the shape the home screen draws
   * — swallowed exactly this paste in silence. `composer-paste.test.tsx` renders that branch for
   * no other reason.
   */
  const [pasteNotice, setPasteNotice] = useState("");
  const readsWhole = useReadsWholeAttachments();
  const readsWholeRef = useRef(readsWhole);
  readsWholeRef.current = readsWhole;
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  const takeFiles = useCallback(
    (files: readonly File[]) => {
      if (files.length === 0) return;
      if (canAttach) {
        void stageFiles(files);
        return;
      }
      const reason =
        UNACCEPTED_FILE_REASON[disabled ? "cannot-send" : "no-conversation"];
      setRejected((current) => [
        ...current,
        ...files.map((file) => ({ id: newId(), name: file.name, reason })),
      ]);
    },
    [canAttach, disabled, stageFiles],
  );

  const stagePastedImage = useCallback(
    (file: File) => {
      takeFiles([file]);
    },
    [takeFiles],
  );

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      const target = event.target as Node | null;
      if (!target || !containerRef.current?.contains(target)) {
        return;
      }
      const clipboard = event.clipboardData;
      if (!clipboard) {
        return;
      }
      const plainText = clipboard.getData("text/plain");
      if (
        attachesPaste({
          text: plainText,
          canAttach,
          alreadyStaged: stagedCount.current + queuedAttachmentCount,
          readsWhole: readsWholeRef.current,
        })
      ) {
        event.preventDefault();
        event.stopPropagation();
        const index = pastesOn(attachmentsRef.current) + 1;
        void stageFiles([pastedTextFile(plainText, index)]);
        setPasteNotice(PASTE_ATTACHED_NOTICE);
        return;
      }
      const files = filesOf(clipboard);
      const claimed = shouldClaimPaste({
        kinds: files.map((file) => classifyAttachment(file.type)),
        plainText,
        names: files.map((file) => file.name),
      });
      if (!claimed) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      takeFiles(files);
    };
    document.addEventListener("paste", handlePaste, true);
    return () => document.removeEventListener("paste", handlePaste, true);
  }, [canAttach, stageFiles, takeFiles, queuedAttachmentCount]);

  const editPastedText = useCallback(
    async (id: string) => {
      const attachment = attachments.find((one) => one.id === id);
      if (!attachment) return;
      const words = await readPastedText(attachment).catch(() => undefined);
      if (words === undefined) {
        setRejected((current) => [
          ...current,
          {
            id: newId(),
            name: attachment.filename ?? "Pasted text",
            reason: PASTE_UNREADABLE_REASON,
          },
        ]);
        return;
      }
      discardAttachment(id);
      setValue((current) =>
        mergeAdjacentTextSegments(
          isSegmentsEmpty(current)
            ? [text(words)]
            : [...current, text("\n"), text(words)],
        ),
      );
      setPasteNotice(PASTE_IN_BOX_NOTICE);
      promptAreaRef.current?.focus();
    },
    [attachments, discardAttachment],
  );

  const takeDrop = useCallback(
    (data: DataTransfer | null) => {
      const files = data ? filesOf(data) : [];
      if (files.length === 0) {
        if (canAttach && data?.types.includes("Files")) {
          setRejected((current) => [
            ...current,
            {
              id: newId(),
              name: "Dropped file",
              reason: UNREADABLE_DROP_REASON,
            },
          ]);
        }
        return;
      }
      takeFiles(files);
    },
    [canAttach, takeFiles],
  );
  const takeDropRef = useRef(takeDrop);
  takeDropRef.current = takeDrop;
  const canAttachRef = useRef(canAttach);
  canAttachRef.current = canAttach;

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      handleDragLeave(event);
      takeDrop(event.dataTransfer);
    },
    [handleDragLeave, takeDrop],
  );

  useEffect(() => {
    const area = dropArea?.current;
    if (!area) return;
    const ours = (event: globalThis.DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return false;
      const target = event.target as Node | null;
      return !(target && containerRef.current?.contains(target));
    };
    const over = (event: globalThis.DragEvent) => {
      if (!ours(event) || !event.dataTransfer) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = canAttachRef.current ? "copy" : "none";
    };
    const drop = (event: globalThis.DragEvent) => {
      if (!ours(event)) return;
      event.preventDefault();
      takeDropRef.current(event.dataTransfer);
    };
    area.addEventListener("dragover", over);
    area.addEventListener("drop", drop);
    return () => {
      area.removeEventListener("dragover", over);
      area.removeEventListener("drop", drop);
    };
  }, [dropArea]);

  /**
   * THE DROP THIS COMPOSER CANNOT ACCEPT, CAUGHT ANYWAY — BECAUSE "NOT A DROP TARGET" IS NOT THE
   * SAME THING AS "IGNORES DROPS", AND THE DIFFERENCE IS THE WHOLE APP.
   *
   * An element becomes a drop target only when something calls `preventDefault` on its `dragover`.
   * With no handler at all — which is what `dropZone` used to spread whenever `canAttach` was
   * false — the composer is not a target, `drop` never fires on it, and the browser performs ITS
   * default for a file dropped on a document: it NAVIGATES THE TOP-LEVEL DOCUMENT TO THAT FILE.
   *
   * The comment this replaces called those "drag handlers it would only ignore". Ignoring is the
   * one thing that does not happen. The single-page app unloads and everything held in memory goes
   * with it: the sentence being typed on `/channel/new`, and on a `disabled` channel the entire
   * parked queue — whose own teardown effect in `conversation-view.tsx` never gets to run, because
   * the document is being REPLACED rather than unmounted, so the rows behind those parked messages
   * stay orphaned until the 24-hour sweep. The person sees their raw PNG on a blank page and
   * presses Back.
   *
   * ALWAYS INSTALLED; ONLY THE ACCEPTANCE IS CONDITIONAL. The states that reach here are the three
   * the `channelId` docblock names — `/channel/new`, the home screen, the onboarding poster — plus
   * every channel whose composer is `disabled`.
   *
   * THE APP-WIDE GUARD NOW EXISTS, AND THIS IS STILL NOT REDUNDANT. `useUnclaimedDropGuard` in
   * `routes/__root.tsx` refuses any drop nobody claimed, which covers the transcript, the sidebar,
   * the page margin and the onboarding poster's `pointer-events-none` composer — every surface a
   * leaf could never reach. It deliberately stands down the moment an event is already
   * `defaultPrevented`, because that is the browser's own signal that something in the tree owns
   * the drop. So the two do not fight, and they do different jobs: the root one can only refuse
   * silently, since it has no idea what the person was aiming at. This one KNOWS, and names the
   * file and the reason in `RejectedFiles`. Deleting it would turn a sentence into silence on the
   * one surface people actually aim files at.
   */
  const refuseDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    /*
     * `dropEffect = "none"` SO THE CURSOR TELLS THE TRUTH BEFORE THE PERSON LETS GO.
     *
     * `preventDefault` alone leaves the effect at its default, which draws the same copy-badge
     * cursor the working composer draws — so the guard would advertise an acceptance it is about
     * to refuse, and the refusal would then read as a bug rather than as an answer. "none" draws
     * the no-entry cursor and changes nothing else: the element is still a drop target, `drop`
     * still fires on it, and the browser still never gets the file.
     */
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "none";
    }
  }, []);

  const refuseDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      takeDrop(event.dataTransfer ?? null);
    },
    [takeDrop],
  );

  const handlePickedFiles = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const picked = Array.from(event.target.files ?? []);
      // Emptied so that picking the same file again still fires a change event: a file refused by
      // the screen above is a file somebody may well pick a second time by mistake, and an input
      // still holding it would silently do nothing.
      event.target.value = "";
      void stageFiles(picked);
    },
    [stageFiles],
  );
  const localFileInputRef = useRef<HTMLInputElement>(null);

  /**
   * PromptArea already draws an attachment strip, so these map onto its props rather than adding a
   * second one. An upload in flight has no preview to show — its placeholder source is an empty
   * string until `onUpload` answers — which is what `loading` covers.
   *
   * SPLIT ON WHAT THE FILE IS, NOT ON WHAT THE BROWSER CALLED IT — the same correction the send
   * path (`toAttachmentPart` in `channel-chat.tsx`) and the parked tiles (`parkedTiles` in
   * `chat-transcript.tsx`) already made, through the same shared `attachmentModality`.
   *
   * `attachment.type` is the SDK's modality, and the SDK derives it from `file.type`: the
   * browser's guess from a file extension, made before anything read a byte. A screenshot dragged
   * out of an app that names it `application/octet-stream` was drawn here as a grey file card and
   * then turned into a thumbnail the instant it was parked or sent — the same file, three
   * surfaces, two answers, and the tile visibly changing shape at the moment of sending. The other
   * direction is worse: a text file the browser calls `image/png` was handed to an `<img>` that
   * can never render it, which is a broken-image icon where a filename should be.
   *
   * ONLY A `url` SOURCE'S `mimeType` IS EVIDENCE, which is why the narrowing below is not
   * defensive noise. A `data` source's `mimeType` is `file.type` — the very claim being refused,
   * wearing the name of an answer — and only a `url` source has been past the server, which sniffs
   * the bytes. `attachmentModality` falls back to the declared type when there is nothing
   * corroborated, so an attachment still uploading is drawn exactly as it used to be and settles
   * onto the truth when the server answers. That settle is the one visible cost: a mislabelled
   * screenshot spends its upload as a file card. The alternative is holding every tile back until
   * the answer, which would make every ordinary attachment feel slower to spare a rare one a
   * flicker.
   */
  const images = useMemo(
    () =>
      staged
        .filter((attachment) => stagedModality(attachment) === "image")
        .map((attachment) => ({
          id: attachment.id,
          url: attachment.source.value,
          alt: attachment.filename,
          loading: attachment.status === "uploading",
        })),
    [staged],
  );

  /**
   * NO `type` HERE, BECAUSE NOTHING HAS EVER READ ONE. This carried
   * `type: attachment.source.mimeType`, `StagedFile` (`attachment-strip.tsx`) declares no such
   * field, and `AttachmentStrip` draws the same `IconFile` for every file whatever its type. It
   * survived because the array is a variable rather than a fresh object literal at the JSX site, so
   * TypeScript's excess-property check — the thing that would have caught it — never ran.
   *
   * Deleted rather than adopted. Adding `type` to `StagedFile` and drawing a per-format label off
   * it is a real improvement and a deliberately separate one: it is a design change to the tile,
   * not the removal of a line that pretends to feed something.
   *
   * The complement of `images` above, and it has to be read as one: whatever is not an image is a
   * card, so both halves must ask the same question of the same field or an attachment lands in
   * both strips or in neither.
   */
  const files = useMemo(
    () =>
      staged
        .filter((attachment) => stagedModality(attachment) !== "image")
        .map((attachment) => ({
          id: attachment.id,
          name: attachment.filename ?? "Attachment",
          size: attachment.size,
          loading: attachment.status === "uploading",
          mayTruncate:
            !readsWhole &&
            attachment.status !== "uploading" &&
            attachment.size !== undefined &&
            mayBeTruncatedForModel(attachment.size),
          pasted: isPastedText(attachment),
        })),
    [staged, readsWhole],
  );

  const isBusy = pending || isSubmitting;
  const triggers = useMemo(
    () => buildTriggers({ agents, commands, onCommandsOpen, commandsLoading }),
    [agents, commands, onCommandsOpen, commandsLoading],
  );
  const draft = useMemo(() => toDraft(value, staged), [staged, value]);
  /*
   * ONE LINE, THEN TWO ROWS (CEO, 16/11). At rest the controls sit on the message's own line, to
   * its left, and send to its right. Once the text needs a second line the box opens: the text takes
   * the whole width and the controls drop under it, so the conversation moves up rather than the
   * text being squeezed. It stays open until the draft is empty again (sent or cleared): closing it
   * as soon as the wider text fits on one line would make it flip back and forth while typing.
   */
  const inputBoxRef = useRef<HTMLDivElement>(null);
  const [grown, setGrown] = useState(false);
  useLayoutEffect(() => {
    const box = inputBoxRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      if (box.getBoundingClientRect().height > ONE_LINE_INPUT_PX)
        setGrown(true);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (draft.isEmpty) setGrown(false);
  }, [draft.isEmpty]);
  const handleLocalPickedFiles = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const picked = Array.from(event.target.files ?? []);
      event.target.value = "";
      if (picked.length > 0) void stageFiles(picked);
    },
    [stageFiles],
  );

  /**
   * MORE FILES ON THIS STRIP THAN ONE MESSAGE MAY CARRY — a state the screening is supposed to make
   * unreachable, and does not.
   *
   * HOW THE STRIP GETS HERE. `sending` hides an outgoing message's attachments from `staged`, and
   * `stagedCount` resyncs off `staged`, so while a send is out the client-side count reads zero and
   * a second full batch is accepted behind the first. That is deliberate and right for a send that
   * lands: those files belong to the message that went, not to the one being built now. It is only
   * wrong when the send FAILS, because the `finally` then hands the first batch back — onto a strip
   * that has since filled up — and one draft is holding two messages' worth of files.
   *
   * WHY THE CAP AND NOT `canSendDraft`. That function asks about upload status and emptiness, which
   * are facts about each attachment; this is a fact about the draft as a whole, and it belongs
   * beside the other thing the composer knows and the draft model does not — see `stageFiles`,
   * which screens against the same number.
   *
   * NOTHING IS DROPPED TO RESOLVE IT, and that is the whole reason this is a gate rather than a
   * slice. Trimming the strip back to the cap would delete files somebody picked, on a path they
   * did not ask for, with the rows behind them released behind their back — which is verbatim the
   * failure every other release in this file exists to avoid. So every chip stays, every one is
   * removable by hand, and Send says no with a sentence naming the limit until it is.
   */
  const tooManyStaged = overCap(draft);

  const handleChange = useCallback(
    (next: Segment[]) => {
      const { segments, actions } = applyCommandChips(
        enforceSingleAgent(next),
        commands,
      );
      /*
       * COMMITTED NOW, NOT "SOON" (#224).
       *
       * PromptArea compares its `value` prop with its own latest segments in a passive effect and,
       * when they differ, redraws the editor from the prop and puts the caret back. When React let
       * that effect run after the next key had already arrived, the prop was one keystroke old: the
       * redraw dropped the newest letter and left the caret one place behind, so the following
       * letters landed in front of the previous one ("subindoo", "meib"). `flushSync` renders and
       * flushes that effect before this handler returns, so the editor never sees a stale prop.
       */
      flushSync(() => setValue(segments));
      // Run after the commit so an action that navigates or opens a panel is not fighting the
      // editor's own state update for the same tick.
      for (const action of actions) {
        action();
      }
    },
    [commands],
  );

  /**
   * The single submit path for Enter, the send button, and the form.
   *
   * `submitInFlight` is a ref rather than `isSubmitting` because a second Enter can land before
   * React has re-rendered with the new state, which would send the message twice.
   */
  const submitDraft = useCallback(
    async (segments: Segment[]) => {
      // `canSendDraft` rather than `isEmpty`: a screenshot with no words is a message, and an
      // upload still in flight is not one yet, whatever is typed alongside it.
      //
      // `overCap` is asked here as well as at the button, and not only there: Enter reaches this
      // function through prompt-area's own `onSubmit`, which has never looked at `canSend`. A gate
      // drawn on the button alone would refuse the press and accept the keystroke.
      const submitted = toDraft(segments, staged);
      if (
        (!canSendDraft(submitted) && localFiles.length === 0) ||
        overCap(submitted) ||
        disabled ||
        dictation.session.getSnapshot().phase !== "idle"
      ) {
        return;
      }

      // Before anything is cleared or parked: a held send keeps every word where it was typed.
      if (onSendHeld) {
        onSendHeld();
        return;
      }

      if (localFiles.length && onAttachFiles) {
        if (submitInFlight.current) return;
        submitInFlight.current = true;
        setIsSubmitting(true);
        setLocalError(null);
        try {
          await onAttachFiles(
            localFiles.map((item) => item.file),
            submitted.text,
            submitted.agentId ?? undefined,
          );
        } catch (error) {
          setLocalError(
            error instanceof Error
              ? error.message
              : "Couldn't attach that file.",
          );
        } finally {
          submitInFlight.current = false;
          setIsSubmitting(false);
        }
        return;
      }

      /*
       * A TURN IS IN FLIGHT, AND THIS IS THE FORK THE WHOLE AFFORDANCE HANGS ON.
       *
       * With somewhere to park it the message goes there and the box empties, so the person sees
       * their words land. Without, we are back to refusing, which is what every caller that does
       * not queue still gets.
       *
       * It returns before `submitInFlight` and `isSubmitting` are touched on purpose. Those guard
       * one send from starting twice; a send here is held open for the length of the whole run, so
       * borrowing them for a parked message would let the first turn lock out every correction
       * typed while it worked — the exact thing this exists to allow.
       */
      if (isBusy) {
        if (!onQueue) {
          return;
        }
        // The stored draft goes now, not on the next commit: a send can move the screen to another
        // composer before this one renders again, and that one must not find the sent words.
        saveDraft(channelId, []);
        setValue([]);
        dismissRejections();
        // Taken off the composer as the message is parked, so the strip empties with the words
        // rather than leaving the files looking like they are still to be sent. Only these —
        // `consumeAttachments()` takes every `ready` attachment, including ones a send already
        // in flight is riding, and that send's own `finally` still needs them to hand back if it
        // fails. `submitted.attachments` is `staged`, which already excludes those.
        //
        // Released BEFORE the chips go, and this order is not cosmetic: the parked message owns
        // these rows now and will send them later, so the reconciler must be told before it sees
        // the chips disappear — otherwise it reads a queued message's attachments as abandoned and
        // deletes the rows out from under it.
        releaseStagedRows(submitted.attachments);
        for (const attachment of submitted.attachments) {
          removeAttachment(attachment.id);
        }
        onQueue(submitted);
        return;
      }

      if (submitInFlight.current || !onSubmit) {
        return;
      }

      submitInFlight.current = true;
      setIsSubmitting(true);
      // Clear optimistically; restore if the send fails before becoming a message.
      saveDraft(channelId, []);
      setValue([]);
      /*
       * The refusals go with them, and do NOT come back if the send fails. They are about files
       * that never made it onto this message, so the words being restored has nothing to do with
       * them; putting them back would be an old complaint reappearing next to a new attempt.
       */
      dismissRejections();
      // The strip is cleared optimistically too, but by hiding rather than by consuming: these
      // ids leave the composer now, so nothing on screen can send them a second time, and the
      // `finally` below is what decides whether they come back.
      const riding = submitted.attachments.map((attachment) => attachment.id);
      setSending(riding);
      try {
        await onSubmit(submitted);
        /*
         * A SEND THAT BECAME A MESSAGE LEAVES AN EMPTY BOX (#559). The optimistic clear above goes
         * through the `value` prop, which PromptArea reads in a passive effect; a send that landed
         * before that effect ran kept the words on screen over a message that was already gone. The
         * editor is cleared here, once the send is a message. A failed send never reaches this line:
         * its words are handed back by the catch below, which is the retry the screen promises.
         */
        promptAreaRef.current?.clear();
        // Only once the send has become a message, and only the ones that rode on it —
        // `consumeAttachments()` would also swallow anything attached while the run was in
        // flight, which belongs to the next message and has never been sent.
        //
        // Released first, for the reason the queue branch above gives: the message carries these
        // rows now, and a reconciler that saw the chips go without being told would delete
        // attachments that have just been sent.
        releaseStagedRows(submitted.attachments);
        for (const id of riding) {
          removeAttachment(id);
        }
      } catch (error) {
        /*
         * A SEND THAT RACED A TURN THE SCREEN COULD NOT SEE YET IS PARKED, NOT HANDED BACK.
         *
         * The composer decides "send now" from a render; the agent can start a turn between that
         * render and this call, and `say` refuses with `StillWorkingError` for exactly that gap.
         * Handing the words back made the person watch their message leave and come back with
         * nothing said, in a conversation that HAS a queue. Here the queue is the honest answer:
         * the message is parked with the attachments it was carrying and runs when the turn ends.
         */
        if (error instanceof StillWorkingError && onQueue) {
          releaseStagedRows(submitted.attachments);
          for (const attachment of submitted.attachments) {
            removeAttachment(attachment.id);
          }
          onQueue(submitted);
          return;
        }
        /*
         * THE WORDS COME BACK IN FRONT OF WHATEVER ARRIVED WHILE THE SEND WAS OUT, NOT OVER IT.
         *
         * The editor is never disabled mid-turn, and that is deliberate — it is how a correction
         * gets typed at a Bot that is already working. So by the time a send fails the box may well
         * hold something newer than the message that failed. `setValue(segments)` wrote straight
         * over it: the failed message came back and the sentence typed after it was gone, with
         * nothing said about either. Both are somebody's words, so neither may be dropped; the
         * restored ones go ahead of the newer ones and the person edits the join.
         */
        setValue((current) => {
          // An attachment-only message has no words to restore, and putting an empty segment list
          // back would clear a box somebody has since typed into.
          if (isSegmentsEmpty(segments)) {
            return current;
          }
          if (isSegmentsEmpty(current)) {
            return segments;
          }
          return mergeAdjacentTextSegments([
            ...segments,
            text(" "),
            ...current,
          ]);
        });
        /*
         * NOT RETHROWN, AND THE RETHROW THIS REPLACES REACHED NOTHING.
         *
         * `submitDraft` has exactly two callers: `handleFormSubmit`, which does
         * `void submitDraft(value)`, and PromptArea's `onSubmit`, which calls it and ignores the
         * promise. Neither awaits and neither catches, so every failed send became an unhandled
         * rejection — and in this repository's test runner, a failure attributed to whichever test
         * happened to be running when it surfaced, which is why two composer suites carry notes
         * saying a failed send could not be driven from them at all.
         *
         * Nothing is hidden by stopping. The caller is the half that knows what went wrong and it
         * already reports it: `conversation-view.tsx` shows a failed turn through its own notice,
         * and its drain path catches this same rejection under a comment saying the composer's
         * throw exists only so the composer can put the words back. Putting the words back is what
         * this catch does, so there is nothing left for the throw to carry.
         */
      } finally {
        // Handed back to the composer either way: on success they are already gone from the
        // hook's own state, and on failure this is what puts the chips back beside the restored
        // words rather than leaving somebody to re-pick files that are still staged server-side.
        setSending([]);
        submitInFlight.current = false;
        setIsSubmitting(false);
        // Asked for here, performed in the effect below, which runs after the commit that clears
        // `isSubmitting` and so after the render the caret would otherwise be placed against.
        wantsFocus.current = true;
      }
    },
    [
      channelId,
      disabled,
      dictation.session,
      dismissRejections,
      isBusy,
      localFiles,
      onAttachFiles,
      onQueue,
      onSendHeld,
      onSubmit,
      releaseStagedRows,
      removeAttachment,
      staged,
    ],
  );

  // Submit after the transcript has been committed to the latest draft. The ref is consumed
  // before invoking the normal send path, so rerenders and StrictMode cannot submit twice.
  useEffect(() => {
    if (!sendDictatedDraft.current) return;
    sendDictatedDraft.current = false;
    void submitDraft(value);
  }, [value, submitDraft]);

  const wasDictating = useRef(false);
  /**
   * Put the caret back the moment the composer can accept it again.
   *
   * Keyed off the editor becoming interactive rather than off the send resolving, so it survives
   * whatever the parent does with `pending` in between — and it runs after the commit, which is the
   * only point at which the element is enabled and focusable.
   *
   * Two different debts, and only one of them recurs. A finished send owes the caret back every
   * time. `autoFocus` owes it exactly once, at the start: it used to be re-owed on every
   * disabled/busy transition, so every completed turn stole the caret back from wherever the person
   * had moved it, and a composer that had never been sent from would grab focus mid-conversation.
   */
  useEffect(() => {
    if (wasDictating.current && !dictation.busy) wantsFocus.current = true;
    wasDictating.current = dictation.busy;
    /*
     * To: was emptied and then answered again. That is a choice the person just made, so the
     * caret belongs back in the message they kept — the one-time `autoFocus` was spent when this
     * page opened with a default Bot already in the field.
     */
    const answered = autoFocus && !wasAutoFocus.current;
    wasAutoFocus.current = autoFocus;
    if (answered) wantsFocus.current = true;
    if (disabled || isBusy || dictation.busy) {
      return;
    }
    const owed = wantsFocus.current || (autoFocus && !claimedAutoFocus.current);
    if (!owed) {
      return;
    }
    wantsFocus.current = false;
    claimedAutoFocus.current = true;
    promptAreaRef.current?.focus();
  }, [autoFocus, disabled, isBusy, dictation.busy]);

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitDraft(value);
  };

  /**
   * There is a turn in flight and somewhere to park what is being typed.
   *
   * Not the same question as "is anything typed" — an empty composer mid-turn can queue nothing,
   * and the button it wants is Stop.
   */
  const canQueue = Boolean(onQueue) && isBusy && !disabled;
  /**
   * There is a message here to send or to park.
   *
   * `canSendDraft` rather than a local "is anything typed": it is the half of this answer that
   * knows about attachments — an image on its own is a message, and one still uploading is not
   * one yet. Both buttons read it, so Send and Queue can never disagree about whether there is
   * anything to do.
   */
  const sendable =
    (canSendDraft(draft) || localFiles.length > 0) && !tooManyStaged;
  /** Something to send, mid-turn, with a queue to put it in. */
  const parking = canQueue && sendable;
  const canSend =
    !disabled && !dictation.busy && sendable && (!isBusy || canQueue);
  const canSendRecording =
    !disabled &&
    !tooManyStaged &&
    !draft.attachments.some(
      (attachment) => attachment.status === "uploading",
    ) &&
    (!isBusy || canQueue) &&
    Boolean(onSubmit || onQueue);
  /**
   * Stop is available only once there is a run for it to reach, and it gives way to Send the moment
   * there is something typed to park.
   *
   * `stoppable` rather than `pending`, because a turn is in flight before its run is, and a button
   * that cannot do the thing it names is worse than no button at all.
   *
   * One button, so one of the two has to yield. Send wins because the correction is the thing that
   * cannot wait: park it and the box empties, which brings Stop straight back — so stopping is
   * never more than one press away, and the press before it is the one that saves the sentence.
   * Showing both would be honest and would also put two round buttons in a row on a compact
   * composer that has room for one.
   */
  /**
   * STOP AND SEND ARE TWO BUTTONS (design system, 20/11). Stop — a square on the secondary fill — comes
   * first whenever there is a run for it to reach, and Send stays beside it: shut while the box is
   * empty, and "Send to the queue" the moment there is something to park. Stopping is never more
   * than one press away, and a correction typed mid-answer no longer has to take Stop's place to be
   * sent. (It used to: one round button, because the compact composer had room for one. The 32px
   * controls row has room for both.)
   */
  const canStop = Boolean(onStop) && (stoppable ?? pending);
  /**
   * The same arrow either way, because it is the same gesture, but a screen reader is told which of
   * the two it is about to do. "Send" on a button that will not send for another minute is a small
   * lie told to exactly the people who cannot see the queue it lands in.
   */
  const sendLabel = parking ? t("Queue message") : t("Send message");
  const callAction =
    draft.isEmpty && draft.attachments.length === 0 ? voiceCall : undefined;
  const actionClassName = cn("rounded-full p-0", "size-8 self-end");
  const stopButton = canStop ? (
    <Button
      aria-label={t("Stop the agent")}
      className={actionClassName}
      data-slot="composer-stop"
      data-testid="composer-stop"
      onClick={onStop}
      size="icon"
      title={t("Stop the agent")}
      type="button"
      variant="secondary"
    >
      <IconPlayerStopFilled className="size-3.5" />
    </Button>
  ) : null;
  const sendButton = (
    <Button
      aria-label={sendLabel}
      className={actionClassName}
      data-slot="composer-send"
      disabled={!canSend}
      size="icon"
      title={parking ? t("Send to the queue") : undefined}
      type="submit"
    >
      <IconArrowUp className="size-4" />
    </Button>
  );
  const primaryAction = canStop ? (
    <>
      {stopButton}
      {sendButton}
    </>
  ) : callAction ? (
    <Button
      aria-label={callAction.active ? "Show voice call" : "Start voice call"}
      title={
        callAction.supported
          ? callAction.active
            ? "Show voice call"
            : "Call this agent"
          : "Voice calls need a microphone and a secure (HTTPS) connection"
      }
      className={actionClassName}
      disabled={disabled || dictation.busy || !callAction.supported}
      onClick={callAction.onStart}
      size="icon"
      type="button"
    >
      <IconWaveform className="size-4" />
    </Button>
  ) : (
    sendButton
  );

  /**
   * EVERY COMPOSER IS A DROP TARGET. What changes with `canAttach` is what happens to the file,
   * never whether the browser gets to keep it — see `refuseDragOver` above for what an
   * uninstalled `dragover` handler actually does to this app.
   *
   * SPREAD ON THE CONTAINER, NOT ON THE FORM, AND THE DIFFERENCE IS A REAL GAP THAT WAS OPEN. The
   * refusal strip renders ABOVE the form — `RejectedFiles` is a sibling, moved there so the reasons
   * sit next to the drop that caused them rather than below the box — so with the handlers on the
   * form, a file let go over a refusal was let go over nothing. The most likely second drop in the
   * whole app lands exactly there: somebody drops two files, reads why the first was refused, and
   * aims the retry at the sentence they are reading.
   *
   * The container is also the element `containerRef` is on, which is the boundary our own paste
   * listener already uses to decide whether a paste is ours. One element now answers both
   * questions, so "inside this composer" means the same thing for a file that arrives by clipboard
   * and for one that arrives by hand.
   *
   * No `onDragLeave` on the refusing branch, and that is not an omission: `handleDragLeave` only
   * puts the hook's `dragOver` flag back down, and the branch that never raises it has nothing to
   * put down. (Nothing renders that flag today — see `handleDrop` above, which says why the call
   * is kept anyway.)
   */
  const dropZone = canAttach
    ? {
        onDragLeave: handleDragLeave,
        onDragOver: handleDragOver,
        onDrop: handleDrop,
      }
    : {
        onDragOver: refuseDragOver,
        onDrop: refuseDrop,
      };

  /**
   * Rendered only with a channel behind it: without one there is nothing to upload to, and a file
   * dialog that leads nowhere is worse than no button.
   *
   * `FILE_PICKER_ACCEPT` RATHER THAN `attachmentsConfig?.accept`, WHICH THESE TWO NO LONGER SHARE.
   * The config's `accept` is a GATE the SDK enforces on every file we hand it, and it is a wildcard
   * now for the reason set out on `attachmentsConfigFor` — a second, stricter, machine-worded gate
   * behind `screenPickedFiles` refused the very files that screen exists to pass. A dialog filter is
   * a HINT: it greys files out, refuses nothing, and drag and paste never meet it. Spending one
   * string on both meant the honest widening of the gate would have widened the hint to "any file",
   * which helps nobody. Two names, two jobs.
   */
  const filePicker = attachmentsEnabled ? (
    <input
      accept={FILE_PICKER_ACCEPT}
      /*
       * THE FIELD THE CLIP OPENS NEEDS ITS OWN NAME (#119). It is visually hidden, so the browser
       * gives it no label and a screen reader reached a file field called nothing — the visible
       * button beside it had one, and the field it opens did not. The same sentence is used for
       * both, so the control and its field are announced alike.
       */
      aria-label={t("Attach a file")}
      className="sr-only"
      // The input the `+` button clicks, shut along with it: a `click()` on a disabled input opens
      // no dialog, so the door is closed even to a caller that reaches past the button for the ref.
      disabled={disabled}
      multiple
      onChange={handlePickedFiles}
      ref={fileInputRef}
      type="file"
    />
  ) : null;
  const localFilePicker =
    !attachmentsEnabled && onAttachFiles ? (
      <input
        accept={FILE_PICKER_ACCEPT}
        /* The same field, for the composer without a channel behind it; see `filePicker` (#119). */
        aria-label={t("Attach a file")}
        className="sr-only"
        disabled={disabled}
        multiple
        onChange={handleLocalPickedFiles}
        ref={localFileInputRef}
        type="file"
      />
    ) : null;
  const localStrip = (
    <>
      <AttachmentStrip
        images={localFiles
          .filter(({ file }) => classifyAttachment(file.type) === "image")
          .map(({ id, file, url }) => ({
            id,
            url,
            alt: file.name,
            loading: false,
          }))}
        files={localFiles
          .filter(({ file }) => classifyAttachment(file.type) !== "image")
          .map(({ id, file }) => ({
            id,
            name: file.name,
            size: file.size,
            loading: false,
          }))}
        onRemove={(id) => {
          const removed = localFilesRef.current.find((item) => item.id === id);
          if (removed) URL.revokeObjectURL(removed.url);
          localFilesRef.current = localFilesRef.current.filter(
            (item) => item.id !== id,
          );
          setLocalFiles(localFilesRef.current);
          setLocalError(null);
        }}
      />
      {localError ? (
        <p role="alert" className="pb-2 text-destructive text-sm">
          {localError}{" "}
          <button
            type="button"
            onClick={() => void submitDraft(value)}
            className="underline"
          >
            {t("Retry upload")}
          </button>
        </p>
      ) : null}
    </>
  );

  /**
   * WHY SEND IS SHUT WITH A FULL STRIP IN FRONT OF IT — drawn wherever the refusals are, because it
   * is the same kind of sentence and answers the same question.
   *
   * NOT DISMISSABLE, unlike `RejectedFiles`. A refusal is news about a file that is already gone,
   * so it is read once and cleared; this is a live description of the strip, and it goes away by
   * removing a chip rather than by being acknowledged. A dismiss would leave a dead Send button
   * with nothing on screen explaining it.
   *
   * `role="status"` and not `alert`: nothing happened at this instant — the person did not just do
   * something refusable — and interrupting a screen reader mid-sentence to describe a button's
   * state is not what an alert is for.
   */
  const tooManyStagedNotice = tooManyStaged ? (
    <p className="pb-2 text-sm text-muted-foreground" role="status">
      {tooManyStagedReason(draft.attachments.length)}
    </p>
  ) : null;

  const narrow = useNarrowScreen();
  const placeholderText = noModel
    ? narrow
      ? t("Connect an AI model")
      : t("Connect an AI model to chat")
    : narrow
      ? (narrowRecipient ?? t("Message"))
      : (recipient ??
        (agents.length === 1
          ? t("Message {{name}}", { name: agents[0]?.name ?? "" })
          : agents.length > 1
            ? t("Message the group")
            : t("Ask anything")));

  /*
   * NOTHING CAN BE SENT WITHOUT A MODEL (#560). The box is replaced, not merely relabelled: a
   * message typed here used to go through and stay unanswered, which is worse than saying why.
   */
  if (noModel)
    return (
      <div
        className={cn("flex flex-col", compact ? undefined : className)}
        data-slot="composer-no-model"
      >
        <p className="rounded-[24px] border border-border bg-card px-4 py-3 text-muted-foreground text-sm">
          {t("Connect an AI account to chat.")}
        </p>
      </div>
    );

  return (
    /*
     * THE WRAPPER EXISTS TO HOLD `containerRef`, AND HOLDING IT IS NOT OPTIONAL. The ref is the
     * boundary our own `document` paste listener asks about — it claims a paste only when the
     * event's target is inside this element — so a branch that never lands the ref has paste
     * dead entirely rather than merely unstyled: every paste into it reads as somebody else's.
     * The ref is typed for a `div`, which is why it cannot simply go on the form.
     *
     * IT IS ALSO A COLUMN NOW, so the refusals can sit ABOVE the composer. Below, they pushed the
     * box the person is reading down the screen as each one arrived, and on the compact composer
     * that box is already pinned to the bottom of the pane — so the reasons appeared in the gap
     * under it, furthest from the drop that caused them.
     */
    // biome-ignore lint/a11y/noStaticElementInteractions: focus is not an interaction; the editable inside takes the caret, and this only notes that it did.
    <div
      className={cn("flex flex-col", compact ? undefined : className)}
      ref={containerRef}
      style={connectionStyle}
      data-connection-mark={connectionMark ? "true" : undefined}
      onFocus={onComposerFocus}
      {...dropZone}
    >
      <RejectedFiles
        onDismiss={dismissRejections}
        onRetry={(entry) => {
          setRejected((current) =>
            current.filter((item) => item.id !== entry.id),
          );
          if (entry.file) void stageFiles([entry.file]);
        }}
        rejected={rejected}
      />
      {tooManyStagedNotice}
      <form
        aria-busy={isBusy}
        data-slot="composer"
        className={cn(
          /*
           * The padding goes on the form rather than on the editor because the editor scrolls
           * internally at COMPACT_MAX_HEIGHT_PX: padding inside that box would scroll away with
           * the text, so the first visible line would touch the top edge on a long message.
           *
           * A column: the attachment strip across the top, the message box under it, and the
           * controls row at the bottom.
           *
           * LOW AT REST (CEO, 13/11): one line of text over one row of 28px controls (32px on a
           * phone, for the thumb), 11px from the border to the text and 4px under the controls.
           *
           * A LITTLE TALLER (CEO, 22/11, #440): `py-1` made the resting box 42px (32px of controls
           * + 8px of padding + 2px of border), which read as slightly pinched beside the 32px discs.
           * `py-[7px]` puts it at 48px, where the 24px radius is exactly half the height, so the
           * ends close as a pill.
           */
          "flex flex-col rounded-[24px] border border-border bg-card px-2 py-[7px] shadow-sm",
          compact ? className : undefined,
        )}
        onSubmit={handleFormSubmit}
      >
        <DictationSurface dictation={dictation} canSend={canSendRecording}>
          {filePicker}
          {localFilePicker}
          {localStrip}
          {pasteNotice ? (
            <span className="sr-only" role="status">
              {pasteNotice}
            </span>
          ) : null}
          {projectChannel ? (
            <ConversationProjectChipMobile
              channelId={projectChannel}
              disabled={disabled}
            />
          ) : null}
          <AttachmentStrip
            files={files}
            images={images}
            onEdit={(id) => void editPastedText(id)}
            onRemove={discardAttachment}
          />
          {quoted ? <div data-slot="composer-quoted">{quoted}</div> : null}
          {/*
           * ONE LINE AT REST, TWO ROWS ONCE THE TEXT WRAPS (CEO, 16/11; was always two rows, 13/11).
           *
           * A grid, not two layouts: the editor never moves in the DOM, so switching rows keeps its
           * focus, caret and IME state. At rest the areas are `left input right`; once `grown`, the
           * input spans the first row and the controls take the second, so a long message gets the
           * whole width instead of being squeezed between buttons (the reason for 13/11's column).
           */}
          <div
            className={cn(
              "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1",
              grown
                ? "[grid-template-areas:'input_input_input''left_._right']"
                : "[grid-template-areas:'left_input_right']",
            )}
            data-grown={grown ? "true" : undefined}
            data-slot="composer-row"
          >
            <div
              className={cn(
                "min-w-0 [grid-area:input]",
                grown ? "px-2 pt-1.5" : "px-1",
              )}
              data-slot="composer-input"
              ref={inputBoxRef}
            >
              <PromptArea
                aria-label={t("Message")}
                className={cn(
                  "w-full border-0 bg-transparent p-0 text-sm shadow-none",
                  editorClassName,
                )}
                disabled={disabled}
                maxHeight={compact ? COMPACT_MAX_HEIGHT_PX : MAX_HEIGHT_PX}
                minHeight={COMPACT_MIN_HEIGHT_PX}
                onChange={handleChange}
                onImagePaste={stagePastedImage}
                onSubmit={submitDraft}
                placeholder={placeholderText}
                ref={promptAreaRef}
                triggers={triggers}
                value={value}
              />
            </div>
            {/*
             * ONE ROW OF CONTROLS: attach and the secondary controls on the left, the microphone and
             * send on the right. The model is never here: it is at the right end of the
             * conversation's header (CEO, 13/11). `items-center` because nothing here grows any more.
             * Below `sm` the secondary controls fold into one "+", leaving clip, microphone and send.
             */}
            <div className="flex min-w-0 shrink items-center gap-1 [grid-area:left]">
              {attachmentsEnabled || onAttachFiles ? (
                <Button
                  aria-label={t("Attach a file")}
                  className={BAR_ICON_BUTTON}
                  data-slot="composer-attach"
                  disabled={disabled}
                  onClick={() =>
                    (attachmentsEnabled
                      ? fileInputRef
                      : localFileInputRef
                    ).current?.click()
                  }
                  size="icon"
                  title={t("Attach a file")}
                  type="button"
                  variant="ghost"
                >
                  <IconPaperclip aria-hidden className="size-5" stroke={1.5} />
                </Button>
              ) : (
                <Button
                  aria-label={t("More message options unavailable")}
                  className={cn(BAR_ICON_BUTTON, "disabled:opacity-100")}
                  disabled
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <IconPaperclip aria-hidden className="size-5" stroke={1.5} />
                </Button>
              )}
              <div className="hidden items-center gap-1 sm:flex">
                {channelId ? (
                  <ConversationGoal channelId={channelId} disabled={disabled} />
                ) : previewGoal ? (
                  <GoalChip
                    goal={previewGoal.value}
                    onSave={previewGoal.onSave}
                    disabled={disabled}
                  />
                ) : null}
                <PermissionsLink approvals={approvals} />
                {projectChannel ? (
                  <ConversationProject
                    agentName={projectAgentName}
                    channelId={projectChannel}
                    disabled={disabled}
                  />
                ) : null}
              </div>
              <div className="sm:hidden">
                <MoreMenu disabled={disabled}>
                  {channelId ? (
                    <ConversationGoal
                      bare
                      channelId={channelId}
                      disabled={disabled}
                    />
                  ) : previewGoal ? (
                    <GoalChip
                      goal={previewGoal.value}
                      onSave={previewGoal.onSave}
                      disabled={disabled}
                      bare
                    />
                  ) : null}
                  <PermissionsLink approvals={approvals} bare />
                  {projectChannel ? (
                    <ConversationProject
                      agentName={projectAgentName}
                      bare
                      channelId={projectChannel}
                      disabled={disabled}
                    />
                  ) : null}
                </MoreMenu>
              </div>
              {routine ? <RoutineComposerButton {...routine} /> : null}
            </div>
            <div className="flex shrink-0 items-center gap-1 [grid-area:right]">
              {context ? (
                <ContextMeter {...context} disabled={disabled} />
              ) : null}
              <DictationButton
                dictation={dictation}
                disabled={disabled || voiceCall?.active === true}
              />
              {primaryAction}
            </div>
          </div>
        </DictationSurface>
      </form>
    </div>
  );
});

/**
 * THE SECOND DOOR, SHUT.
 *
 * `processFiles` re-checks `accept` itself with an exact, CASE-SENSITIVE `file.type === filter`
 * comparison, while `classifyAttachment` — the rule the server also applies — normalises first.
 * Left alone, the two gates disagree, and a text file this composer accepted would be refused a
 * second time in the SDK's own machine wording.
 *
 * BOTH HALVES OF THE NORMALISATION, WHICH IS WHY THIS GOES THROUGH `mediaTypeOf` RATHER THAN DOING
 * ITS OWN SPLIT. It used to drop the parameter and leave the case, which closed the
 * `text/plain;charset=utf-8` half of the gap and left the other half open: a type differing from
 * the accept list only in case came back from the split unchanged, so this function decided nothing
 * needed doing and handed the SDK a file it was about to refuse. That case cannot be reproduced
 * with `new File(...)`, which lower-cases `type` per the Blob spec — but this function's whole
 * purpose is the files this app did not build.
 *
 * The new `File` is a handle onto the same bytes, not a copy of them.
 */
function withMediaTypeOnly(file: File): File {
  const mediaType = mediaTypeOf(file.type);
  if (mediaType === file.type) {
    return file;
  }
  return keepPastedText(
    file,
    new File([file], file.name, {
      lastModified: file.lastModified,
      type: mediaType,
    }),
  );
}

/**
 * The files a paste or a drop carries (MDN, DataTransfer): its file items, or its `files` list when
 * a browser offers a file there and not as an item. Every way of adding files reads them here.
 */
function filesOf(data: DataTransfer): File[] {
  const items = Array.from(data.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
  return items.length > 0 ? items : Array.from(data.files ?? []);
}
