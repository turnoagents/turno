import type { Message } from "@ag-ui/core";
import type { Attachment } from "@copilotkit/react-core/v2";
import type { DeliveredFilePart } from "@openbot/shared/delivered-file";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useBotLook } from "@/components/agents/bot-look";
import {
  ChatTranscript,
  type NewerMessages,
  skillLabels,
} from "@/components/channels/chat-transcript";
import {
  type AgentOption,
  type CommandOption,
  Composer,
  type ComposerDraft,
  type DroppedAttachments,
  type QueueAction,
  type QueuedMessage,
  reduceQueue,
} from "@/components/channels/composer";
import { StillWorkingError } from "@/components/channels/composer/queue";
import {
  cancelServerQueuedMessage,
  claimServerQueuedMessage,
  confirmServerQueuedMessageSent,
  editServerQueuedMessage,
  enqueueServerMessage,
  fetchServerQueue,
  loadQueue,
  migrateLegacyLocalQueue,
  releaseServerQueuedMessage,
  retryServerQueuedMessage,
  saveQueue,
} from "@/components/channels/composer/queue-store";
import { QueueTray } from "@/components/channels/composer/queue-tray";
import { FullAccessCard } from "@/components/channels/full-access-card";
import { NotifyPrompt } from "@/components/notifications/notify-prompt";
import i18n from "@/i18n";
import { attachmentUrl } from "@/lib/channels/attachments";
import type { ChannelWork } from "@/lib/channels/queries";
import { workingStep } from "@/lib/channels/working-step";
import type { HostFileTarget } from "@/lib/files/host-file";
import type { LearningEvent } from "@/lib/learning/events";
import type { ReactionGroup } from "@/lib/reactions";
import { newId } from "../../lib/new-id";
import type { ContextMeterProps } from "./composer/context-meter";

/** How soon a drain the agent was still too busy for goes again. Nothing is sent while it waits. */
export const STILL_WORKING_RETRY_MS = 500;

const EMPTY_LEARNING_EVENTS: readonly LearningEvent[] = [];
const EMPTY_AGENTS: readonly AgentOption[] = [];

import { IntoConversationHeader } from "./conversation-header-slot";

export function ConversationView({
  messages,
  messageTimes,
  threadId,
  learningEvents = EMPTY_LEARNING_EVENTS,
  focusMessageId,
  lastReadAt,
  hasEarlier = false,
  loadingEarlier = false,
  earlierError = false,
  onLoadEarlier,
  busy = false,
  notice,
  attached,
  quoted,
  agents = EMPTY_AGENTS,
  commands,
  commandsLoading = false,
  onCommandsOpen,
  onComposerFocus,
  channelId,
  projectId,
  onOpenFile,
  onOpenHostFile,
  disabled = false,
  onSendHeld,
  onAttachFiles,
  pending = false,
  autoFocus = false,
  initialValue,
  stopped,
  carryOn,
  onRetry,
  retryText,
  stoppedCode,
  stoppedAccounts,
  stoppedApproval,
  working,
  isWorking,
  workingStartedAt,
  work,
  stoppable,
  readOnly,
  currentUserId = null,
  queueWhileBusy = false,
  interruptOnQueue = false,
  restoring = false,
  fromCache = false,
  newer,
  intro,
  welcome,
  starterSuggestions,
  runStatus,
  modelMenu,
  noModel = false,
  pendingApproval,
  onSubmit,
  onStop,
  voiceCall,
  routine,
  context,
  onReplyTo,
  reactions,
  onReact,
  onMarkUnread,
  markedMessageId,
  actionsPending,
}: {
  messages: readonly Message[];
  /** When the server first saw each message, by id (#490); absent on an older server. */
  messageTimes?: Readonly<Record<string, string>>;
  threadId?: string;
  /** What the conversation's runs taught the Bot, from its own feed. */
  learningEvents?: readonly LearningEvent[];
  /** A message from a search result, to scroll to and mark. */
  focusMessageId?: string;
  /** When this person last read this conversation, for opening at the first unread message (#813). */
  lastReadAt?: string | null;
  /** Older history remains on the server (#610); the transcript asks for it at the top. */
  hasEarlier?: boolean;
  loadingEarlier?: boolean;
  earlierError?: boolean;
  onLoadEarlier?: () => void;
  busy?: boolean;
  /** Shown above the composer. An error, or why this conversation is read-only. */
  notice?: ReactNode;
  /**
   * A drawer on the composer's top edge, for what the next message answers: a little narrower than
   * the composer, and tucked under it, so the two read as one control.
   */
  attached?: ReactNode;
  /** The quote inside the composer, above the typing line (#487 review). */
  quoted?: ReactNode;
  agents?: readonly AgentOption[];
  /**
   * The `/` menu for this Bot's granted skills, supplied by the route that owns grant loading.
   */
  commands?: readonly CommandOption[];
  /** The first skills answer has not come back yet: the `/` menu says it is loading. */
  commandsLoading?: boolean;
  /** The `/` menu was opened: the route may now start reading the skills it deferred. */
  onCommandsOpen?: () => void;
  /** The composer took the caret: the route may start the skills read here (#2513 r4). */
  onComposerFocus?: () => void;
  /**
   * The channel this conversation belongs to, forwarded to the composer so it can upload
   * attachments to it. Omitted by a caller with no channel yet — `/channel/new` creates one on
   * first send — which leaves the composer exactly as it behaved before attachments existed.
   */
  channelId?: string;
  /** The project this conversation belongs to, for "Save as Page" (#798). */
  projectId?: string;
  /** Opens the panel on a file a Bot delivered. Absent leaves the cards as downloads only. */
  onOpenFile?: (file: DeliveredFilePart) => void;
  /** Opens the person's preview of a host file from the work block (#664). */
  onOpenHostFile?: (file: HostFileTarget) => void;
  disabled?: boolean;
  /** Writing is open and sending waits on the caller; forwarded to the composer. */
  onSendHeld?: () => void;
  /** A file picked before the conversation exists; forwarded to the composer. */
  onAttachFiles?: (files: File[], text: string) => Promise<void>;
  /**
   * A turn is in flight: the Bot has been asked something and has not come back yet.
   *
   * It has to mean the TURN and not the run underneath it. A turn that uses the browser is several
   * runs in a row with the agent reporting itself idle between them, and a caller that passes its
   * agent's run status straight through will tell this component the conversation is free in the
   * middle of an answer. `queueWhileBusy` is the part that cannot survive that, because the queue
   * drains on this falling.
   */
  pending?: boolean;
  /** Focus the composer the moment it can take a caret; forwarded to the composer. */
  autoFocus?: boolean;
  /** Words the box starts with, read once when it mounts; forwarded to the composer. */
  initialValue?: string;
  /** Why the last turn ended without an answer. Drawn at the end of the transcript, not here. */
  stopped?: string;
  /**
   * What Carry on says for the person, for a turn that was cut off part way: a button beside
   * `stopped`. Sent as a message from the composer is, so one pressed while a turn is in flight is
   * parked, drawn as queued, and sent once that turn is over.
   */
  carryOn?: string;
  /**
   * Send the turn's last request again, drawn beside a model refusal (#720). The callback comes
   * from the screen because the request is the last message the person sent, not a fixed sentence.
   */
  onRetry?: () => void;
  /** The request Retry sends, so the composer can drop its restored copy when it is the same (#720). */
  retryText?: string;
  stoppedCode?: string;
  stoppedAccounts?: boolean;
  /** The conversation the agent waits on for an approval, drawn as a link in the stopped line. */
  stoppedApproval?: { channelId: string; name: string };
  /** Drawn in the composer's place when the conversation cannot be written in, such as a customer's. */
  readOnly?: ReactNode;
  /** Work the conversation waits on that is not this tab's run. Drawn at the end of the transcript. */
  working?: ReactNode;
  /** The quoted reply this conversation's composer holds (#474), and the way to set it. */
  onReplyTo?: (quoted: { messageId: string; text: string }) => void;
  /** The emoji on the conversation's messages, by message id (#474). */
  reactions?: ReadonlyMap<string, readonly ReactionGroup[]>;
  /** Put or take back one emoji. Absent, the picker is not drawn. */
  onReact?: (messageId: string, emoji: string) => void;
  /** Mark the conversation unread from a message. Absent, that item is not drawn. */
  onMarkUnread?: (messageId: string) => void;
  /** The message whose "mark unread" was just accepted, so its menu can say so (#474 review). */
  markedMessageId?: string | null;
  /** A message action is in flight, so the controls draw disabled (#474 review). */
  actionsPending?: boolean;
  /**
   * Something is actually running, as opposed to merely holding the queue (#465).
   *
   * The composer draws its "… is working" line from this. It used to draw it from `pending`, which
   * carries `agent.isRunning` — true for the whole replay of a thread's history, so every open said
   * its agent was working with nothing in flight. Defaults to `pending`, which is the right answer
   * for a caller with no gap between the two.
   */
  isWorking?: boolean;
  /**
   * When the turn in flight started, for the working band's clock (#454). Null when only a server
   * knows — a turn followed from another device — and the band hides the time instead of inventing
   * one.
   */
  workingStartedAt?: number | null;
  /**
   * What the server says this conversation waits on: a Bot it asked, a routine (#473). Drawn as the
   * same working line, at the end of the conversation, never in the composer.
   */
  work?: readonly ChannelWork[];
  /**
   * There is a run for Stop to abort, which is a narrower fact than `pending` and is the honest one
   * to draw a Stop button from. Defaults to `pending` for a caller with no gap between the two.
   */
  stoppable?: boolean;
  /**
   * Let somebody type at a Bot that is already working, and run what they typed when it finishes.
   *
   * Off by default, and asked for rather than assumed, because it is only true of a conversation
   * that will still be here when the turn ends. The compose screen creates the channel on send and
   * navigates away; a message parked there would go down with the unmount, and a message that
   * silently disappears is a worse answer than a send button that will not go.
   *
   * The other place somebody talks to a Bot, the direct `/bot` chat, does not get this either, and
   * not by a decision made here: that screen draws the chat library's own transcript rather than this composer,
   * so there is nothing on it for this flag to reach. Giving it the same affordance means either
   * moving it onto this composer or asking for it upstream, and neither is a queue.
   */
  /** Signed-in user id, used to scope Edit/Remove and client-side claim to own queued items. */
  currentUserId?: string | null;
  queueWhileBusy?: boolean;
  /**
   * A message sent while the run is in its finish check ends the check instead of waiting (#608 r2).
   *
   * The check is the harness asking a silent run to answer once more. A person typing in that
   * window has moved on: the answer being fetched is no longer what they want, and the queue used
   * to hold their words until it arrived. This is the one state where parking would be wrong.
   */
  interruptOnQueue?: boolean;
  /** History has been asked for and has not arrived. Drawn as placeholder rows; see `ChatTranscript`. */
  restoring?: boolean;
  /** The lines drawn came from the browser's cache (#610 r3): no opening stagger. */
  fromCache?: boolean;
  /** What's new couldn't be read after every try: said over the view with Try again; see `ChatTranscript`. */
  newer?: NewerMessages;
  /**
   * The top of the conversation, drawn above the first message and scrolled away with it. Only
   * where Bots are orbs (`useBotLook`); elsewhere the transcript starts at its first message.
   */
  intro?: ReactNode;
  /**
   * A first message the deployment writes itself (the Turno's welcome, #505), drawn at the top of
   * the transcript in every Bot look. Unlike `intro`, it is words in the conversation, not the Bot's
   * introduction, so a face look that introduces the Bot in the frame still shows it.
   */
  welcome?: ReactNode;
  /**
   * One-time starter tasks, separate from the Bot introduction and its attribution. Directly above
   * the composer, and not drawn while `attached` is out.
   */
  starterSuggestions?: ReactNode;
  /** How the running Bot's execution is going, drawn above the composer. */
  runStatus?: ReactNode;
  /** The conversation's model picker, drawn at the right end of the conversation's header. */
  modelMenu?: ReactNode;
  /** No model can run here: the composer is replaced by the explanation and the way to add one. */
  noModel?: boolean;
  /** A card for a decision the running Bot is waiting on, drawn above the composer. */
  pendingApproval?: ReactNode;
  onSubmit: (draft: ComposerDraft) => void | Promise<void>;
  /** Stop the Bot mid-answer; forwarded to turn the send button into a stop button. */
  onStop?: () => void;
  voiceCall?: { active: boolean; supported: boolean; onStart(): void };
  /** The Bot and conversation for the composer's routine clock. See `Composer`. */
  routine?: { agentId: string; channelId: string };
  /** The composer's context pill (#802). See `Composer`. */
  context?: ContextMeterProps;
}) {
  /*
   * THE QUEUE LIVES HERE BECAUSE BOTH HALVES OF IT DO.
   *
   * The composer is what knows a turn is in flight and is where a message is typed; the transcript
   * is where the person has to be able to see that it landed. This is the nearest thing that owns
   * them both, and putting the list in either one would mean handing it straight back out again.
   *
   * See `composer/queue.ts` for what this state is worth: it is memory in one tab, it does not
   * survive a reload, and it is not an outbox.
   */
  const orbs = useBotLook() === "orb";
  /*
   * A QUEUE BELONGS TO ITS CONVERSATION, NOT TO THE MOUNT (#722). The channel view is keyed on the
   * channel, so switching away unmounted this state and took a message parked during the connect
   * with it, before its turn ever reached the server. `queue-store.ts` keeps the words for the
   * return; the drain below is what sends them.
   */
  const [queued, setQueued] = useState<readonly QueuedMessage[]>(() =>
    loadQueue(channelId),
  );
  const [queueError, setQueueError] = useState<string | null>(null);
  const queuedRef = useRef<readonly QueuedMessage[]>(queued);
  const serverQueueActiveRef = useRef(false);
  const claimingIdRef = useRef<string | null>(null);
  const pendingLocalRef = useRef<QueuedMessage[]>([]);
  const [serverQueueVersion, setServerQueueVersion] = useState(0);
  const queueOwner = useRef(channelId);

  const refreshServerQueue = useCallback(async () => {
    if (!queueWhileBusy || !channelId) return;
    try {
      await migrateLegacyLocalQueue(channelId).catch(() => false);
      // Retry any locally parked items whose earlier server enqueue failed so they are never
      // wiped out by a refresh and eventually reach the server queue.
      if (pendingLocalRef.current.length > 0) {
        const stillPending: QueuedMessage[] = [];
        for (const localItem of pendingLocalRef.current) {
          try {
            await enqueueServerMessage(channelId, {
              text: localItem.text,
              attachments: localItem.attachments,
              commandIds: localItem.commandIds,
              connectionKeys: localItem.connectionKeys,
              agentId: localItem.agentId ?? null,
            });
          } catch {
            stillPending.push(localItem);
          }
        }
        pendingLocalRef.current = stillPending;
      }
      const result = await fetchServerQueue(channelId);
      serverQueueActiveRef.current = true;
      const merged =
        pendingLocalRef.current.length > 0
          ? [...result.items, ...pendingLocalRef.current]
          : result.items;
      queuedRef.current = merged;
      setQueued(merged);
      saveQueue(channelId, merged);
      setQueueError(result.lastError);
      setServerQueueVersion((v) => v + 1);
    } catch {
      // Keep local queue fallback when the server queue endpoint is unavailable.
    }
  }, [channelId, queueWhileBusy]);

  useEffect(() => {
    if (queueOwner.current !== channelId) {
      queueOwner.current = channelId;
      serverQueueActiveRef.current = false;
      claimingIdRef.current = null;
      pendingLocalRef.current = [];
      setQueueError(null);
      const restored = loadQueue(channelId);
      queuedRef.current = restored;
      setQueued(restored);
    }
    if (!queueWhileBusy || !channelId) return;
    void refreshServerQueue();
    const onQueueEvent = (event: Event) => {
      const detail = (
        event as CustomEvent<{ channelId?: string; queueError?: string | null }>
      ).detail;
      if (!detail || detail.channelId !== channelId) return;
      if (detail.queueError !== undefined) {
        setQueueError(detail.queueError);
      }
      void refreshServerQueue();
    };
    window.addEventListener("turno:channel-queue-updated", onQueueEvent);
    return () => {
      window.removeEventListener("turno:channel-queue-updated", onQueueEvent);
    };
  }, [channelId, queueWhileBusy, refreshServerQueue]);

  /**
   * Files the queue left behind AND the reason it did, forwarded to the composer so it can say so
   * rather than leaving somebody to notice on their own that a file they attached is not going to
   * be sent. See `reduceQueue`'s `droppedAttachments` for the two ways a row gets here.
   *
   * Saying so is only half of it, and `releaseStagedAttachment` below is the other half: these rows
   * are still staged server-side, and telling somebody about them without giving them back is a
   * warning shipped alongside its own cause.
   *
   * The cause travels with them because `reduceQueue` cannot supply it — it reports the same
   * `Attachment[]` whether the files were bumped off a merged draft by the cap or carried out of the
   * queue by a message somebody removed, and the composer's sentence for one is false about the
   * other.
   *
   * Only ever set, never appended to: each transition is its own event, and the composer is what
   * turns a new object here into new rejection lines, one batch per event, rather than this file
   * accumulating a list nobody here has any other use for.
   */
  const [droppedAttachments, setDroppedAttachments] =
    useState<DroppedAttachments>();

  /**
   * A turn this screen started and has not seen finish.
   *
   * It is a backstop under `pending` rather than the thing that makes `pending` usable. A caller
   * that reports the turn honestly already covers the gap between `onSubmit` being called and the
   * turn showing up in its own state; one that does not leaves a gap in which a person typing
   * quickly would have their second message read as the start of a second turn, two runs at once on
   * one thread racing each other's history.
   *
   * It cannot be the whole answer, and it was a mistake to let it look like one. This only knows
   * about turns that came in through the composer. A channel starts turns by other routes — the
   * first message of a new channel, a button inside a rendered component — and for those the only
   * thing standing between a parked correction and a mid-answer drain is what the caller passes as
   * `pending`.
   *
   * The composer tracks the same await for its own send button. Two trackers of one promise, which
   * is duplication, and they cannot drift: they rise in the same tick and fall on the same resolve.
   * The alternative is a callback out of the composer announcing an edge, which is a larger surface
   * for the same fact.
   */
  const [running, setRunning] = useState(false);
  /*
   * A TURN CUT OFF PART WAY IS NOT IN FLIGHT (#422). `running` is this screen's own await of the
   * send, and a run whose stream never answers never resolves it; the notice says the run is over,
   * so the composer's "… is working" line and its Stop must go with it.
   */
  const inFlight =
    (pending || running) && !(stopped !== undefined && carryOn !== undefined);

  /**
   * Every change to the queue goes through here, so the ref and the state can never disagree.
   *
   * The ref is what the decisions read. React state is a render behind, and both callers below have
   * to know what is actually queued at the moment they are called rather than at the moment they
   * were last rendered — one of them is an effect firing on the same commit that emptied the list.
   *
   * THE WHOLE TRANSITION COMES BACK, NOT JUST THE RUN. It used to hand back `next.run` alone, which
   * was every caller's whole interest until a failed run became something either of them had to
   * answer for: a run can only be put back if you know which of the messages in it the queue
   * contributed, and that is on the transition beside it. Recomputing it out here would mean
   * re-deriving from a queue this function has already emptied.
   */
  const apply = useCallback(
    (action: QueueAction) => {
      const next = reduceQueue(queuedRef.current, action);
      queuedRef.current = next.queue;
      setQueued(next.queue);
      saveQueue(channelId, next.queue);
      // Only on an actual drop, so a settle or a remove that let go of nothing does not hand the
      // composer a fresh empty array it has no reason to react to.
      if (next.droppedAttachments.length > 0) {
        /*
         * THE ACTION IS WHAT SAYS WHICH OF THE TWO CAUSES THIS WAS, and this is the only place that
         * has both halves. `reduceQueue` reports the same `Attachment[]` whether the files were
         * bumped off a merged draft by the cap or carried out of the queue by a message somebody
         * removed, so the cause cannot be recovered downstream — and the composer's sentence for one
         * of them is false about the other.
         */
        for (const attachment of next.droppedAttachments) {
          releaseStagedAttachment(attachment);
        }
        setDroppedAttachments({
          attachments: next.droppedAttachments,
          cause:
            action.type === "remove"
              ? "queued-message-removed"
              : "merged-over-cap",
        });
      }
      return next;
    },
    [channelId],
  );

  /**
   * WALKING AWAY WITH SOMETHING STILL PARKED IS THE THIRD WAY A ROW LOSES ITS LAST REFERENCE, and
   * until this it was the one way that said nothing and gave nothing back.
   *
   * IT USED TO BE THE FOURTH, and the one that went was a way a row should never have lost its last
   * reference at all: a drained turn whose send failed used to release everything it was carrying.
   * That one is now a restore — the messages go back in the queue, still holding their rows — so
   * the ways out are the two in `apply` above, a removal and the cap's excess, and this.
   *
   * The other two go through `apply` above. This one goes through React:
   * `queue.ts` is candid that the queue "lives and dies with the component holding it" and that
   * switching channels "takes anything parked in it with it" — but that paragraph is about the
   * person's WORDS, which they watched land on screen and can retype. It was never a statement
   * about the staged rows underneath them, and `releaseStagedAttachment` is explicit that a parked
   * entry holds the only reference anything has to those.
   *
   * WHAT IT COSTS TO SKIP, stated because it is smaller than the other two and the fix should be
   * priced honestly: the upload cap is scoped by `uploadGroup`, minted per composer mount, so this
   * orphan does not refuse anybody's next pick the way a removal's would — the composer that staged
   * it is gone and its group with it. It is storage held for up to a day by
   * `cull-staged-attachments.ts`, not a 409. Worth releasing anyway, because the row is bytes in a
   * table nobody will ever ask for again and the release is two lines.
   *
   * BEST-EFFORT IN THE STRICTEST SENSE. This runs during teardown, so the requests go out into a
   * component that is already gone and nothing here could act on an answer even in principle —
   * which is exactly what `releaseStagedAttachment` already is. A tab CLOSING is not this path at
   * all and is not chased: the page is going, `fetch` on the way out is not reliable, and the
   * sweeper is the honest answer for that one.
   *
   * The ref rather than the state, for the reason `apply` records: on an unmount that follows a
   * transition in the same commit, the state is a render behind and the ref is not. Empty on
   * StrictMode's development double-mount, which makes that pass a no-op.
   */
  useEffect(
    () => () => {
      /*
       * THE PARKED ROWS STAY WITH THEIR CONVERSATION (#722). This used to release them on unmount
       * because the queue died here too; now the queue is kept per channel, so they are still
       * referenced and still go out when the person comes back. A tab closing is the sweeper's,
       * exactly as it was before.
       */
    },
    [],
  );

  /**
   * A RUN BUILT OUT OF THIS QUEUE FAILED, SO THE DRAIN WAITS FOR A TURN BEFORE TRYING AGAIN.
   *
   * Without it the restore below is a spin. The drain effect reads `queuedRef` rather than the
   * state, so the restored messages are visible to it the instant `apply` writes them — and the
   * commit that clears `running` schedules that effect with no ordering guarantee against the
   * rejection that restores. The two land in either order, so on a server that is refusing every
   * request the queue could be re-sent immediately, fail, restore, and be re-sent again, as fast as
   * the round trip allows. A retry the person did not ask for is not a retry, it is a loop.
   *
   * A REF AND NOT STATE, for the reason `queuedRef` is one: the effect that reads this runs on the
   * commit that clears `running`, and a state update made in the rejection is a render behind. It
   * also must not itself cause a render — nothing on screen changes when a queue is held back; the
   * entries are drawn as parked either way.
   */
  const heldBack = useRef(false);

  /**
   * PUT A FAILED RUN'S MESSAGES BACK WHERE THEY CAME FROM, and hold the drain until somebody asks.
   *
   * The one answer to a failed send, used by both paths that can produce a run. See the drain's
   * `catch` for why restoring rather than releasing, and `heldBack` for why the hold.
   */
  /**
   * A drain refused because the agent still had the turn (`StillWorkingError`) asked nothing of the
   * server, so it is not held back: it goes again on this tick, until the agent is free.
   */
  const [busyRetry, setBusyRetry] = useState(0);
  const restoreFailedRun = useCallback(
    (messages: readonly QueuedMessage[], error?: unknown) => {
      if (messages.length === 0) {
        return;
      }
      const stillWorking = error instanceof StillWorkingError;
      // Before the restore, not after: the effect reads both off refs, and the guard has to be
      // true by the moment the queue is non-empty again rather than one statement later.
      heldBack.current = !stillWorking;
      apply({ messages, type: "restore" });
      if (stillWorking)
        setTimeout(
          () => setBusyRetry((tick) => tick + 1),
          STILL_WORKING_RETRY_MS,
        );
    },
    [apply],
  );

  const start = async (draft: ComposerDraft) => {
    setRunning(true);
    try {
      await onSubmit(draft);
    } finally {
      setRunning(false);
    }
  };
  /** Read through a ref so an inline `onSubmit` from the route does not re-run the drain effect. */
  const startRef = useRef(start);
  startRef.current = start;

  /**
   * Send now, or park it. Which one is the composer's call: it holds the only accurate view of
   * whether a turn is in flight, and `reduceQueue` holds what follows from the answer.
   */
  const submit = useCallback(
    (draft: ComposerDraft, whileBusy: boolean) => {
      if (queueWhileBusy && channelId && serverQueueActiveRef.current) {
        if (whileBusy) {
          void enqueueServerMessage(channelId, draft)
            .then((item) => {
              const exists = queuedRef.current.some(
                (entry) => entry.id === item.id,
              );
              const nextList = exists
                ? queuedRef.current
                : [...queuedRef.current, item];
              queuedRef.current = nextList;
              setQueued(nextList);
              saveQueue(channelId, nextList);
              void refreshServerQueue();
            })
            .catch(() => {
              const localItem: QueuedMessage = {
                id: newId(),
                text: draft.text,
                attachments: [...draft.attachments],
                commandIds: [...draft.commandIds],
                connectionKeys: [...draft.connectionKeys],
                agentId: draft.agentId ?? null,
                userId: currentUserId ?? undefined,
                state: "queued",
                localOnly: true,
              };
              pendingLocalRef.current = [...pendingLocalRef.current, localItem];
              const nextList = [...queuedRef.current, localItem];
              queuedRef.current = nextList;
              setQueued(nextList);
              saveQueue(channelId, nextList);
            });
          return undefined;
        }
        // With the server queue active, a direct send carries only the person's live draft.
        // Server-queued items never enter `reduceQueue`, so a paused queue is neither merged nor
        // duplicated; once this turn succeeds, the server clears any pause error and resumes it.
        const started = startRef.current(draft);
        void started
          .then(() => {
            setQueueError(null);
            void refreshServerQueue();
          })
          .catch(() => {});
        return started;
      }
      const next = apply({
        busy: whileBusy,
        draft,
        id: newId(),
        type: "submit",
      });
      if (!next.run) {
        return undefined;
      }
      const started = startRef.current(next.run);
      /*
       * A SEND THAT TOOK THE QUEUE WITH IT AND THEN FAILED LEAVES THE PARKED HALF HELD BY NOBODY,
       * which is the same shape the drain effect below answers, and with the same line.
       *
       * The ordinary send is not this. Its run IS the draft in the box, and the composer's `catch`
       * puts those words and those chips straight back — so `restoreIfRunFails` is empty for it and
       * this branch never runs. It is only the join, where `reduceQueue` empties the queue into an
       * outgoing draft, that produces a run carrying messages the composer never had.
       *
       * WHICH MESSAGES IS THE QUEUE'S ANSWER AND NOT ONE COMPUTED HERE. By the time this rejects,
       * the queue that knew where each message came from is empty; `restoreIfRunFails` was decided
       * on the transition that emptied it. Restoring the composer's own as well would queue a
       * second copy of the words that are back in somebody's box.
       *
       * `started` IS WHAT GOES BACK TO THE COMPOSER, not the promise this `catch` derives from it.
       * The composer needs the rejection to restore the words, so the failure must still be its to
       * handle; the derived promise exists only to hang the restore off, is settled by the `catch`
       * itself, and is deliberately dropped.
       */
      if (next.restoreIfRunFails.length > 0) {
        const carried = next.restoreIfRunFails;
        void started.catch((error: unknown) => {
          restoreFailedRun(carried, error);
        });
      }
      return started;
    },
    [
      apply,
      channelId,
      currentUserId,
      queueWhileBusy,
      refreshServerQueue,
      restoreFailedRun,
    ],
  );

  const handleRemoveQueued = useCallback(
    (id: string) => {
      if (pendingLocalRef.current.some((entry) => entry.id === id)) {
        pendingLocalRef.current = pendingLocalRef.current.filter(
          (entry) => entry.id !== id,
        );
        const nextList = queuedRef.current.filter((entry) => entry.id !== id);
        queuedRef.current = nextList;
        setQueued(nextList);
        saveQueue(channelId, nextList);
        return;
      }
      if (queueWhileBusy && channelId && serverQueueActiveRef.current) {
        void cancelServerQueuedMessage(channelId, id)
          .then(() => {
            const nextList = queuedRef.current.filter(
              (entry) => entry.id !== id,
            );
            queuedRef.current = nextList;
            setQueued(nextList);
            saveQueue(channelId, nextList);
            void refreshServerQueue();
          })
          .catch(() => {});
        return;
      }
      apply({ id, type: "remove" });
    },
    [apply, channelId, queueWhileBusy, refreshServerQueue],
  );

  const handleEditQueued = useCallback(
    (id: string, text: string) => {
      if (queueWhileBusy && channelId && serverQueueActiveRef.current) {
        void editServerQueuedMessage(channelId, id, text)
          .then((updated) => {
            const nextList = queuedRef.current.map((entry) =>
              entry.id === id ? updated : entry,
            );
            queuedRef.current = nextList;
            setQueued(nextList);
            saveQueue(channelId, nextList);
            void refreshServerQueue();
          })
          .catch(() => {});
      }
    },
    [channelId, queueWhileBusy, refreshServerQueue],
  );

  const handleRetryQueued = useCallback(
    (id: string) => {
      if (queueWhileBusy && channelId && serverQueueActiveRef.current) {
        heldBack.current = false;
        setQueueError(null);
        void retryServerQueuedMessage(channelId, id)
          .then((updated) => {
            const nextList = queuedRef.current.map((entry) =>
              entry.id === id ? updated : entry,
            );
            queuedRef.current = nextList;
            setQueued(nextList);
            saveQueue(channelId, nextList);
            void refreshServerQueue();
          })
          .catch(() => {});
      }
    },
    [channelId, queueWhileBusy, refreshServerQueue],
  );

  /**
   * CARRY ON IS SENT AS A MESSAGE TYPED HERE IS: at once while the conversation is free, parked
   * while a turn is in flight, and sent once that turn is over, by the drain below. A press refused
   * while the server carried the turn used to be dropped, so it did nothing at all. Offered once:
   * not while its words already wait, nor while the send a press started is going.
   *
   * Ported from CopilotKit/OpenBot, #2810 (MIT).
   */
  const [retryClear, setRetryClear] = useState<{
    text: string;
    token: number;
  }>();
  const retryToken = useRef(0);
  const pressRetry = useMemo(
    () =>
      onRetry === undefined
        ? undefined
        : () => {
            if (retryText !== undefined) {
              retryToken.current += 1;
              setRetryClear({ text: retryText, token: retryToken.current });
            }
            onRetry();
          },
    [onRetry, retryText],
  );
  const [carryOnSending, setCarryOnSending] = useState(false);
  const carryOnWaits =
    carryOn !== undefined && queued.some((message) => message.text === carryOn);
  const pressCarryOn = useMemo(
    () =>
      carryOn === undefined || carryOnWaits || carryOnSending
        ? undefined
        : () => {
            const started = submit(
              {
                agentId: null,
                attachments: [],
                commandIds: [],
                connectionKeys: [],
                isEmpty: false,
                text: carryOn,
              },
              inFlight,
            );
            if (!started) return;
            setCarryOnSending(true);
            void started
              .catch((error: unknown) => {
                restoreFailedRun(
                  [
                    {
                      attachments: [],
                      commandIds: [],
                      connectionKeys: [],
                      id: newId(),
                      text: carryOn,
                    },
                  ],
                  error,
                );
              })
              .finally(() => setCarryOnSending(false));
          },
    [carryOn, carryOnWaits, carryOnSending, submit, inFlight, restoreFailedRun],
  );
  const queuedAttachmentCount = useMemo(
    () =>
      queued.reduce((total, message) => total + message.attachments.length, 0),
    [queued],
  );

  /**
   * The turn ended. Whatever was waiting for it goes now, as one message.
   *
   * KEYED ON THE TURN BEING OVER AND NOT ON HOW IT ENDED, which is what makes Stop useful rather
   * than final: a person who parks a correction and then presses Stop has said "not that, this",
   * and this is the line that hears the second half of it. A finished run, a failed one and a
   * stopped one all arrive here the same way, so there is no stop path to forget.
   *
   * The one edge it watches is `inFlight` falling, plus the `busyRetry` tick. A message CAN be
   * parked while the conversation reads idle (05/12): a send made while the conversation is still
   * connecting is refused by `say` (`StillWorkingError`, the agent replays as "running") although
   * the screen reads idle (`replaying`), and the composer parks it. `inFlight` rose and fell inside
   * that refused send, so the message sat "queued" forever (e2e usabilidade-atlas). The composer's
   * `onQueue` below therefore schedules the retry tick when it parks with nothing in flight. Not the
   * queue's length as a dependency: a restore grows it too, and that drained again in the same
   * frame, in a tight loop that froze the screen while the agent was still busy.
   *
   * IT REFUSES WHILE THE CONVERSATION IS DISABLED, which is the one thing "however it ended" must
   * not be read to cover. A coworker deleted mid-turn takes the channel with it: the composer stops
   * accepting messages and the notice under it says the conversation can no longer reply, and a
   * queue that drained anyway would post one more user turn into a channel the screen has already
   * said is finished. The cost is that anything parked when that happens stays on screen unrun,
   * under a notice that explains why, which is the honest half of the trade.
   *
   * AND IT REFUSES ONCE A DRAIN HAS FAILED, until a turn starts. See `heldBack`.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: `busyRetry` and `serverQueueVersion` are trigger ticks.
  useEffect(() => {
    if (inFlight) {
      /*
       * A TURN STARTING IS WHAT LETS A HELD-BACK QUEUE GO AGAIN, and it is the only thing that
       * does. Every way a turn starts is somebody asking for one — a send, a parked message joined
       * to it, a button inside a rendered card — so the retry is always something a person did,
       * never this effect trying again on its own.
       */
      heldBack.current = false;
      return;
    }
    if (disabled || heldBack.current || queuedRef.current.length === 0) {
      return;
    }
    if (queueWhileBusy && channelId && serverQueueActiveRef.current) {
      const head = queuedRef.current[0];
      if (
        !head ||
        head.localOnly ||
        head.state === "sending" ||
        head.lastError
      ) {
        return;
      }
      if (head.userId && currentUserId && head.userId !== currentUserId) {
        return;
      }
      if (claimingIdRef.current === head.id) {
        return;
      }
      claimingIdRef.current = head.id;
      void claimServerQueuedMessage(channelId, head.id).then((claimed) => {
        if (!claimed) {
          if (claimingIdRef.current === head.id) claimingIdRef.current = null;
          void refreshServerQueue();
          return;
        }
        let accepted = false;
        const draft: ComposerDraft = {
          agentId: claimed.agentId ?? null,
          text: claimed.text,
          attachments: claimed.attachments,
          commandIds: claimed.commandIds,
          connectionKeys: claimed.connectionKeys,
          isEmpty:
            claimed.text.trim().length === 0 &&
            claimed.attachments.length === 0,
          messageId: claimed.id,
          onAccepted: () => {
            if (accepted) return;
            accepted = true;
            const nextList = queuedRef.current.filter(
              (entry) => entry.id !== claimed.id,
            );
            queuedRef.current = nextList;
            setQueued(nextList);
            saveQueue(channelId, nextList);
            void confirmServerQueuedMessageSent(channelId, claimed.id).catch(
              () => {},
            );
          },
        };
        void startRef
          .current(draft)
          .then(async () => {
            if (!accepted) {
              await confirmServerQueuedMessageSent(channelId, claimed.id).catch(
                () => {},
              );
            }
          })
          .catch(async (error: unknown) => {
            if (accepted) {
              // The message is already in the conversation transcript; do not put it back in the
              // queue if the model fails later in the same turn.
              return;
            }
            const reason =
              error instanceof Error ? error.message : "Send failed";
            heldBack.current = true;
            setQueueError(reason);
            await releaseServerQueuedMessage(
              channelId,
              claimed.id,
              reason,
            ).catch(() => {});
          })
          .finally(() => {
            if (claimingIdRef.current === head.id) claimingIdRef.current = null;
            void refreshServerQueue();
          });
      });
      return;
    }
    const next = apply({ type: "settle" });
    if (!next.run) {
      return;
    }
    const carried = next.restoreIfRunFails;
    void startRef.current(next.run).catch((error: unknown) => {
      /*
       * Swallowed on purpose, and only here. A failed send from the composer throws so the composer
       * can put the words back in the box; the box for these is the local fallback queue they came
       * out of, and the screen already reports the failed turn through its own notice.
       *
       * SO THE MESSAGES GO BACK IN THE QUEUE, WHOLE. Their words, their `/` chips and the rows the
       * run actually carried return as parked entries — visible in the transcript, carried by the
       * next turn, and released only if somebody takes one back by hand.
       *
       * `restoreIfRunFails` RATHER THAN THE QUEUE THIS DRAINED, WHICH FOR A DRAIN IS NEARLY THE
       * SAME LIST AND IS NOT THE SAME CLAIM. The cap may have bumped attachments off the joined
       * draft on the way out, and `apply` released those as the run was built; restoring the
       * original entries would re-queue messages pointing at rows that are gone.
       *
       * NOT INSIDE `start`, AND THAT IS LOAD-BEARING. `start` is also called from `submit`, where
       * the promise goes back to the composer and the composer restores its own draft.
       */
      restoreFailedRun(carried, error);
    });
  }, [
    apply,
    busyRetry,
    channelId,
    currentUserId,
    disabled,
    inFlight,
    queueWhileBusy,
    refreshServerQueue,
    restoreFailedRun,
    serverQueueVersion,
  ]);

  /*
   * THE TURN'S STEP, FOR THE LINE AT THE END (#454 part B). Read from the same messages the
   * transcript draws; the function only looks at what came after the person's last message.
   * `isWorking` is the narrower fact (#465): a replay or a server hop is not a run this browser
   * should describe.
   */
  const lineHops = work ?? [];
  /*
   * A LIVE HOP IS THE LINE, NOT A SECOND ONE (#473). The channel's busy flag is true while a Bot the
   * main one asked is answering; drawing the main agent "Working…" over that would name the wrong
   * agent. A known start is what says a run of this conversation is really going as well.
   */
  const hopLive = lineHops.some(
    (entry) => entry.kind !== "handoff" || entry.state !== "failed",
  );
  const lineWorking =
    isWorking === true && (!hopLive || typeof workingStartedAt === "number");
  /*
   * THE STEP IS ONLY THIS BROWSER'S TO KNOW. A remote turn has the server's busy flag but no local
   * start, and its messages may still hold the previous answer: deriving "Writing…" from them would
   * be a confident lie. With no start, the line says Working and the clock hides.
   */
  const lineStep = useMemo(
    () =>
      lineWorking && typeof workingStartedAt === "number"
        ? workingStep(messages, agents[0]?.name)
        : null,
    [lineWorking, workingStartedAt, messages, agents],
  );
  /*
   * A HOP IS THE SAME LINE (#473): the server knows which Bot was asked and whether the hop is
   * still queued or already working, so the screen names it instead of saying "an agent" while
   * another band claims the wait. A hop that gave up keeps its line, saying so, because nothing
   * else on screen would.
   */
  const singleAgentId = agents.length === 1 ? agents[0]?.id : undefined;
  const singleAgentName = agents.length === 1 ? agents[0]?.name : undefined;
  const lineAgent = useMemo(
    () =>
      singleAgentId !== undefined && singleAgentName !== undefined
        ? { id: singleAgentId, name: singleAgentName }
        : null,
    [singleAgentId, singleAgentName],
  );
  const hops = useMemo(
    () =>
      lineHops.map((entry) => {
        const known = agents.find((agent) => agent.id === entry.botId);
        return {
          agent: {
            id: entry.botId,
            name: known?.name ?? entry.botName ?? i18n.t("Another agent"),
          },
          key: entry.key,
          ...(entry.kind === "handoff" ? { state: entry.state } : {}),
        };
      }),
    [lineHops, agents],
  );
  const lineWork = useMemo(
    () =>
      lineWorking || hops.length > 0
        ? {
            agent: lineWorking ? lineAgent : null,
            step: lineStep,
            startedAt: workingStartedAt ?? null,
            hops,
            showNames: hops.length > 0 || agents.length > 1,
          }
        : undefined,
    [lineWorking, lineAgent, lineStep, workingStartedAt, hops, agents.length],
  );
  const commandLabels = useMemo(() => skillLabels(commands ?? []), [commands]);
  const introElement = useMemo(
    () =>
      (orbs && intro) || welcome ? (
        <>
          {orbs ? intro : null}
          {welcome}
        </>
      ) : undefined,
    [orbs, intro, welcome],
  );
  const composerApprovals = useMemo(
    () => ({
      threadId,
      agentIds: agents.map((agent) => agent.id),
    }),
    [threadId, agents],
  );
  const handleComposerSubmit = useCallback(
    (draft: ComposerDraft) => submit(draft, false),
    [submit],
  );
  const handleComposerQueue = useCallback(
    (draft: ComposerDraft) => {
      // The check belongs to the turn the person is leaving behind. Ending it here
      // lets the parked message drain as soon as the turn settles.
      if (interruptOnQueue) onStop?.();
      submit(draft, true);
      // Parked with nothing in flight (a send refused while connecting): no turn will
      // end to drain it, so the retry tick does, once the agent is free.
      if (!inFlight)
        setTimeout(
          () => setBusyRetry((tick) => tick + 1),
          STILL_WORKING_RETRY_MS,
        );
    },
    [interruptOnQueue, onStop, submit, inFlight],
  );
  const dropArea = useRef<HTMLDivElement>(null);
  return (
    <div
      className="relative flex flex-col flex-1 min-h-0"
      data-slot="conversation"
      ref={dropArea}
    >
      {/*
       * THE MODEL AT THE RIGHT END OF THE CONVERSATION'S HEADER (CEO, 13/11). Never beside Send,
       * where a menu opening upward competed with the message being written, and no longer floating
       * at the thread's top right either, where it covered the first lines of the conversation. See
       * `conversation-header-slot.tsx`.
       */}
      {modelMenu ? (
        <IntoConversationHeader>{modelMenu}</IntoConversationHeader>
      ) : null}
      <div className="flex flex-1 min-h-0">
        {/*
         * The commands and their names as one string, rather than the option objects.
         *
         * The transcript needs them only to tell a real skill chip from a message that happens to
         * begin with a slash, and to name it; its message rows are memoised on primitives — handing them an
         * array would give every message a new prop identity on each refetch and re-render the whole
         * conversation to change nothing.
         */}
        <ChatTranscript
          threadId={threadId}
          learningEvents={learningEvents}
          focusMessageId={focusMessageId}
          lastReadAt={lastReadAt}
          hasEarlier={hasEarlier}
          loadingEarlier={loadingEarlier}
          earlierError={earlierError}
          onLoadEarlier={onLoadEarlier}
          {...(channelId ? { channelId } : {})}
          {...(projectId ? { projectId } : {})}
          {...(onOpenFile ? { onOpenFile } : {})}
          {...(onOpenHostFile ? { onOpenHostFile } : {})}
          busy={busy}
          commandLabels={commandLabels}
          {...(introElement ? { intro: introElement } : {})}
          messages={messages}
          {...(messageTimes ? { messageTimes } : {})}
          queued={queued}
          restoring={restoring}
          fromCache={fromCache}
          {...(newer ? { newer } : {})}
          {...(stopped
            ? {
                stopped,
                ...(pressCarryOn && !disabled
                  ? { onCarryOn: pressCarryOn }
                  : {}),
                ...(pressRetry && !disabled ? { onRetry: pressRetry } : {}),
                stoppedCode,
                stoppedAccounts,
                stoppedApproval,
              }
            : {})}
          work={lineWork}
          agent={lineAgent}
          working={working}
          {...(onReplyTo ? { onReplyTo } : {})}
          {...(reactions ? { reactions } : {})}
          {...(onReact ? { onReact } : {})}
          {...(onMarkUnread ? { onMarkUnread } : {})}
          {...(markedMessageId ? { markedMessageId } : {})}
          {...(actionsPending ? { actionsPending } : {})}
        />
      </div>
      {/*
       * THE TRANSCRIPT'S SIDE INSET IN A NARROW PANE, AND THE SAME 1120px COLUMN IN A WIDE ONE.
       *
       * The composer had no inset of its own, so in a pane narrower than its column it ran to the
       * pane's border, and the starter tasks above it with it. Now the column pads
       * `--conversation-gutter` (16px on a phone, up to 32px on a desktop, see `styles.css`), the
       * same room the transcript keeps, and is allowed the same 1120px (see `reading-column.ts`), so
       * the bar lines up with the prose above it. The number is literal rather than
       * a `calc()` in a class: Tailwind only generates a class it can read, and
       * `max-w-[calc(880px+2rem)]` produced no rule at all, leaving the old width in place.
       *
       * A width, not a breakpoint, on purpose. A viewport breakpoint does not know how much of the
       * window the sidebar takes, and a container query would need `@container` on an ancestor of
       * the composer, which is layout containment: it would become the containing block for the @
       * menu, which is `position: fixed` at the caret (see `DictationSurface`).
       */}
      <div
        className="mx-auto w-full max-w-[1120px] shrink-0 px-[var(--conversation-gutter)] pb-4"
        data-slot="composer-column"
      >
        {notice}
        {runStatus}
        {pendingApproval}
        {/*
         * Notifications are offered once this person has started a task: a Bot is working for them,
         * so what a notification is for is plain. Read off the transcript, so the conversation a
         * first message from home opens offers it too.
         */}
        {messages.some((message) => message.role === "user") ? (
          <NotifyPrompt />
        ) : null}
        {/*
         * THE DRAWER IS THE LAST THING ABOVE THE COMPOSER, AND THE STARTER TASKS STEP ASIDE FOR IT.
         *
         * It is tucked under the composer (`-mb-4`, no bottom border), so anything drawn between the
         * two lands on its open bottom edge. The starter tasks and the notifications offer used to
         * sit there, and the question the Bot was waiting on read as cut off behind them.
         *
         * The starter tasks give way rather than move above the drawer: while the Bot waits on an
         * answer they cannot start anything (`channel-chat.tsx` disables them), they look the same
         * disabled, and in the Desktop's default window the room belongs to the question. They come
         * back when it is answered or dismissed.
         */}
        {attached ? (
          <div
            className="mx-5 -mb-4 rounded-t-2xl border border-border border-b-0 bg-muted pb-4"
            data-slot="composer-drawer"
          >
            {attached}
          </div>
        ) : quoted ? null : (
          starterSuggestions
        )}
        {readOnly ? null : (
          <QueueTray
            currentUserId={currentUserId}
            error={queueError}
            onEdit={queueWhileBusy && channelId ? handleEditQueued : undefined}
            onRemove={handleRemoveQueued}
            onRetry={
              queueWhileBusy && channelId ? handleRetryQueued : undefined
            }
            queued={queued}
          />
        )}
        {readOnly || !threadId
          ? null
          : agents
              .slice(0, 8)
              .map((agent) => (
                <FullAccessCard
                  agent={agent}
                  key={agent.id}
                  threadId={threadId}
                />
              ))}
        {readOnly ?? (
          <Composer
            {...(routine ? { routine } : {})}
            {...(context ? { context } : {})}
            agents={agents}
            autoFocus={autoFocus}
            dropArea={dropArea}
            {...(quoted ? { quoted } : {})}
            {...(initialValue ? { initialValue } : {})}
            {...(channelId ? { channelId } : {})}
            approvals={composerApprovals}
            {...(commands ? { commands } : {})}
            commandsLoading={commandsLoading}
            {...(onCommandsOpen ? { onCommandsOpen } : {})}
            {...(onComposerFocus ? { onComposerFocus } : {})}
            className="relative w-full mt-auto"
            compact
            noModel={noModel}
            voiceCall={voiceCall}
            disabled={disabled}
            {...(onAttachFiles ? { onAttachFiles } : {})}
            {...(onSendHeld ? { onSendHeld } : {})}
            droppedAttachments={droppedAttachments}
            {...(retryClear ? { clearDraft: retryClear } : {})}
            onQueue={queueWhileBusy ? handleComposerQueue : undefined}
            onStop={onStop}
            onSubmit={handleComposerSubmit}
            /*
             * `inFlight` rather than the `pending` this was given. A drained turn is started from the
             * effect above rather than from the composer, so the composer's own send tracking knows
             * nothing about it — told only `pending`, it would believe the conversation was idle for
             * as long as the drained run took to start, and the next thing typed would open a third
             * turn instead of joining the queue.
             */
            pending={inFlight}
            /*
             * THE HALF OF THE PER-MESSAGE CAP THE COMPOSER CANNOT SEE.
             *
             * The composer counts what is on its own strip, and parking a message empties it. The
             * server counts every row this person has staged in that composer's `uploadGroup` that
             * has not been sent, and parking a message changes nothing about those: `attachedAt` is
             * written when the message really goes. So without this the two disagree by exactly the
             * size of the queue, and a ninth pick behind eight parked files is accepted here and
             * refused on arrival — a 409 the person was given no chance to avoid, phrased as a count
             * against a strip they can see is empty.
             *
             * READ OFF THE QUEUE ON EVERY RENDER RATHER THAN ACCUMULATED, which is what makes it fall
             * as well as rise. A running total would be right until somebody took a parked message
             * back, and then it would hold slots that nothing occupies — the same refusal, now issued
             * by their own client with no round trip to blame it on.
             *
             * `queued` and not `queuedRef`: this is a render, so the state is the value React is
             * drawing from, and the ref exists for the callbacks that cannot wait a render. They
             * agree here anyway — `apply` writes both on the same line.
             */
            queuedAttachmentCount={queuedAttachmentCount}
            /*
             * The caller's answer, not `inFlight`. `running` is true from the instant `start` is
             * entered, which is before `onSubmit` has done anything at all, so a Stop drawn from
             * `inFlight` appears while there is still nothing to stop — the press is swallowed and the
             * message goes anyway.
             */
            stoppable={stoppable ?? pending}
          />
        )}
      </div>
    </div>
  );
}

/**
 * GIVE BACK THE STAGED ROW BEHIND AN ATTACHMENT THE QUEUE HAS LET GO OF.
 *
 * The composer hands its staged attachments to the queue as a message is parked and clears its own
 * strip in the same breath, so a parked entry holds the only reference anything has to those rows.
 * When `reduceQueue` reports one in `droppedAttachments` — a message taken back before it ran, or
 * the excess the cap re-check bumped off a drained turn — this is the last chance to release it.
 *
 * WHAT NOT DOING THIS COSTS. The row stays with `attachedAt IS NULL` until `cull-staged-
 * attachments.ts` sweeps it a day later. Until then the upload handler counts it against this
 * person's per-channel limit and refuses their ninth pick by naming files that are on nobody's
 * screen, with no way back to them. For the cap case that is the exact 409 the on-screen notice
 * exists to pre-empt, so leaving the row behind shipped the warning together with its cause.
 *
 * ONLY A ROW THAT EXISTS. `metadata.attachmentId` is written by `attachmentsConfigFor` from the
 * upload response, so an attachment that never finished uploading carries none and there is
 * nothing to delete — the same test `composer.tsx` applies before its own DELETE.
 *
 * BEST-EFFORT, AND DELIBERATELY UNINSPECTED, for the reason `composer.tsx` records against the
 * same request: the person did not ask for this, so neither of the two answers it can fail with —
 * 404 for a non-uploader, 409 for an attachment already sent — is anything they could act on.
 *
 * THE SECOND CALLER OF THIS ENDPOINT, and deliberately not shared with the first. `composer.tsx`
 * owns the identical two lines for its own strip; a common helper is the right end state and is a
 * change to a file this one does not own, so the duplication is written down here rather than
 * reached across for.
 */
function releaseStagedAttachment(attachment: Attachment): void {
  const metadata = attachment.metadata as
    | { attachmentId?: unknown }
    | undefined;
  if (typeof metadata?.attachmentId !== "string") {
    return;
  }
  void fetch(attachmentUrl(metadata.attachmentId), {
    method: "DELETE",
    credentials: "include",
  }).catch(() => undefined);
}
